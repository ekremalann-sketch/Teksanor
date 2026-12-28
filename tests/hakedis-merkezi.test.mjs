// Hak ediş merkezi: her sözleşme türü elle hesapla karşılaştırılır; aktarım, geri alma, kiracı, yetki ve eşzamanlılık denenir.
import assert from "node:assert/strict";
import test from "node:test";
import { createHarness } from "./helpers/harness.mjs";

const h = await createHarness("hakedis-merkezi", { list: "./app/api/hakedis/route.ts", one: "./app/api/hakedis/[id]/route.ts", calc: "./lib/hakedis-calc.ts", filter: "./lib/hakedis-filter.ts", money: "./app/api/receivables/route.ts" }, { strictBindings: true });
const { api, sql, req, ctx } = h;
await h.user("haz", "o", "member", "finance");
await h.user("yon", "o", "owner", "owner");
await h.user("isci", "o", "member", "employee");
await h.user("yabanci", "b", "owner", "owner");

const post = async (user, body, org = "o") => { const r = await api.list.POST(req(user, "/api/hakedis", "POST", body, org)); return { status: r.status, ...(await r.json()) }; };
const patch = async (user, id, body, org = "o") => { const r = await api.one.PATCH(req(user, `/api/hakedis/${id}`, "PATCH", body, org), ctx(id)); return { status: r.status, ...(await r.json()) }; };
const list = async (query = "", user = "yon", org = "o") => (await api.list.GET(req(user, `/api/hakedis${query}`, "GET", undefined, org))).json();
const REASON = "İdarenin revize proje yazısı ile iş arttı.";
let n = 0;
async function contract(type, boqItems, extra = {}) {
  const c = await post("haz", { action: "create_contract", contractNo: `M-${++n}`, title: "İş", employerName: "Liman Yapı", contractorName: "Usta Tesisat", contractType: type, defaultRetentionBps: 0, defaultTevkifatNum: 0, defaultVatRate: 20, boqItems, ...extra });
  assert.equal(c.status, 201, c.error);
  return c;
}
const open = async (c, extra = {}) => { const r = await post("haz", { action: "create_report", contractId: c.id, periodStart: "2026-01-01", periodEnd: "2026-01-31", ...extra }); assert.equal(r.status, 201, r.error); return r; };
const save = async (id, body) => { const r = await patch("haz", id, { action: "update", ...body }); assert.equal(r.status, 200, r.error); return r; };
const approve = async (id, extra = {}) => { const s = await patch("haz", id, { action: "submit", ...extra }); assert.equal(s.status, 200, s.error); const a = await patch("yon", id, { action: "approve", ...extra }); assert.equal(a.status, 200, a.error); return a; };

test("birim fiyatlı yapım: metraj cetveli, minha, kesinti türü ve endeksli fiyat farkı elle hesapla aynıdır", async () => {
  const c = await contract("yapim_birim", [{ pozNo: "15.1", description: "Duvar", unit: "m2", contractQtyMilli: 200_000, unitPriceCents: 250_50 }], { defaultRetentionBps: 500 });
  const r = await open(c);
  const row = { boq_item_id: c.boqItemIds[0], place: "Zemin kat", doc_no: "A-1", measured_on: "2026-01-10" };
  const s = await save(r.id, {
    takeoffs: [{ ...row, count_milli: 2000, length_milli: 12_500, height_milli: 3000 }, { ...row, count_milli: 3000, width_milli: 900, height_milli: 2100, is_minus: 1 }],
    deductions: [{ name: "İş güvenliği cezası", category: "ceza", amount_cents: 1_000_00 }, { name: "Şantiye payı", category: "diger", rate_mpct: 2000 }],
    priceDiff: { basisCents: null, factorMilli: 900, method: "Sözleşme m.14", rows: [{ name: "Sabit", weightMilli: 40_000, baseMilli: 1000, currentMilli: 1000 }, { name: "İşçilik", weightMilli: 60_000, baseMilli: 1_000_000, currentMilli: 1_250_000 }] },
  });
  // 2×12,5×3 = 75; minha 3×0,9×2,1 = 5,67 → 69,33 m². 69,33 × 250,50 = 17.367,165 → 17.367,17
  // Pn = 0,4 + 0,6×1,25 = 1,15; fark = 17.367,17 × 0,9 × 0,15 = 2.344,57. Matrah 19.711,74; KDV 3.942,35
  // Teminat %5 = 985,59; ceza 1.000; pay %2 = 394,23 → kesinti 2.379,82. Net = 19.711,74 + 3.942,35 − 2.379,82 = 21.274,27
  assert.equal(s.measurements[0].current_qty_milli, 69_330);
  assert.deepEqual([s.totals.currentGrossCents, s.totals.priceDiffCents, s.totals.vatCents, s.totals.retentionCents, s.totals.extraDeductionsCents, s.totals.netPayableCents], [1_736_717, 234_457, 394_235, 98_559, 139_423, 2_127_427]);
  const done = await approve(r.id);
  assert.equal(done.totals.netPayableCents, 2_127_427);
  assert.equal(sql.prepare("SELECT amount_cents a FROM receivables WHERE source_id=?").get(r.id).a, 2_127_427);
  assert.equal((await patch("haz", r.id, { action: "update", takeoffs: [] })).status, 409, "onaylı metraj kilitli");
  assert.equal((await list()).reports.find((x) => x.id === r.id).totals.netPayableCents, 2_127_427, "liste ile belge aynı tutarı gösterir");
});

