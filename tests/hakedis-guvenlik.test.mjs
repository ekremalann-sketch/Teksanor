// Hak edişte para ve onay güvenliği: çoklu dönem, yarış, görevler ayrılığı, aşım onayı, sınır değerler, alacak ve bildirim.
import assert from "node:assert/strict";
import test from "node:test";
import { createHarness } from "./helpers/harness.mjs";

const h = await createHarness("hakedis-guvenlik", { list: "./app/api/hakedis/route.ts", one: "./app/api/hakedis/[id]/route.ts", calc: "./lib/hakedis-calc.ts" }, { strictBindings: true });
const { api, sql, req, ctx } = h;
await h.user("hazirlayan", "o", "member", "finance");
await h.user("finans2", "o", "member", "finance");
await h.user("yonetici", "o", "owner", "owner");
await h.user("calisan", "o", "member", "employee");

const post = async (user, body) => { const r = await api.list.POST(req(user, "/api/hakedis", "POST", body, "o")); return { status: r.status, ...(await r.json()) }; };
const patch = async (user, id, body) => { const r = await api.one.PATCH(req(user, `/api/hakedis/${id}`, "PATCH", body, "o"), ctx(id)); return { status: r.status, ...(await r.json()) }; };
const del = async (user, id) => (await api.one.DELETE(req(user, `/api/hakedis/${id}`, "DELETE", undefined, "o"), ctx(id))).status;
let n = 0;
async function contract(extra = {}, items = [{ pozNo: "A.1", description: "Kanal montajı", contractQtyMilli: 100_000, unitPriceCents: 100_00 }]) {
  const c = await post("hazirlayan", { action: "create_contract", contractNo: `S-${++n}`, title: "Tesisat", employerName: "Örnekköy Sanayi", contractAmountCents: 10_000_00, defaultRetentionBps: 500, boqItems: items, ...extra });
  assert.equal(c.status, 201, c.error);
  return { id: c.id, item: c.boqItemIds[0], items: c.boqItemIds };
}
const period = (c, qty, extra = {}) => post("hazirlayan", { action: "create_report", contractId: c.id, periodStart: "2026-01-01", periodEnd: "2026-01-31", measurements: [{ boqItemId: c.item, currentQtyMilli: qty }], ...extra });
const approve = async (id, extra = {}) => { assert.equal((await patch("hazirlayan", id, { action: "submit", ...extra })).status, 200); return patch("yonetici", id, { action: "approve", ...(extra.overrunApproved ? { overrunApproved: true } : {}) }); };
const total = (c) => sql.prepare("SELECT COALESCE(SUM(m.current_qty_milli),0) t FROM hakedis_measurements m JOIN hakedis_reports r ON r.id=m.report_id WHERE r.contract_id=? AND r.status='onaylandi'").get(c.id).t;

test("aynı sözleşmede birlikte açılan iki taslak: ikincisi gönderilirken önceki miktar yeniden hesaplanır, aşım yakalanır", async () => {
  const c = await contract();
  const one = await period(c, 60_000), two = await period(c, 60_000);
  assert.equal(two.status, 201);
  const early = await patch("hazirlayan", two.id, { action: "submit" });
  assert.equal(early.status, 409); assert.equal(early.code, "EARLIER_PERIOD_OPEN");
  assert.equal((await approve(one.id)).status, 200);
  const blocked = await patch("hazirlayan", two.id, { action: "submit" });
  assert.equal(blocked.status, 409); assert.equal(blocked.code, "CONTRACT_QTY_OVERRUN"); assert.equal(blocked.overruns[0].overrunPct, 120);
  assert.equal(total(c), 60_000, "aynı iş iki kez onaylanmadı");
});

