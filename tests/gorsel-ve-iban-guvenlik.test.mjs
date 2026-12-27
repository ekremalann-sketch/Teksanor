// Görsel metaverisi (KVKK: konum bilgisi), logo yapısı, IBAN iki yönetici onayı ve ilk açılış yarışı.
import assert from "node:assert/strict";
import test from "node:test";
import { createHarness } from "./helpers/harness.mjs";

const h = await createHarness("gorsel-iban", {
  photo: "./lib/photo-policy.ts", jobs: "./app/api/service/jobs/route.ts", uploads: "./app/api/uploads/route.ts", dashboard: "./app/api/dashboard/route.ts",
  logo: "./app/api/organization/logo/route.ts", org: "./app/api/organization/route.ts", iban: "./app/api/organization/iban/route.ts",
}, { strictBindings: true });
const { api, sql, req, tokens } = h;
await h.user("sahip", "o", "owner", "owner"); await h.user("ortak", "o", "admin", "company_admin");
await h.user("muhasebe", "o", "member", "finance"); await h.user("teknisyen", "o", "member", "employee"); await h.user("ik", "o", "member", "hr");
await h.user("tek", "k", "owner", "owner");

const bytes = (b64) => Uint8Array.from(Buffer.from(b64, "base64"));
const JPEG = bytes("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAGAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAAnHX/2Q==");
const PNG = bytes("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMwTpuJFTEMpAQAvYY5YeechNwAAAAASUVORK5CYII=");
const join = (...parts) => new Uint8Array(parts.flatMap((p) => [...p]));
const text = (s) => new TextEncoder().encode(s);
const segment = (marker, body) => join([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255], body);
const withSegment = (marker, body) => join(JPEG.slice(0, 2), segment(marker, body), JPEG.slice(2));
const crc = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
const u32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const chunk = (tag, body) => join(u32(body.length), text(tag), body, u32(crc(join(text(tag), body))));
const pngWith = (tag, body) => join(PNG.slice(0, 33), chunk(tag, body), PNG.slice(33));
const ok = (type, b) => api.photo.acceptPhoto(type, b.length, b.buffer).ok;
const GPS = text("Exif\0\0MM\0*GPSLatitude 38 25 N");

test("yalın JPEG ve PNG kabul edilir; konum, yorum, metin, renk profili, ek ve bozuk veri reddedilir", () => {
  assert.ok(ok("image/jpeg", JPEG)); assert.ok(ok("image/png", PNG));
  for (const [name, b] of [["EXIF/GPS", withSegment(0xe1, GPS)], ["yorum", withSegment(0xfe, text("ali@ornek.test"))], ["ICC", withSegment(0xe2, text("ICC_PROFILE\0"))], ["üretici", withSegment(0xed, text("Photoshop 3.0"))], ["ek HTML", join(JPEG, text("<script>1</script>"))], ["kesik", JPEG.slice(0, -2)], ["yalnız başlık", join(JPEG.slice(0, 4), new Uint8Array(200))]]) assert.equal(ok("image/jpeg", b), false, `JPEG ${name}`);
  for (const [name, b] of [["eXIf", pngWith("eXIf", GPS)], ["tEXt", pngWith("tEXt", text("Comment\0gizli"))], ["ek HTML", join(PNG, text("<html>"))], ["yalnız başlık", join(PNG.slice(0, 33), new Uint8Array(60))], ["bozuk sağlama", (() => { const x = PNG.slice(); x[50] ^= 1; return x; })()]]) assert.equal(ok("image/png", b), false, `PNG ${name}`);
  assert.match(api.photo.acceptPhoto("image/jpeg", 1, withSegment(0xe1, GPS).buffer).error, /konum/);
});

test("WebP: iç ve dış boyut uyuşmazlığı, ikinci görüntü, boş görüntü ve renk profili reddedilir", () => {
  const riff = (body) => { const b = join(text("RIFF"), [0, 0, 0, 0], text("WEBP"), body); new DataView(b.buffer).setUint32(4, b.length - 8, true); return b; };
  const le = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
  const part = (tag, body) => join(text(tag), le(body.length), body, body.length & 1 ? [0] : []);
  const lossless = (w, hh) => part("VP8L", join([0x2f], le((w - 1) | ((hh - 1) << 14)), [0]));
  const canvas = (w, hh, flags = 0) => part("VP8X", [flags, 0, 0, 0, w - 1, 0, 0, hh - 1, 0, 0]);
  assert.ok(ok("image/webp", riff(join(canvas(10, 10), lossless(10, 10)))));
  assert.equal(ok("image/webp", riff(join(canvas(10, 10), lossless(16384, 10)))), false);
  assert.equal(ok("image/webp", riff(join(canvas(10, 10), lossless(10, 10), lossless(10, 10)))), false);
  assert.equal(ok("image/webp", riff(join(canvas(10, 10), part("VP8L", [0, 0, 0, 0])))), false);
  const profiled = riff(join(canvas(10, 10, 0x20), part("ICCP", text("gizli metin!")), lossless(10, 10)));
  assert.equal(ok("image/webp", profiled), false);
  const clean = new Uint8Array(api.photo.stripWebpMetadata(profiled.buffer));
  assert.ok(ok("image/webp", clean)); assert.ok(!Buffer.from(clean).includes("gizli"));
});