test("götürü bedel: ilerleme yüzdesi kümülatiftir, %100'de kuruş farkı kalmaz, %100 üstü aşımdır", async () => {
  const c = await contract("yapim_goturu", [{ pozNo: "G1", description: "Kaba iş", lineKind: "goturu", unitPriceCents: 100_000_01, section: "İnşaat" }], { contractAmountCents: 100_000_01 });
  assert.deepEqual({ ...sql.prepare("SELECT unit u, contract_qty_milli q, line_kind k FROM hakedis_boq_items WHERE id=?").get(c.boqItemIds[0]) }, { u: "%", q: 100_000, k: "goturu" });
  let sum = 0;
  for (const pct of [33_333, 33_333, 33_334]) { const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: pct }] }); sum += (await approve(r.id)).totals.currentGrossCents; }
  assert.equal(sum, 100_000_01);
  const over = await post("haz", { action: "create_report", contractId: c.id, periodStart: "2026-02-01", periodEnd: "2026-02-28", measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 1_000 }] });
  assert.equal(over.code, "CONTRACT_QTY_OVERRUN");
});

test("karma sözleşme, hizmet, mal ve bakım: tutarlar kendi ödeme biçimiyle hesaplanır", async () => {
  const mix = await contract("karma", [{ pozNo: "K1", description: "Proje", lineKind: "goturu", unitPriceCents: 50_000_00 }, { pozNo: "K2", description: "Boru", unit: "mt", contractQtyMilli: 100_000, unitPriceCents: 80_00 }]);
  const m = await open(mix, { measurements: [{ boqItemId: mix.boqItemIds[0], currentQtyMilli: 40_000 }, { boqItemId: mix.boqItemIds[1], currentQtyMilli: 25_500 }] });
  assert.equal(m.totals.currentGrossCents, 20_000_00 + 2_040_00);
  const service = await contract("hizmet", [{ pozNo: "H1", description: "Temizlik görevlisi", unit: "kişi-gün", contractQtyMilli: 600_000, unitPriceCents: 1_500_00 }]);
  const h1 = await save((await open(service)).id, { takeoffs: [{ boq_item_id: service.boqItemIds[0], place: "A blok", count_milli: 8000, width_milli: 22_000 }] });
  assert.equal(h1.totals.currentGrossCents, 176 * 1_500_00);
  const goods = await contract("mal", [{ pozNo: "M1", description: "Pompa", unit: "adet", contractQtyMilli: 10_000, unitPriceCents: 7_250_00 }]);
  assert.equal((await save((await open(goods)).id, { takeoffs: [{ boq_item_id: goods.boqItemIds[0], doc_no: "IRS-1", count_milli: 4000 }] })).totals.currentGrossCents, 29_000_00);
  const care = await contract("bakim", [{ pozNo: "B1", description: "Aylık bakım", unit: "ay", contractQtyMilli: 12_000, unitPriceCents: 18_000_00 }]);
  const b = await approve((await open(care, { measurements: [{ boqItemId: care.boqItemIds[0], currentQtyMilli: 1000 }] })).id);
  assert.equal(b.totals.netPayableCents, 21_600_00); assert.equal(b.totals.contractCompletionPct, 8.33);
});