test("numarası büyük dönem önce onaylanmış eski kayıtta da miktar iki kez sayılmaz", async () => {
  const c = await contract();
  const one = await period(c, 60_000), two = await period(c, 60_000);
  sql.prepare("UPDATE hakedis_reports SET status='onaylandi' WHERE id=?").run(two.id);
  const r = await patch("hazirlayan", one.id, { action: "submit" });
  assert.equal(r.status, 409); assert.equal(r.code, "CONTRACT_QTY_OVERRUN");
});

test("onay sırasında önceki miktar değişmişse rapor yeniden hesaplanır ve onay yeniden istenir", async () => {
  const c = await contract();
  const one = await period(c, 10_000);
  assert.equal((await patch("hazirlayan", one.id, { action: "submit" })).status, 200);
  sql.prepare("UPDATE hakedis_measurements SET prev_qty_milli=5000,prev_amount_cents=5 WHERE report_id=?").run(one.id);
  const r = await patch("yonetici", one.id, { action: "approve" });
  assert.equal(r.status, 409); assert.equal(r.code, "PREVIOUS_CHANGED");
  assert.equal(sql.prepare("SELECT prev_qty_milli v FROM hakedis_measurements WHERE report_id=?").get(one.id).v, 0);
  assert.equal((await patch("yonetici", one.id, { action: "approve" })).status, 200);
});

/** Bir sonraki toplu yazmadan hemen önce araya başka bir istek sokar: okuma ile yazma arasındaki yarış. */
function beforeNextBatch(run) {
  const db = globalThis.__teksanorTestEnv.DB, original = db.batch;
  db.batch = async (list) => { db.batch = original; await run(); return original(list); };
}

test("yarış: düzenleme yazılmadan önce rapor onaylanırsa onaylı tutar değişmez", async () => {
  const c = await contract();
  const one = await period(c, 10_000);
  beforeNextBatch(async () => assert.equal((await approve(one.id)).status, 200));
  const r = await patch("hazirlayan", one.id, { action: "update", measurements: [{ boqItemId: c.item, currentQtyMilli: 90_000 }] });
  assert.equal(r.status, 409); assert.equal(r.code, "REPORT_CHANGED");
  const row = sql.prepare("SELECT m.current_qty_milli q, r.status s FROM hakedis_measurements m JOIN hakedis_reports r ON r.id=m.report_id WHERE r.id=?").get(one.id);
  assert.deepEqual({ ...row }, { q: 10_000, s: "onaylandi" });
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM hakedis_report_editors WHERE report_id=?").get(one.id).n, 0);
});

test("eşzamanlı iki onay: biri 200, diğeri 409; tek alacak ve tek onay kaydı oluşur", async () => {
  const c = await contract();
  const one = await period(c, 10_000);
  await patch("hazirlayan", one.id, { action: "submit" });
  const results = await Promise.all([patch("yonetici", one.id, { action: "approve" }), patch("finans2", one.id, { action: "approve" })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM receivables WHERE source_id=?").get(one.id).n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='approve' AND entity_id=?").get(one.id).n, 1);
});