test("iPhone çıktısındaki EXIF ve üretici parçaları istemcide temizlenince sunucu kabul eder; görüntü aynı kalır", () => {
  const iphone = join(JPEG.slice(0, 2), segment(0xe0, join(text("JFIF\0"), [1, 1, 0, 0, 72, 0, 72, 0, 0])), segment(0xe1, GPS), segment(0xed, text("Photoshop 3.0\0")), JPEG.slice(2));
  assert.equal(ok("image/jpeg", iphone), false);
  const clean = new Uint8Array(api.photo.stripJpegMetadata(iphone.buffer));
  assert.ok(ok("image/jpeg", clean)); assert.ok(!Buffer.from(clean).includes("GPS"));
  assert.deepEqual(clean.slice(-JPEG.length + 2), JPEG.slice(2));
  assert.equal(api.photo.stripJpegMetadata(text("jpeg degil").buffer), null);
});

test("yükleme ucu: konumlu JPEG 400, temiz JPEG 201; yüklenen fotoğraf teknisyenin listesinde görsel olarak döner", async () => {
  globalThis.__teksanorTestEnv.UPLOADS = { put: async () => {}, delete: async () => {}, head: async () => null };
  const job = (await (await api.jobs.POST(req("sahip", "/api/service/jobs", "POST", { action: "create", title: "Pompa", assignedUserId: "teknisyen" }, "o"))).json()).id;
  const send = (b, kind = "photo") => { const fd = new FormData(); fd.set("file", new File([b], "saha.jpg", { type: "image/jpeg" })); fd.set("recordType", "work_order"); fd.set("recordId", job); fd.set("kind", kind); return api.uploads.POST(new Request("https://test.local/api/uploads", { method: "POST", headers: { Cookie: "teksanor_session=" + tokens.teknisyen, "X-Organization-Id": "o", Origin: "https://test.local" }, body: fd })); };
  assert.equal((await send(withSegment(0xe1, GPS))).status, 400);
  assert.equal((await send(JPEG)).status, 201);
  const list = (await (await api.uploads.GET(req("teknisyen", `/api/uploads?recordType=work_order&recordId=${job}`, "GET", undefined, "o"))).json()).files;
  assert.deepEqual(list.map((f) => f.content_type), ["image/jpeg"]);
});

test("logo: ilk baytları doğru ama içi bozuk dosya reddedilir", async () => {
  const put = (b) => api.logo.POST(req("sahip", "/api/organization/logo", "POST", { dataUrl: `data:image/png;base64,${Buffer.from(b).toString("base64")}` }, "o"));
  assert.equal((await put(join(PNG.slice(0, 8), new Uint8Array(300).fill(65)))).status, 400);
  assert.equal((await put(join(PNG, text("<html>")))).status, 400);
  assert.equal((await put(PNG)).status, 200);
});

const A = "TR330006100519786457841326", B = "TR320010009999901234567890", NOTE = "Şube müdürü telefonla teyit etti";
const save = async (user, body, org = "o") => { const r = await api.org.POST(req(user, "/api/organization", "POST", body, org)); return { status: r.status, ...(await r.json()) }; };
const decide = async (user, action, id, org = "o") => { const r = await api.iban.POST(req(user, "/api/organization/iban", "POST", { action, id }, org)); return { status: r.status, ...(await r.json()) }; };
const current = (org = "o") => sql.prepare("SELECT iban, bank_name FROM organization_profiles WHERE organization_id=?").get(org);
const pending = async (user, org = "o") => (await (await api.iban.GET(req(user, "/api/organization/iban", "GET", undefined, org))).json()).pending;