test("taşerona ödeyen taraf: alacak değil borç açılır; ödeme kalanı aşamaz, çift istek tek kayıttır, iptal bakiyeyi geri getirir", async () => {
  assert.equal((await post("haz", { action: "create_contract", contractNo: "TX", title: "x", employerName: "Biz", contractType: "taseron", partyRole: "odeyen" })).status, 400, "taşeron unvanı zorunlu");
  const main = await contract("yapim_birim", []);
  const c = await contract("taseron", [{ pozNo: "T1", description: "Sıva", unit: "m2", contractQtyMilli: 100_000, unitPriceCents: 100_00 }], { partyRole: "odeyen", parentContractId: main.id, defaultRetentionBps: 1000, paymentTermsDays: 30 });
  const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 50_000 }] });
  await approve(r.id);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM receivables WHERE contract_id=?").get(c.id).n, 0);
  const debt = sql.prepare("SELECT * FROM hakedis_payables WHERE source_id=?").get(r.id);
  assert.equal(debt.amount_cents, 5_500_00); assert.equal(debt.creditor_name, "Usta Tesisat"); assert.ok(debt.due_date);
  const pay = (amountCents, requestId, user = "haz", org = "o") => post(user, { action: "pay_payable", payableId: debt.id, amountCents, requestId }, org);
  assert.equal((await pay(5_500_01, "istek-1")).status, 409);
  assert.deepEqual([(await pay(3_000_00, "istek-2")).status, (await pay(3_000_00, "istek-2")).duplicate], [200, true]);
  assert.deepEqual((await Promise.all([pay(2_000_00, "istek-3"), pay(2_000_00, "istek-4")])).map((x) => x.status).sort(), [200, 409]);
  assert.equal((await pay(100, "istek-5", "yabanci", "b")).status, 404);
  const first = sql.prepare("SELECT id FROM hakedis_payable_payments WHERE request_id='istek-2'").get().id;
  assert.equal((await post("haz", { action: "void_payable_payment", id: first, reason: "Yanlış tutar" })).status, 200);
  assert.equal((await post("haz", { action: "void_payable_payment", id: first, reason: "Yanlış tutar" })).status, 409);
  assert.equal(sql.prepare("SELECT paid_cents p FROM hakedis_payables WHERE id=?").get(debt.id).p, 2_000_00);
  assert.equal((await post("haz", { action: "update_contract", contractId: c.id, partyRole: "alacakli" })).status, 409);
  assert.equal((await post("haz", { action: "release_retention", contractId: c.id, amountCents: 500_00, note: "Geçici kabul tutanağı 12.02.2026" })).status, 201);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM hakedis_payables WHERE contract_id=?").get(c.id).n, 2);
  assert.equal((await post("haz", { action: "release_retention", contractId: c.id, amountCents: 1, note: "Geçici kabul tutanağı 12.02.2026" })).status, 409);
});

