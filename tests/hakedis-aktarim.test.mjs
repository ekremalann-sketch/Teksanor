// Dosya okuyucu ve aktarım: Türkçe sayı, birleşik hücre, toplam satırı, formül sonucu, bozuk ve kötü niyetli dosya.
import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ExcelJS from "exceljs";
import { createHarness } from "./helpers/harness.mjs";

const { api } = await createHarness("hakedis-aktarim", { reader: "./lib/sheet-reader.ts", imp: "./lib/hakedis-import.ts", money: "./lib/money-input.ts" });
const { readSpreadsheet } = api.reader, { detectHeader, buildImport, readNumber } = api.imp;
const file = async (fill) => { const wb = new ExcelJS.Workbook(); fill(wb); const b = Buffer.from(await wb.xlsx.writeBuffer()); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const run = (rows, kind, extra = {}) => { const d = detectHeader(rows, kind); return { ...d, ...buildImport({ rows, kind, existing: [], ...d, ...extra }) }; };

test("gerçek keşif dosyası: başlık, bölüm, birleşik hücre, ara toplam, formül ve Türkçe sayı", async () => {
  const sheets = await readSpreadsheet("kesif.xlsx", await file((wb) => {
    wb.addWorksheet("Kapak").addRow(["BİRİM FİYAT TEKLİF CETVELİ"]);
    const s = wb.addWorksheet("Keşif");
    s.addRow(["İŞİN ADI: Okul onarımı"]); s.mergeCells("A1:F1"); s.addRow([]);
    s.addRow(["Sıra", "Poz No", "Yapılacak İşin Tanımı", "Ölçü Birimi", "Miktarı", "Birim Fiyatı (TL)", "Tutarı (TL)"]);
    s.addRow([null, "A. İNŞAAT İŞLERİ"]);
    s.addRow([1, "15.150.1005", "C25/30 beton", "m³", 120.5, 2950.4, { formula: "E5*F5", result: 355523.2 }]);
    s.addRow([2, "15.160.1003", "Nervürlü çelik", "Ton", "1.250,50", "24.500,75", null]);
    s.addRow([null, null, "ARA TOPLAM", null, null, null, 9999]);
    s.addRow([null, "B. TESİSAT"]);
    s.addRow([3, "25.100", "=HYPERLINK(\"http://x\")", "furlong", 5, 10, 50]);
    s.addRow([4, "15.150.1005", "Tekrar", "m3", 1, 1, 1]);
    s.addRow([5, "25.200", "Boru", "mtül", 10, "10,000.00", null]);
    s.addRow([6, "25.300", "Vana", "Ad.", 2, 100, 999]);
    s.addRow(["GENEL TOPLAM", null, null, null, null, null, 1]);
  }));
  assert.deepEqual(sheets.map((s) => s.name), ["Kapak", "Keşif"]);
  const r = run(sheets[1].rows, "poz");
  assert.equal(r.headerRow, 2); assert.deepEqual(r.mapping, { pozNo: 1, description: 2, unit: 3, qty: 4, unitPrice: 5, amount: 6 });
  assert.deepEqual(r.rows.map((x) => [x.pozNo, x.status, x.unit, x.contractQtyMilli, x.unitPriceCents, x.section]), [
    ["15.150.1005", "yeni", "m3", 120_500, 295_040, "A. İNŞAAT İŞLERİ"], ["15.160.1003", "yeni", "ton", 1_250_500, 2_450_075, "A. İNŞAAT İŞLERİ"],
    ["25.100", "hatali", "adet", 5_000, 1_000, "B. TESİSAT"], ["15.150.1005", "yinelenen", "m3", 1_000, 100, "B. TESİSAT"],
    ["25.200", "hatali", "mt", 10_000, 0, "B. TESİSAT"], ["25.300", "hatali", "adet", 2_000, 10_000, "B. TESİSAT"]]);
  assert.match(r.rows[4].problems[0], /Birim fiyat anlaşılmadı: “10,000\.00”/); assert.match(r.rows[5].problems[0], /tutara eşit değil/);
  assert.deepEqual(r.skipped.map((x) => x.reason), ["Bölüm başlığı: A. İNŞAAT İŞLERİ", "Toplam satırı", "Bölüm başlığı: B. TESİSAT", "Toplam satırı"]);
});

test("mevcut pozlarla karşılaştırma: aynı, değişen, kilitli; dikey birleşik bölüm hücresi", async () => {
  const [sheet] = await readSpreadsheet("a.xlsx", await file((wb) => { const s = wb.addWorksheet("S"); s.addRow(["İş Grubu", "Poz", "Tanım", "Birim", "Miktar", "Birim Fiyat"]); s.addRow(["Kaba", "1", "a", "m2", 1, 1]); s.addRow([null, "2", "b", "m2", 2, 5]); s.addRow([null, "3", "c", "m2", 3, 9]); s.mergeCells("A2:A4"); }));
  const item = (poz_no, description, qty, price, locked = 0) => ({ id: poz_no, poz_no, description, unit: "m2", contract_qty_milli: qty * 1000, unit_price_cents: price * 100, section: "Kaba", line_kind: "birim", locked });
  const r = run(sheet.rows, "poz", { existing: [item("1", "a", 1, 1), item("2", "b", 2, 4), item("3", "c", 3, 8, 1)] });
  assert.deepEqual(r.rows.map((x) => [x.status, x.change, x.section]), [["ayni", "", "Kaba"], ["degisen", "Fiyat", "Kaba"], ["kilitli", "Fiyat", "Kaba"]]);
});

test("imza bloğu poz sayılmaz; içinde aynı söz geçen gerçek poz korunur", () => {
  const r = run([["Poz No", "Tanım", "Birim", "Miktar", "Birim Fiyat"], ["1", "Kontrol eden cihaz montajı", "adet", 2, 10], ["Hazırlayan", null, null, "Kontrol Eden", "Onaylayan"], ["Ali Veli", null, null, "Ayşe Can", "M. Kaya"], ["2", "Vana", "adet", 1, 5]], "poz");
  assert.deepEqual(r.rows.map((x) => [x.pozNo, x.status]), [["1", "yeni"], ["2", "yeni"]]); assert.deepEqual(r.skipped.map((x) => x.reason), ["İmza satırı", "İmza satırı"]);
});

test("dönem metrajı: iki satırlı başlık, kümülatiften dönem miktarı, tutarsız toplam", () => {
  const rows = [["Poz No", "Miktarlar", null, null], [null, "Önceki", "Bu Dönem", "Toplam Miktar"], ["1", 10, 5, 15], ["2", null, null, 40], ["3", 0, 1, 9], ["yok", 0, 1, 1]];
  const poz = (id, prev) => ({ id, poz_no: id, description: id, unit: "m2", contract_qty_milli: 1e5, unit_price_cents: 1, prevQtyMilli: prev });
  const r = run(rows, "metraj", { headerRow: 1, mapping: { pozNo: 0, prevQty: 1, currentQty: 2, cumQty: 3 }, existing: [poz("1", 10_000), poz("2", 30_000), poz("3", 0)] });
  assert.deepEqual(r.rows.map((x) => [x.status, x.currentQtyMilli]), [["yeni", 5_000], ["yeni", 10_000], ["hatali", 1_000], ["hatali", 1_000]]);
  assert.deepEqual(detectHeader(rows, "metraj").mapping, { pozNo: 0, prevQty: 1, currentQty: 2, cumQty: 3 });
});

test("pursantaj: yüzde biçimli hücre, dağıtım kuruş farkı bırakmaz, toplam %100 değilse uyarır", () => {
  const head = ["İş Grubu Adı", "Açıklama", "Pursantaj %"];
  const total = (list) => run([head, ...list], "pursantaj", { headerRow: 0, mapping: { description: 1, weight: 2 }, budgetCents: 100_000_01 });
  const a = total([[null, "Kaba", 1 / 3], [null, "İnce", 1 / 3], [null, "Tesisat", 1 / 3]]);
  assert.equal(a.rows.reduce((s, x) => s + x.unitPriceCents, 0), 100_000_01); assert.deepEqual(a.warnings, []); assert.equal(a.rows[0].pozNo, "SN-1");
  const b = total([[null, "Kaba", "35,5"], [null, "İnce", "40"]]); assert.match(b.warnings[0], /%75,5/); assert.equal(b.rows[0].unitPriceCents, 35_500_00);
});

test("sayı okuma: Türkçe yazım okunur, anlaşılmayan 0 sayılmaz", () => {
  for (const [value, scale, expected] of [["1.250,50", 100, 125_050], ["1.250,50 TL", 100, 125_050], ["10,000.00", 100, null], ["1.500.00", 100, null], ["12,3456", 100, 1_235], [0.1 + 0.2, 100, 30], [-5, 100, null], ["abc", 1000, null], ["-", 1000, 0], ["1.250", 1000, 1_250_000], ["0.125", 1000, 125], ["1e9", 100, null], ["#REF!", 100, null]]) assert.equal(readNumber(value, scale), expected, String(value));
  assert.deepEqual(["10,000.00", "1.500.00", "", "-1.000,5", "x"].map(api.money.signedMoneyToCents), [null, null, 0, -100_050, null]);
});

test("CSV: noktalı virgül, tırnak, Windows-1254 ve ikili dosya", async () => {
  const text = 'Poz No;İş Tanımı;Birim;Miktar;Birim Fiyat\r\n1;"Duvar; ""sıva""";m²;1.000,5;12,75\r\n';
  const [s] = await readSpreadsheet("a.csv", new TextEncoder().encode("\ufeff" + text).buffer);
  const r = run(s.rows, "poz"); assert.deepEqual([r.rows[0].description, r.rows[0].contractQtyMilli, r.rows[0].unitPriceCents, r.rows[0].status], ['Duvar; "sıva"', 1_000_500, 1_275, "yeni"]);
  const latin = Uint8Array.from([0x49, 0xfe, 0x3b, 0x61]); assert.equal((await readSpreadsheet("a.csv", latin.buffer))[0].rows[0][0], "Iş");
  await assert.rejects(readSpreadsheet("a.csv", Uint8Array.from([1, 0, 0, 2]).buffer), /metin içermiyor/);
});

function zip(entries, tweak = {}) {
  const parts = [], central = []; let offset = 0;
  for (const [name, content] of entries) {
    const n = Buffer.from(name), data = deflateRawSync(content), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(tweak.flags ?? 0, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(100, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    parts.push(l, n, data); central.push(c, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(tweak.count ?? entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...parts, cd, e])).buffer;
}
test("kötü niyetli dosyalar anlaşılır hatayla durur", async () => {
  const book = ["xl/workbook.xml", Buffer.from('<workbook><sheets><sheet name="A" r:id="r1"/></sheets></workbook>')], rels = ["xl/_rels/workbook.xml.rels", Buffer.from('<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>')];
  const started = Date.now();
  await assert.rejects(readSpreadsheet("a.xlsx", zip([book, rels, ["xl/worksheets/sheet1.xml", Buffer.alloc(300 * 1024 * 1024, 32)]])), /açılmış boyutu/);
  assert.ok(Date.now() - started < 20_000);
  await assert.rejects(readSpreadsheet("a.xlsx", zip([book], { flags: 1 })), /parola/);
  await assert.rejects(readSpreadsheet("a.xlsx", zip([book], { count: 5000 })), /iç yapısı/);
  await assert.rejects(readSpreadsheet("a.xlsx", Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0]).buffer), /\.xls/);
  await assert.rejects(readSpreadsheet("a.xlsx", Uint8Array.from([0x50, 0x4b, 3, 4, 9, 9]).buffer), /bozuk/);
  await assert.rejects(readSpreadsheet("a.xlsx", new Uint8Array(9 * 1024 * 1024).buffer), /8 MB/);
  await assert.rejects(readSpreadsheet("a.exe", Uint8Array.from([77, 90, 1]).buffer), /\.xlsx ve \.csv/);
  const xxe = '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&a;&#0;&lt;b&gt;</t></is></c><c r="ZZZ1"><v>1</v></c></row><row r="99999999"><c><v>1</v></c></row></sheetData></worksheet>';
  const [safe] = await readSpreadsheet("a.xlsx", zip([book, rels, ["xl/worksheets/sheet1.xml", Buffer.from(xxe)]]));
  assert.deepEqual([safe.rows[0][0], safe.rows.length, safe.truncated], ["&a;<b>", 1, true]);
});

test("migration dosyası art arda iki kez çalışır", () => {
  const db = new DatabaseSync(":memory:"), text = readFileSync("db/migrations/20261228_hakedis_merkezi.sql", "utf8");
  for (let i = 0; i < 2; i += 1) db.exec(text);
  assert.ok(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get().n >= 10);
});