test("IBAN: ilk tanım geçerli olur; değişiklik ikinci yönetici onaylayana kadar uygulanmaz", async () => {
  assert.equal((await save("sahip", { legalName: "Firma", iban: A, bankName: "Banka A", ibanConfirmationNote: "aaaaaaaaaa" })).status, 400, "tekrar eden harf not değildir");
  assert.equal((await save("sahip", { legalName: "Firma", phone: "0232 000 00 00", iban: A, bankName: "Banka A", ibanConfirmationNote: NOTE })).ibanPending, false);
  assert.equal(current().iban, A);
  const change = await save("sahip", { iban: B, bankName: "Banka B", ibanConfirmationNote: `Yeni hesap ${B} teyit edildi` });
  assert.equal(change.ibanPending, true); assert.deepEqual({ ...current() }, { iban: A, bank_name: "Banka A" });
  assert.equal(sql.prepare("SELECT phone FROM organization_profiles WHERE organization_id='o'").get().phone, "0232 000 00 00", "gönderilmeyen alan korunur");
  const rows = sql.prepare("SELECT details FROM audit_logs WHERE organization_id='o' UNION ALL SELECT note FROM iban_change_requests").all();
  assert.ok(rows.every((r) => !String(r.details).includes(B) && !String(r.details).includes(A)), "açık IBAN denetim kaydına ve nota yazılmaz");
  assert.ok(sql.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id='ortak' AND entity_type='iban_change'").get().n >= 2);
  const p = await pending("ortak"); assert.equal(p.canDecide, true); assert.equal((await pending("sahip")).canDecide, false);
  assert.equal((await decide("sahip", "approve", p.id)).status, 403, "isteyen onaylayamaz");
  assert.equal((await decide("muhasebe", "approve", p.id)).status, 403);
  assert.equal((await save("ortak", { iban: "", ibanConfirmationNote: NOTE })).status, 409, "bekleyen istek varken ikincisi açılmaz");
  const both = await Promise.all([decide("ortak", "approve", p.id), decide("ortak", "reject", p.id)]);
  assert.equal(both.filter((r) => r.status === 200).length, 1, "aynı istek iki kez sonuçlanamaz"); assert.ok(both.every((r) => [200, 404, 409].includes(r.status)));
  assert.equal(current().iban, sql.prepare("SELECT status FROM iban_change_requests WHERE id=?").get(p.id).status === "onaylandi" ? B : A);
});

test("IBAN silme ve yalnız banka adını değiştirme de not ve onay ister; ret hesabı değiştirmez", async () => {
  sql.exec(`UPDATE iban_change_requests SET status='iptal' WHERE status='bekliyor'; UPDATE organization_profiles SET iban='${A}', bank_name='Banka A' WHERE organization_id='o'`);
  assert.equal((await save("sahip", { iban: "" })).status, 400);
  assert.equal((await save("sahip", { bankName: "Banka C" })).status, 400);
  assert.equal((await save("sahip", { iban: "", ibanConfirmationNote: NOTE })).ibanPending, true); assert.equal(current().iban, A);
  assert.equal((await decide("ortak", "reject", (await pending("ortak")).id)).status, 200); assert.equal(current().iban, A);
});

test("tek yöneticili firmada değişiklik bekler ve ekran ikinci yönetici gerektiğini bilir", async () => {
  await save("tek", { legalName: "Küçük Firma", iban: A, ibanConfirmationNote: NOTE }, "k");
  assert.equal((await save("tek", { iban: B, ibanConfirmationNote: NOTE }, "k")).ibanPending, true); assert.equal(current("k").iban, A);
  const state = await (await api.iban.GET(req("tek", "/api/organization/iban", "GET", undefined, "k"))).json();
  assert.equal(state.otherManagers, 0);
  assert.equal((await decide("tek", "cancel", state.pending.id, "k")).status, 200);
});

test("banka bilgisi yalnız yönetici ve finansa döner; logo ve panel yanıtında çalışan ile İK görmez", async () => {
  for (const [user, sees] of [["sahip", true], ["muhasebe", true], ["teknisyen", false], ["ik", false]]) {
    const logo = await (await api.logo.GET(req(user, "/api/organization/logo", "GET", undefined, "o"))).json();
    const panel = await (await api.dashboard.GET(req(user, "/api/dashboard", "GET", undefined, "o"))).json();
    assert.equal(Boolean(logo.branding.iban), sees, `logo ${user}`); assert.equal(Boolean(panel.profile.iban), sees, `panel ${user}`);
    assert.ok(logo.branding.logo_data_url);
  }
  assert.equal((await api.iban.GET(req("teknisyen", "/api/organization/iban", "GET", undefined, "o"))).status, 403);
});

test("ilk açılış yarışı: iki sunucu örneği aynı sütunu eklerken geride kalan hata almaz", async () => {
  sql.exec("CREATE TABLE yaris (id TEXT); INSERT INTO yaris VALUES (1)");
  const db = globalThis.__teksanorTestEnv.DB;
  const add = () => api.database.addMissingColumns(db, "yaris", [["a", "TEXT"], ["b", "INTEGER NOT NULL DEFAULT 0"]]);
  await Promise.all([add(), add(), add()]);
  assert.deepEqual(sql.prepare("PRAGMA table_info(yaris)").all().map((c) => c.name), ["id", "a", "b"]);
  await assert.rejects(api.database.addMissingColumns(db, "yaris", [["c", "TEXT NOT NULL"]]), /NOT NULL/i, "başka hatalar gizlenmez");
});