test("ihzarat mahsubu ve kesin hak ediş eksi olabilir; toplam eksiye düşmez, kesin hak edişten sonra dönem açılmaz", async () => {
  const c = await contract("yapim_birim", [{ pozNo: "İ1", description: "Boru ihzaratı", unit: "mt", lineKind: "ihzarat", contractQtyMilli: 100_000, unitPriceCents: 10_00 }, { pozNo: "P1", description: "Boru döşeme", unit: "mt", contractQtyMilli: 100_000, unitPriceCents: 40_00 }]);
  const [ih, p] = c.boqItemIds;
  await approve((await open(c, { measurements: [{ boqItemId: ih, currentQtyMilli: 60_000 }] })).id);
  const two = await open(c, { measurements: [{ boqItemId: ih, currentQtyMilli: -60_000 }, { boqItemId: p, currentQtyMilli: 60_000 }] });
  assert.equal(two.totals.currentGrossCents, 1_800_00);
  assert.equal((await list()).reports.find((x) => x.id === two.id).totals.currentGrossCents, 1_800_00);
  assert.equal((await patch("haz", two.id, { action: "update", measurements: [{ boqItemId: ih, currentQtyMilli: -60_001 }] })).status, 400);
  assert.equal((await patch("haz", two.id, { action: "update", measurements: [{ boqItemId: p, currentQtyMilli: -1 }] })).status, 400, "ara dönemde imalat eksi olamaz");
  await approve(two.id);
  const last = await open(c, { reportKind: "son" });
  assert.equal((await post("haz", { action: "create_report", contractId: c.id, periodStart: "2026-03-01", periodEnd: "2026-03-31" })).status, 409);
  await approve(last.id);
  const final = await open(c, { reportKind: "kesin", measurements: [{ boqItemId: p, currentQtyMilli: -1_000 }] });
  assert.equal(final.totals.currentGrossCents, -40_00);
  // −40 × 1,20 = −48 TL: alacaklıyız, bu yüzden karşı tarafa tek iade borcu açılır.
  assert.equal(final.totals.netPayableCents, -48_00);
  await patch("haz", final.id, { action: "submit" });
  const silent = await patch("yon", final.id, { action: "approve" });
  assert.deepEqual([silent.status, silent.code], [409, "NEGATIVE_NET"]);
  const both = await Promise.all([1, 2].map(() => patch("yon", final.id, { action: "approve", negativeNetApproved: true })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM receivables WHERE source_id=?").get(final.id).n, 0, "eksi dönem alacak açmaz");
  assert.deepEqual({ ...sql.prepare("SELECT COUNT(*) n, SUM(amount_cents) a, MAX(creditor_name) c FROM hakedis_payables WHERE source_id=?").get(final.id) }, { n: 1, a: 48_00, c: "Liman Yapı" });
  const data = await list("?summary=1"), sum = api.filter.summarizeContract(data.contracts.find((x) => x.id === c.id), data.reports, data.balances, data.today);
  // Onaylı işler: 600 + 1.800 − 40 = 2.360; KDV ile 2.832. Açık alacak 2.880, iade 48.
  assert.deepEqual([sum.doneCents, sum.openCents, sum.refundCents], [2_360_00, 2_832_00, 48_00]);
  assert.equal(sql.prepare("SELECT status s FROM hakedis_contracts WHERE id=?").get(c.id).s, "tamamlandi");
  assert.equal((await post("haz", { action: "create_report", contractId: c.id, periodStart: "2026-04-01", periodEnd: "2026-04-30" })).status, 409);
});

test("iş artışı ikinci kişi onaylayınca bedele yansır; onaylı eski hak edişin oranı değişmez", async () => {
  const c = await contract("yapim_birim", [{ pozNo: "A", description: "Kazı", unit: "m3", contractQtyMilli: 300_000, unitPriceCents: 10_00 }], { contractAmountCents: 1_000_00 });
  const one = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 100_000 }] });
  assert.equal((await approve(one.id)).totals.contractCompletionPct, 100);
  const add = await post("haz", { action: "add_change", contractId: c.id, changeDate: "2026-02-01", amountCents: 1_000_00, reason: REASON });
  assert.equal(add.status, 200);
  const body = { periodStart: "2026-02-01", periodEnd: "2026-02-28", action: "create_report", contractId: c.id, measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 50_000 }] };
  assert.equal((await post("haz", body)).code, "CONTRACT_QTY_OVERRUN", "onaysız artış bedeli büyütmez");
  assert.equal((await post("haz", { action: "decide_change", id: add.id, approve: true })).status, 403);
  assert.equal((await post("yon", { action: "decide_change", id: add.id, approve: true })).status, 200);
  assert.equal((await post("yon", { action: "decide_change", id: add.id, approve: false })).status, 409);
  assert.equal((await post("haz", body)).status, 201);
  const reports = (await list("?summary=1")).reports.filter((x) => x.contract_id === c.id);
  assert.deepEqual(reports.map((x) => x.totals.contractCompletionPct).sort((a, b) => a - b), [75, 100]);
});