test("eşzamanlı onay ve ret: yalnız biri geçer, kayıt çelişmez", async () => {
  const c = await contract();
  const one = await period(c, 10_000);
  await patch("hazirlayan", one.id, { action: "submit" });
  const results = await Promise.all([patch("yonetici", one.id, { action: "approve" }), patch("finans2", one.id, { action: "reject", decisionNote: "Metraj eksik" })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const status = sql.prepare("SELECT status s FROM hakedis_reports WHERE id=?").get(one.id).s;
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM receivables WHERE source_id=?").get(one.id).n, status === "onaylandi" ? 1 : 0);
});

test("görevler ayrılığı: taslağı düzenleyen kişi, başkası gönderse de onaylayamaz ve reddedemez", async () => {
  const c = await contract();
  const one = await period(c, 1_000);
  assert.equal((await patch("finans2", one.id, { action: "update", measurements: [{ boqItemId: c.item, currentQtyMilli: 95_000 }] })).status, 200);
  assert.equal((await patch("hazirlayan", one.id, { action: "submit" })).status, 200);
  assert.equal((await patch("finans2", one.id, { action: "approve" })).status, 403);
  assert.equal((await patch("finans2", one.id, { action: "reject", decisionNote: "Uygun değil" })).status, 403);
  assert.equal((await patch("yonetici", one.id, { action: "approve" })).status, 200);
});

test("poz fiyatını değiştiren kişi de etkilenen taslağın düzenleyeni sayılır", async () => {
  const c = await contract();
  const one = await period(c, 1_000);
  assert.equal((await post("finans2", { action: "update_boq_item", id: c.item, unitPriceCents: 90_00 })).status, 200);
  assert.equal((await patch("hazirlayan", one.id, { action: "submit" })).status, 200);
  assert.equal(sql.prepare("SELECT unit_price_cents v FROM hakedis_measurements WHERE report_id=?").get(one.id).v, 9000, "gönderimde güncel fiyat hesaplandı");
  assert.equal((await patch("finans2", one.id, { action: "approve" })).status, 403);
});

test("aşımı hazırlayan yalnız gerekçelendirir; onay onaylayanındır ve ona gösterilir", async () => {
  const c = await contract();
  const reason = "İdarenin revize proje yazısı ile iş arttı.";
  const one = await period(c, 120_000, { overrunApproved: true, overrunReason: reason });
  assert.equal(one.status, 201);
  assert.equal((await patch("hazirlayan", one.id, { action: "submit", overrunApproved: true, overrunReason: ".........." })).status, 409, "on nokta gerekçe değildir");
  assert.equal((await patch("hazirlayan", one.id, { action: "submit", overrunApproved: true, overrunReason: reason })).status, 200);
  const seen = await (await api.one.GET(req("yonetici", `/api/hakedis/${one.id}`, "GET", undefined, "o"), ctx(one.id))).json();
  assert.equal(seen.report.overrun_reason, reason);
  assert.deepEqual(seen.overruns.map((o) => [o.kind, o.overrunPct]), [["miktar", 120], ["bedel", 120]]);
  const silent = await patch("yonetici", one.id, { action: "approve" });
  assert.equal(silent.status, 409); assert.equal(silent.code, "CONTRACT_QTY_OVERRUN");
  assert.equal((await patch("yonetici", one.id, { action: "approve", overrunApproved: true })).status, 200);
  assert.equal(sql.prepare("SELECT overrun_approved_by v FROM hakedis_reports WHERE id=?").get(one.id).v, "yonetici");
});

test("sözleşme miktarı 0 olan poz, sözleşme bedeli ve aşırı fiyat farkı da aşım sayılır; oluştururken de engellenir", async () => {
  const c = await contract({ contractAmountCents: 10_00 }, [{ pozNo: "B.1", description: "İlave iş", contractQtyMilli: 0, unitPriceCents: 100_00 }]);
  const r = await period(c, 99_000);
  assert.equal(r.status, 409);
  assert.deepEqual(r.overruns.map((o) => o.kind), ["sozlesme_disi", "bedel"]); assert.equal(r.overruns[0].overrunPct, null);
  const diff = await contract();
  assert.deepEqual((await period(diff, 1_000, { priceDiffCents: 900_000_000_00 })).overruns.map((o) => o.kind), ["fiyat_farki"]);
});

test("uç sayılar ve bozuk tarihler 400 alır; sözleşme kilitlenmez", async () => {
  const c = await contract();
  assert.equal((await period(c, 1e18)).status, 400);
  assert.equal((await post("hazirlayan", { action: "add_boq_item", contractId: c.id, pozNo: "X", description: "Y", contractQtyMilli: 1e12, unitPriceCents: 1e14 })).status, 400);
  for (const [periodStart, periodEnd] of [["abc", "2026-01-31"], ["1900", "2026-01-31"], ["2026-02-31", "2026-03-01"], ["2026-03-01", "2026-02-01"]]) assert.equal((await period(c, 1_000, { periodStart, periodEnd })).status, 400, `${periodStart} ${periodEnd}`);
  assert.equal((await post("hazirlayan", { action: "create_contract", contractNo: "Z", title: "Z", employerName: "Z", contractDate: "abc" })).status, 400);
  assert.equal((await period(c, 1_000)).status, 201);
  assert.equal((await api.list.GET(req("yonetici", "/api/hakedis", "GET", undefined, "o"))).status, 200);
});

test("silme: onay bekleyen kayıt silinmez; taslağı başkasının finans kullanıcısı değil, hazırlayan veya yönetici siler", async () => {
  const c = await contract();
  const one = await period(c, 1_000);
  assert.equal(await del("finans2", one.id), 403);
  await patch("hazirlayan", one.id, { action: "submit" });
  assert.equal(await del("yonetici", one.id), 409);
  await patch("yonetici", one.id, { action: "reject", decisionNote: "Metraj eksik" });
  assert.equal(await del("hazirlayan", one.id), 200);
});

test("onay aynı işlemde alacak açar; gönderildi, onaylandı ve reddedildi bildirimleri doğru kişiye gider", async () => {
  sql.exec("DELETE FROM notifications");
  const c = await contract({ paymentTermsDays: 30 });
  const one = await period(c, 10_000);
  const titles = (user) => sql.prepare("SELECT title FROM notifications WHERE user_id=? AND entity_id=? ORDER BY rowid").all(user, one.id).map((r) => r.title);
  await patch("hazirlayan", one.id, { action: "submit" });
  assert.deepEqual(titles("yonetici"), ["Hak ediş #1 onayınızı bekliyor"]); assert.deepEqual(titles("hazirlayan"), []); assert.deepEqual(titles("calisan"), []);
  await patch("yonetici", one.id, { action: "reject", decisionNote: "Metraj eki yok" });
  await patch("hazirlayan", one.id, { action: "reopen" });
  const sent = await patch("hazirlayan", one.id, { action: "submit" });
  assert.equal(sent.report.decision_note, null, "eski karar notu yeniden gönderimde temizlenir");
  const done = await patch("yonetici", one.id, { action: "approve" });
  assert.deepEqual(titles("hazirlayan"), ["Hak ediş #1 reddedildi", "Hak ediş #1 onaylandı"]);
  const row = sql.prepare("SELECT debtor_name,amount_cents,due_date FROM receivables WHERE source_id=?").get(one.id);
  assert.equal(row.amount_cents, done.totals.netPayableCents); assert.equal(row.debtor_name, "Örnekköy Sanayi");
  assert.equal(row.due_date, sql.prepare("SELECT date('now','+3 hours','+30 days') d").get().d);
});

test("damga ve stopaj yalnız firma ayarıyla kesilir; kaynağı ve geçerlilik tarihi rapora yazılır", async () => {
  const plain = await contract({ applyStampTax: true });
  assert.equal((await period(plain, 10_000)).totals.stampTaxCents, 0, "ayar yokken oran uydurulmaz");
  assert.equal((await post("hazirlayan", { action: "save_tax_setting", kind: "damga", effectiveFrom: "2026-01-01", value: 948, source: "" })).status, 400, "kaynaksız ayar olmaz");
  assert.equal((await post("hazirlayan", { action: "save_tax_setting", kind: "damga", effectiveFrom: "2026-01-01", value: 948, source: "Mali müşavir teyidi" })).status, 200);
  await post("hazirlayan", { action: "save_tax_setting", kind: "stopaj", effectiveFrom: "2026-01-01", value: 5000, source: "RG 30.03.2025" });
  const c = await contract({ applyStampTax: true, applyWithholding: true });
  const one = await period(c, 10_000); // 1.000,00 TL
  // Elle: 1000 × %0,948 = 9,48; × %5 = 50,00; teminat 50,00; KDV 200 − 4/10 tevkifat 80 = 120
  assert.equal(one.totals.stampTaxCents, 948); assert.equal(one.totals.withholdingCents, 5000);
  assert.equal(one.totals.netPayableCents, 100_000 + 12_000 - 5_000 - 948 - 5_000);
  assert.match(sql.prepare("SELECT tax_source s FROM hakedis_reports WHERE id=?").get(one.id).s, /%0,948: Mali müşavir teyidi \(geçerlilik 01\.01\.2026\).*Stopaj %5: RG 30\.03\.2025/);
  const old = await period(await contract({ applyStampTax: true }), 1_000, { periodStart: "2025-12-01", periodEnd: "2025-12-31" });
  assert.equal(old.totals.stampTaxCents, 0, "geçerlilik tarihinden önceki döneme uygulanmaz");
});

test("avans mahsubu sözleşmedeki avansı, teminat iadesi kesilen teminatı aşamaz", async () => {
  const c = await contract({ advanceTotalCents: 100_00 });
  const one = await period(c, 10_000, { advanceDeductionCents: 60_00 });
  assert.equal((await approve(one.id)).status, 200);
  assert.equal((await period(c, 10_000, { advanceDeductionCents: 50_00 })).status, 409);
  const two = await period(c, 10_000, { advanceDeductionCents: 40_00 });
  assert.equal((await patch("hazirlayan", two.id, { action: "update", advanceDeductionCents: 41_00 })).status, 409);
  const note = "Geçici kabul tutanağı 12.01.2027";
  const release = (amountCents) => post("yonetici", { action: "release_retention", contractId: c.id, amountCents, note });
  assert.equal((await release(50_01)).status, 409);
  const both = await Promise.all([release(30_00), release(30_00)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "eşzamanlı iadeler bakiyeyi aşamaz");
});

test("kamu işinde bedel üzerinden artış uyarısı verilir; kayıt engellenmez, özel işte görünmez", () => {
  const notice = (employerType, contractKind, cumulativeGrossCents) => api.calc.publicWorkNotice({ employerType, contractKind, contractAmountCents: 1000, cumulativeGrossCents });
  assert.equal(notice("ozel", "birim_fiyat", 1500), null); assert.equal(notice("kamu", "birim_fiyat", 1000), null);
  assert.equal(notice("kamu", "birim_fiyat", 1150).level, "bilgi"); assert.equal(notice("kamu", "goturu_bedel", 1150).level, "uyari");
  assert.match(notice("kamu", "birim_fiyat", 1250).text, /%20 sınırının üstünde.*4735/);
});

test("kullanılmış poz değişmez ve silinmez; kullanılmayan poz düzeltilebilir", async () => {
  const c = await contract({}, [{ pozNo: "A.1", description: "Kanal", contractQtyMilli: 100_000, unitPriceCents: 100_00 }, { pozNo: "A.2", description: "Yanlış poz", contractQtyMilli: 1_000, unitPriceCents: 1 }]);
  const one = await period(c, 10_000);
  await patch("hazirlayan", one.id, { action: "submit" });
  assert.equal((await post("hazirlayan", { action: "update_boq_item", id: c.item, unitPriceCents: 1 })).status, 409);
  assert.equal((await post("hazirlayan", { action: "delete_boq_item", id: c.item })).status, 409);
  assert.equal((await post("hazirlayan", { action: "delete_boq_item", id: c.items[1] })).status, 200);
});

test("çalışan hak ediş uçlarına erişemez", async () => {
  assert.equal((await api.list.GET(req("calisan", "/api/hakedis", "GET", undefined, "o"))).status, 403);
  assert.equal((await post("calisan", { action: "save_tax_setting", kind: "damga", effectiveFrom: "2026-01-01", value: 1, source: "deneme" })).status, 403);
});