test("eski kayıt: tür alanları boş sözleşme ve onaylı hak ediş aynı tutarla açılır", async () => {
  const c = await post("haz", { action: "create_contract", contractNo: "ESKI", title: "Eski", employerName: "X", contractAmountCents: 1_000_000, boqItems: [{ pozNo: "1", description: "a", contractQtyMilli: 33_333, unitPriceCents: 123_45 }] });
  const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 12_345 }], priceDiffCents: 10_00, penaltyDeductionCents: 5_00 });
  const { totals } = await approve(r.id);
  sql.prepare("UPDATE hakedis_reports SET contract_amount_snapshot=NULL, price_diff_json=NULL WHERE id=?").run(r.id);
  const again = await (await api.one.GET(req("yon", `/api/hakedis/${r.id}`, "GET", undefined, "o"), ctx(r.id))).json();
  assert.deepEqual(again.totals, totals);
  // 12,345 × 123,45 = 1.523,99; +10 = 1.533,99; KDV %20 306,80; tevkifat 4/10 122,72; teminat %5 76,70; ceza 5 → net 1.636,37
  assert.equal(totals.netPayableCents, 1_636_37);
  assert.equal(again.contract.contract_type, null);
});

const rows = (...list) => list.map(([pozNo, unitPriceCents, contractQtyMilli = 10_000]) => ({ pozNo, description: `${pozNo.trim()} işi`, unit: "m2", contractQtyMilli, unitPriceCents }));
test("poz aktarımı: yeniden yüklemede çift poz açılmaz, değişen güncellenir, geri alınır", async () => {
  const c = await contract("yapim_birim", []);
  const load = (list, user = "haz", org = "o") => post(user, { action: "import_boq", contractId: c.id, fileName: "kesif.xlsx", rows: list }, org);
  const count = () => sql.prepare("SELECT COUNT(*) n FROM hakedis_boq_items WHERE contract_id=?").get(c.id).n;
  assert.deepEqual({ ...(await load(rows(["15.1", 100], ["15.2", 200]))), importId: 0 }, { status: 200, ok: true, importId: 0, added: 2, changed: 0, unchanged: 0 });
  assert.equal((await load(rows(["15.1", 100], [" 15.2 ", 200]))).unchanged, 2); assert.equal(count(), 2);
  const second = await load(rows(["15.1", 150], ["15.3", 300]));
  assert.deepEqual([second.added, second.changed, count()], [1, 1, 3]);
  assert.equal((await load(rows(["15.9", 1], ["15.9", 2]))).status, 409);
  assert.equal((await load(rows(["15.9", -1]))).status, 400); assert.equal(count(), 3, "hatalı dosyadan hiçbir satır yazılmaz");
  assert.equal((await load(rows(["15.9", 1]), "yabanci", "b")).status, 404);
  assert.equal((await load(rows(["15.9", 1]), "isci")).status, 403);
  assert.equal((await post("yabanci", { action: "undo_import", importId: second.importId }, "b")).status, 404);
  assert.equal((await post("haz", { action: "undo_import", importId: second.importId })).status, 200);
  assert.equal(count(), 2); assert.equal(sql.prepare("SELECT unit_price_cents p FROM hakedis_boq_items WHERE contract_id=? AND poz_no='15.1'").get(c.id).p, 100);
  assert.equal((await post("haz", { action: "undo_import", importId: second.importId })).status, 409);
  const both = await Promise.all([load(rows(["20.1", 1])), load(rows(["20.1", 1]))]);
  assert.equal(count(), 3, "eşzamanlı iki yükleme aynı pozu iki kez açmaz"); assert.ok(both.some((r) => r.status === 200));
  assert.equal((await load(Array.from({ length: 2001 }, (_, i) => rows([`z${i}`, 1])[0]))).status, 413);
  const big = await load(Array.from({ length: 2000 }, (_, i) => rows([`z${i}`, 100])[0])); assert.equal(big.added, 2000);
});

test("onaylı hak edişe giren poz aktarımla değişmez, aktarım geri alınamaz; değiştiren kişi taslağı onaylayamaz", async () => {
  const c = await contract("yapim_birim", []);
  const load = await post("haz", { action: "import_boq", contractId: c.id, rows: rows(["1", 100_00], ["2", 100_00]) });
  const item = sql.prepare("SELECT id FROM hakedis_boq_items WHERE contract_id=? AND poz_no='1'").get(c.id).id;
  const r = await open(c, { measurements: [{ boqItemId: item, currentQtyMilli: 1_000 }], overrunApproved: true, overrunReason: REASON });
  assert.equal((await post("yon", { action: "import_boq", contractId: c.id, rows: rows(["2", 90_00]) })).status, 200);
  assert.equal((await patch("haz", r.id, { action: "submit", overrunApproved: true, overrunReason: REASON })).status, 200);
  assert.equal((await patch("yon", r.id, { action: "approve", overrunApproved: true })).status, 403);
  const blocked = await post("haz", { action: "import_boq", contractId: c.id, rows: rows(["1", 99_00], ["3", 1]) });
  assert.equal(blocked.status, 409); assert.match(blocked.error, /değiştirilemez: 1\./);
  assert.equal((await post("haz", { action: "undo_import", importId: load.importId })).status, 409);
  assert.equal((await post("haz", { action: "bulk_boq", contractId: c.id, ids: [item], op: "delete" })).status, 409);
  assert.equal((await post("haz", { action: "bulk_boq", contractId: c.id, ids: [item], op: "section", value: "Kaba iş" })).status, 200, "bölüm adı hesabı değiştirmez");
});

test("metraj aktarımı yalnız taslağa yazılır, geri alınır, metraj cetveli olan pozu ezmez", async () => {
  const c = await contract("yapim_birim", rows(["1", 100_00], ["2", 100_00]), { contractAmountCents: 5_000_00 });
  const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 1_000 }] });
  const load = (list) => post("haz", { action: "import_measurements", reportId: r.id, fileName: "metraj.csv", rows: list });
  const one = await load([{ boqItemId: c.boqItemIds[0], currentQtyMilli: 2_500 }, { boqItemId: c.boqItemIds[1], currentQtyMilli: 4_000 }]);
  assert.equal(one.status, 200, one.error);
  const qty = () => sql.prepare("SELECT current_qty_milli q FROM hakedis_measurements WHERE report_id=? ORDER BY q").all(r.id).map((x) => x.q);
  assert.deepEqual(qty(), [2_500, 4_000]);
  assert.equal((await post("haz", { action: "undo_import", importId: one.importId })).status, 200); assert.deepEqual(qty(), [0, 1_000]);
  assert.equal((await load([{ boqItemId: "yok", currentQtyMilli: 1 }])).status, 409);
  await save(r.id, { takeoffs: [{ boq_item_id: c.boqItemIds[0], count_milli: 3_000 }] });
  assert.equal((await load([{ boqItemId: c.boqItemIds[0], currentQtyMilli: 9 }])).status, 409);
  await approve(r.id);
  assert.equal((await load([{ boqItemId: c.boqItemIds[1], currentQtyMilli: 1 }])).status, 409);
});

test("kütüphane, şablon, görünüm ve kesinti türü firmaya; görünüm kişiye özeldir", async () => {
  assert.equal((await post("haz", { action: "save_library", rows: rows(["15.100", 55_00]) })).saved, 1);
  await post("haz", { action: "save_library", rows: rows(["15.100", 60_00]) });
  const found = (await list("?library=15.1")).library; assert.equal(found.length, 1); assert.equal(found[0].unit_price_cents, 60_00);
  assert.equal((await list("?library=%25")).library.length, 0, "arama işareti joker sayılmaz");
  assert.equal((await list("?library=15", "yabanci", "b")).library.length, 0);
  await post("haz", { action: "save_import_template", kind: "poz", name: "Netcad keşfi", mapping: { pozNo: "B" } });
  await post("haz", { action: "save_view", name: "Geciken", filter: { late: true } });
  await post("haz", { action: "save_deduction_type", name: "Yemek bedeli", category: "malzeme" });
  const mine = await list("?summary=1", "haz"), other = await list("?summary=1", "yon"), foreign = await list("?summary=1", "yabanci", "b");
  assert.deepEqual([mine.templates.length, mine.views.length, mine.deductionTypes.length, other.views.length, foreign.templates.length + foreign.deductionTypes.length], [1, 1, 1, 0, 0]);
});

test("bozuk girdi: ağırlığı %100 olmayan fiyat farkı, ölçüsüz metraj ve yabancı firma reddedilir", async () => {
  const c = await contract("yapim_birim", rows(["1", 100]));
  const r = await open(c);
  const update = (body) => patch("haz", r.id, { action: "update", ...body });
  assert.equal((await update({ priceDiff: { rows: [{ name: "a", weightMilli: 90_000, baseMilli: 1, currentMilli: 2 }] } })).status, 400);
  assert.equal((await update({ priceDiff: { rows: [{ name: "a", weightMilli: 100_000, baseMilli: 0, currentMilli: 2 }] } })).status, 400);
  assert.equal((await update({ takeoffs: [{ boq_item_id: c.boqItemIds[0] }] })).status, 400);
  assert.equal((await update({ takeoffs: [{ boq_item_id: "baska", count_milli: 1 }] })).status, 409);
  assert.equal((await update({ takeoffs: [{ boq_item_id: c.boqItemIds[0], count_milli: 1000, is_minus: 1 }] })).status, 400, "minha toplamı eksiye düşüremez");
  assert.equal((await update({ deductions: [{ name: "x", amount_cents: -5 }] })).status, 400);
  assert.equal((await update({ reportKind: "ozel" })).status, 400);
  assert.equal((await patch("yabanci", r.id, { action: "update", takeoffs: [] }, "b")).status, 404);
  assert.equal((await post("yabanci", { action: "add_change", contractId: c.id, changeDate: "2026-01-01", amountCents: 1, reason: REASON }, "b")).status, 404);
});

test("ödeyen tarafta eksi kesin hak ediş alacak açar; Muhasebe borcu alacaktan ayrı, bir kez sayar", async () => {
  const c = await contract("taseron", [{ pozNo: "T", description: "Sıva", unit: "m2", contractQtyMilli: 10_000, unitPriceCents: 100_00 }], { partyRole: "odeyen" });
  const books = async (user = "haz", org = "o") => (await api.money.GET(req(user, "/api/receivables", "GET", undefined, org))).json();
  const before = await books(), left = (x) => x.payableTotals.reduce((s, r) => s + r.remaining_cents, 0);
  await approve((await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 5_000 }] })).id);
  const after = await books();
  assert.equal(left(after) - left(before), 600_00); assert.equal(after.summary.total_cents, before.summary.total_cents, "borç alacak toplamına karışmaz");
  assert.equal(after.payables.filter((r) => r.contract_id === c.id).length, 1); assert.equal(after.receivables.filter((r) => r.contract_id === c.id).length, 0);
  assert.equal((await books("yabanci", "b")).payables.length, 0);
  const final = await open(c, { reportKind: "kesin", measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: -1_000 }] });
  await approve(final.id, { negativeNetApproved: true });
  assert.deepEqual({ ...sql.prepare("SELECT amount_cents a, debtor_name d FROM receivables WHERE source_id=?").get(final.id) }, { a: 120_00, d: "Usta Tesisat" });
  assert.equal(left(await books()), left(after));
});

test("sözleşme bedeli onaydaki veya onaylı dönem yokken düzeltilir, denetim kaydı kalır; değiştiren taslağı onaylayamaz", async () => {
  const c = await contract("yapim_birim", rows(["1", 100_00]), { contractAmountCents: 5_000_00 });
  const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 1_000 }] });
  const set = (contractAmountCents, user = "yon") => post(user, { action: "update_contract", contractId: c.id, contractAmountCents });
  assert.equal((await set(-1)).status, 400); assert.equal((await set(6_000_00)).status, 200);
  assert.equal(sql.prepare("SELECT contract_amount_cents a FROM hakedis_contracts WHERE id=?").get(c.id).a, 6_000_00);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM audit_logs WHERE entity_id=? AND details LIKE 'Sözleşme bedeli düzeltildi:%'").get(c.id).n, 1);
  assert.equal((await patch("haz", r.id, { action: "submit" })).status, 200);
  assert.equal((await patch("yon", r.id, { action: "approve" })).status, 403);
  assert.equal((await set(7_000_00)).status, 409); assert.equal((await post("yon", { action: "update_contract", contractId: c.id, paymentTermsDays: 10 })).status, 200, "diğer koşullar düzenlenir");
});

test("yarış: gönderme sırasında fiyat değişirse hak ediş eski fiyatla onaya düşmez; onayda bayat tutar yeniden hesaplanır", async () => {
  const c = await contract("yapim_birim", rows(["1", 100_00]), { contractAmountCents: 5_000_00 });
  const r = await open(c, { measurements: [{ boqItemId: c.boqItemIds[0], currentQtyMilli: 2_000 }] });
  const db = globalThis.__teksanorTestEnv.DB, batch = db.batch;
  db.batch = async (items) => { db.batch = batch; assert.equal((await post("haz", { action: "update_boq_item", id: c.boqItemIds[0], unitPriceCents: 90_00 })).status, 200); return batch(items); };
  const blocked = await patch("haz", r.id, { action: "submit" });
  assert.deepEqual([blocked.status, blocked.code], [409, "REPORT_CHANGED"]);
  assert.equal((await patch("haz", r.id, { action: "submit" })).totals.currentGrossCents, 180_00);
  sql.prepare("UPDATE hakedis_boq_items SET unit_price_cents=8000 WHERE id=?").run(c.boqItemIds[0]);
  assert.equal((await patch("yon", r.id, { action: "approve" })).code, "PREVIOUS_CHANGED");
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM receivables WHERE source_id=?").get(r.id).n, 0);
  assert.equal((await patch("yon", r.id, { action: "approve" })).totals.currentGrossCents, 160_00);
});

test("dışa aktarılan Excel'de =, +, - ve @ ile başlayan metin formül olmaz", async () => {
  const { default: ExcelJS } = await import("exceljs"), bad = ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)"];
  const c = await contract("taseron", bad.map((text, i) => ({ pozNo: `${text}${i}`, description: text, unit: "m2", contractQtyMilli: 10_000, unitPriceCents: 100, section: text })), { title: bad[0], contractorName: bad[1], partyRole: "odeyen" });
  const r = await open(c), item = c.boqItemIds[0];
  await save(r.id, { notes: bad[3], takeoffs: bad.map((text) => ({ boq_item_id: item, place: text, doc_no: text, count_milli: 1000 })), deductions: bad.map((text) => ({ name: text, note: text, amount_cents: 1 })), priceDiff: { method: bad[2], rows: [{ name: bad[0], weightMilli: 100_000, baseMilli: 1000, currentMilli: 1000 }] } });
  const files = [await api.one.GET(req("haz", `/api/hakedis/${r.id}?format=xlsx`, "GET", undefined, "o"), ctx(r.id)), await api.list.GET(req("haz", "/api/hakedis?summary=1&export=liste", "GET", undefined, "o")), await api.list.GET(req("haz", `/api/hakedis?template=metraj&contractId=${c.id}`, "GET", undefined, "o"))];
  let neutral = 0;
  for (const response of files) {
    assert.equal(response.status, 200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await response.arrayBuffer()));
    wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((cell) => {
      if (typeof cell.value === "string") { assert.doesNotMatch(cell.value, /^[=+\-@]/, `${ws.name} ${cell.address}`); if (/^'[=+\-@]/.test(cell.value)) neutral += 1; }
      if (cell.formula) assert.doesNotMatch(cell.formula, /HYPERLINK|A1\)|1\+1/);
    })));
  }
  assert.ok(neutral > 25, String(neutral));
});
