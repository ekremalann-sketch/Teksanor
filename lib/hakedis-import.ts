// Dosyadan okunan tabloyu poz, dönem metrajı veya pursantaj satırlarına çevirir. Karar kullanıcınındır; burada yalnız öneri ve doğrulama yapılır.
import { ALLOWED_UNITS, FULL_PROGRESS_MILLI, MAX_AMOUNT_CENTS, MAX_QTY_MILLI, type HakedisUnit, type LineKind } from "./hakedis-calc";
import { pozKey } from "./hakedis-types";
import { moneyToCents, quantityToMilli } from "./money-input";
import type { Cell } from "./sheet-reader";

export type ImportKind = "poz" | "metraj" | "pursantaj" | "kutuphane";
export const IMPORT_KINDS: Record<ImportKind, string> = { poz: "Keşif / poz listesi", metraj: "Dönem metrajı", pursantaj: "Pursantaj tablosu", kutuphane: "Firma poz kütüphanesi" };
export const FIELD_LABELS = {
  pozNo: "Poz no", description: "Açıklama", unit: "Birim", qty: "Sözleşme miktarı", unitPrice: "Birim fiyat", amount: "Tutar", section: "Bölüm / iş grubu",
  prevQty: "Önceki miktar", currentQty: "Bu dönem miktarı", cumQty: "Toplam (kümülatif) miktar", weight: "Pursantaj %", note: "Not / mahal",
} as const;
export type Field = keyof typeof FIELD_LABELS;
export type Mapping = Partial<Record<Field, number>>;
export const KIND_FIELDS: Record<ImportKind, Field[]> = {
  poz: ["pozNo", "description", "unit", "qty", "unitPrice", "amount", "section"],
  metraj: ["pozNo", "description", "currentQty", "cumQty", "prevQty", "note"],
  pursantaj: ["pozNo", "description", "weight", "amount", "section"],
  kutuphane: ["pozNo", "description", "unit", "unitPrice", "section"],
};

export const normalize = (value: unknown) => String(value ?? "").toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c").replace(/[^a-z0-9%²³]+/g, " ").trim();
// Sıra önemlidir: "bu dönem miktarı" genel "miktar" kalıbından önce denenir.
const PATTERNS: Array<[Field, RegExp]> = [
  ["weight", /pursantaj|agirlik|^(oran|yuzde|%)$|imalat orani/], ["prevQty", /^(onceki|evvelki|gecen)\b(?!.*tutar)/], ["cumQty", /(kumulatif|toplam|genel)\b.*(miktar|metraj)|^kumulatif$/],
  ["currentQty", /(bu (donem|ay|hakedis|hak edis)|donem|gerceklesen|yapilan|imalat)\b.*(miktar|metraj)|^bu (donem|ay|hakedis)$|^metraj$|ilerleme/], ["unitPrice", /(birim|b)\s?(fiyat|f)\w*|^fiyat/],
  ["amount", /tutar|bedel|^toplam$/], ["qty", /miktar|^mik|kesif metraj|sozlesme metraj/], ["unit", /^(birim|birimi|olcu birimi|br|olcu)$/],
  ["pozNo", /poz|kalem no|^(is )?(kod|kodu)$|^no$|imalat no/], ["section", /bolum|is grubu|^grup|kisim|kategori|ana grup/], ["note", /mahal|aciklama notu|^not/], ["description", /tanim|aciklama|is kalemi|imalatin (adi|cinsi)|^isin adi|^cinsi|^adi$|yapilacak is|^imalat$|hizmetin adi|malzeme(nin)? adi/],
];
const fieldOf = (label: string, allowed: Field[]) => (label && label.length < 60 ? PATTERNS.find(([field, pattern]) => allowed.includes(field) && pattern.test(label))?.[0] : undefined);

/** İlk 40 satırda en çok sütun adı tanınan satırı başlık sayar; iki satırlı başlıkta üst satır da okunur. */
export function detectHeader(rows: Cell[][], kind: ImportKind): { headerRow: number; mapping: Mapping } {
  let best = { headerRow: 0, mapping: {} as Mapping, score: 0 };
  for (let index = 0; index < Math.min(rows.length, 40); index += 1) {
    const mapping: Mapping = {}, width = Math.max(rows[index].length, 1);
    for (let column = 0; column < width; column += 1) {
      const own = normalize(rows[index][column]), above = index ? normalize(rows[index - 1][column] ?? (own ? rows[index - 1].slice(0, column).reverse().find((cell) => cell !== null) : null)) : "";
      const field = typeof rows[index][column] === "number" ? undefined : fieldOf(own && above && /^(miktar|metraj|tutar)i?$/.test(own) ? `${above} ${own}` : own || above, KIND_FIELDS[kind]) ?? fieldOf(own, KIND_FIELDS[kind]);
      if (field && mapping[field] === undefined) mapping[field] = column;
    }
    const score = Object.keys(mapping).length;
    if (score > best.score) best = { headerRow: index, mapping, score };
  }
  return { headerRow: best.headerRow, mapping: best.score >= 2 ? best.mapping : {} };
}

const UNIT_ALIASES: Record<string, HakedisUnit> = {
  m: "mt", metre: "mt", mt: "mt", mtul: "mt", ml: "mt", m2: "m2", "m²": "m2", metrekare: "m2", m3: "m3", "m³": "m3", metrekup: "m3", ad: "adet", adet: "adet", kg: "kg", kilogram: "kg", ton: "ton", tn: "ton", set: "set",
  tk: "takım", tkm: "takım", takim: "takım", gun: "gün", saat: "saat", sa: "saat", ay: "ay", yil: "yıl", km: "km", lt: "lt", litre: "lt", sefer: "sefer", paket: "paket", pk: "paket", top: "top", "%": "%", yuzde: "%", goturu: "%",
  "kisi gun": "kişi-gün", "adam gun": "kişi-gün", "kisi ay": "kişi-ay", "adam ay": "kişi-ay", "ekipman gun": "ekipman-gün", "makine gun": "ekipman-gün", "ekipman saat": "ekipman-saat", "makine saat": "ekipman-saat",
};
export function readUnit(value: Cell): HakedisUnit | null {
  const text = normalize(value);
  return ALLOWED_UNITS.find((unit) => normalize(unit) === text) ?? UNIT_ALIASES[text] ?? UNIT_ALIASES[text.replace(/ /g, "")] ?? null;
}
const blank = (value: Cell | undefined) => value === null || value === undefined || value === "";
/** Sayı hücresi olduğu gibi, metin hücresi Türkçe yazımla okunur. Anlaşılmayan değer null döner, 0 sayılmaz. */
export function readNumber(value: Cell, scale: 100 | 1000): number | null {
  if (typeof value === "number") { const scaled = Math.round(Number((value * scale).toPrecision(15))); return value >= 0 && Number.isSafeInteger(scaled) ? scaled : null; }
  const text = String(value ?? "").replace(/^'/, "").replace(/(TL|TRY|₺|USD|EUR|\$|€|%)/gi, "").trim();
  if (!text || /^-+$/.test(text)) return 0;
  return scale === 100 ? moneyToCents(/[.,]\d{3,}$/.test(text) && /,/.test(text) ? Number.isFinite(Number(text.replace(/\./g, "").replace(",", "."))) ? (Math.round(Number(text.replace(/\./g, "").replace(",", ".")) * 100) / 100).toFixed(2).replace(".", ",") : text : text) : quantityToMilli(text);
}

export type ExistingPoz = { id?: string; poz_no: string; description: string; unit: string; contract_qty_milli: number; unit_price_cents: number; section?: string; line_kind?: LineKind; locked?: number; prevQtyMilli?: number; currentQtyMilli?: number; measured?: boolean };
export type RowStatus = "yeni" | "degisen" | "ayni" | "hatali" | "yinelenen" | "kilitli";
export const STATUS_LABELS: Record<RowStatus, string> = { yeni: "Yeni", degisen: "Değişen", ayni: "Aynı", hatali: "Hatalı", yinelenen: "Yinelenen", kilitli: "Kilitli" };
export type ImportRow = {
  line: number; status: RowStatus; problems: string[]; change: string; boqItemId?: string;
  pozNo: string; description: string; unit: string; section: string; lineKind: LineKind; contractQtyMilli: number; unitPriceCents: number; currentQtyMilli: number; weightMilli: number; note: string;
};
export type ImportResult = { rows: ImportRow[]; skipped: Array<{ line: number; reason: string }>; warnings: string[] };

const SIGNATURE = /^(hazirlayan|onaylayan|kontrol eden|duzenleyen|tasdik eden|tanzim eden|yuklenici temsilcisi|imza|kase|unvan|ad(i)? soyad(i)?)\b/;
const TOTAL = /^(ara |genel |alt |kdv |kdvli |bolum |sayfa )?(toplam|toplami|yekun|kdv)\b|^(nakli )?yekun|toplami$|^kdv/;

export function buildImport(input: { rows: Cell[][]; headerRow: number; mapping: Mapping; kind: ImportKind; existing: ExistingPoz[]; budgetCents?: number; numberMissing?: boolean; defaultUnit?: HakedisUnit | ""; }): ImportResult {
  const { rows, mapping, kind, existing } = input, byKey = new Map(existing.map((item) => [pozKey(item.poz_no), item])), byText = new Map(existing.map((item) => [normalize(item.description), item]));
  const out: ImportRow[] = [], skipped: ImportResult["skipped"] = [], warnings: string[] = [], seen = new Map<string, number>();
  let section = "", automatic = 0, signed = false;
  const numeric = (["qty", "unitPrice", "amount", "currentQty", "cumQty", "prevQty", "weight"] as Field[]).filter((field) => mapping[field] !== undefined);
  for (let index = input.headerRow + 1; index < rows.length; index += 1) {
    const row = rows[index], line = index + 1, get = (field: Field): Cell => (mapping[field] === undefined ? null : row[mapping[field]!] ?? null);
    const text = (field: Field, limit: number) => { const value = get(field); return (value === null ? "" : String(value)).trim().slice(0, limit); };
    const filled = row.filter((cell) => !blank(cell));
    if (!filled.length) continue;
    const pozRaw = text("pozNo", 60), description = text("description", 240);
    if (filled.some((cell) => typeof cell === "string" && TOTAL.test(normalize(cell))) && (!pozRaw || TOTAL.test(normalize(pozRaw)))) { skipped.push({ line, reason: "Toplam satırı" }); continue; }
    if (Object.entries(mapping).length > 1 && Object.values(mapping).every((column) => !blank(rows[input.headerRow][column!]) && normalize(rows[input.headerRow][column!]) === normalize(row[column!]))) { skipped.push({ line, reason: "Yinelenen başlık" }); continue; }
    // İmza bloğu: miktar veya fiyat olarak okunan sayı yoksa poz sayılmaz; altındaki ad satırları da ayıklanır.
    const counted = numeric.some((field) => !blank(get(field)) && readNumber(get(field)!, 1000) !== null);
    if (!counted && (signed || filled.some((cell) => typeof cell === "string" && SIGNATURE.test(normalize(cell))))) { signed = true; skipped.push({ line, reason: "İmza satırı" }); continue; }
    signed = false;
    // Sayı ve birim taşımayan kısa satır bölüm başlığıdır; sonraki pozlar bu bölüme yazılır.
    if (numeric.every((field) => blank(get(field))) && !text("unit", 40)) {
      const title = [pozRaw, description].filter((part, at, all) => part && all.indexOf(part) === at).join(" ") || String(filled[0]);
      if (kind !== "metraj" && filled.length <= 3) section = title.slice(0, 120);
      skipped.push({ line, reason: kind !== "metraj" && filled.length <= 3 ? `Bölüm başlığı: ${title.slice(0, 60)}` : "Sayı içermeyen satır" }); continue;
    }
    const problems: string[] = [];
    let pozNo = pozRaw.replace(/^'/, "");
    const found = pozNo ? byKey.get(pozKey(pozNo)) : byText.get(normalize(description));
    if (!pozNo && found) pozNo = found.poz_no;
    if (!pozNo && (kind === "pursantaj" || input.numberMissing) && kind !== "metraj") { do automatic += 1; while (byKey.has(`SN-${automatic}`)); pozNo = `SN-${automatic}`; }
    if (!pozNo) problems.push("Poz no yok");
    const read = (field: Field, scale: 100 | 1000, label: string, max: number): number | null => {
      if (mapping[field] === undefined || blank(get(field))) return null;
      const value = readNumber(get(field)!, scale);
      if (value === null) { problems.push(`${label} anlaşılmadı: “${text(field, 30)}”`); return null; }
      if (value > max) { problems.push(`${label} çok büyük`); return null; }
      return value;
    };
    const item: ImportRow = { line, status: "yeni", problems, change: "", boqItemId: found?.id, pozNo, description: description || found?.description || "", unit: found?.unit ?? "adet", section: text("section", 120) || section || found?.section || "", lineKind: found?.line_kind ?? "birim",
      contractQtyMilli: found?.contract_qty_milli ?? 0, unitPriceCents: found?.unit_price_cents ?? 0, currentQtyMilli: 0, weightMilli: 0, note: text("note", 300) };
    if (!item.description && kind !== "metraj") problems.push("Açıklama yok");

    if (kind === "metraj") {
      if (pozNo && !found) problems.push("Bu poz sözleşmede yok");
      const current = read("currentQty", 1000, "Bu dönem miktarı", MAX_QTY_MILLI), total = read("cumQty", 1000, "Toplam miktar", MAX_QTY_MILLI);
      item.currentQtyMilli = current ?? (total === null ? 0 : total - (found?.prevQtyMilli ?? 0));
      if (current === null && total === null && !problems.length) problems.push("Bu dönem veya toplam miktar yok");
      if (item.currentQtyMilli < 0) problems.push("Toplam miktar, onaylı önceki miktardan küçük");
      if (current !== null && total !== null && total !== current + (found?.prevQtyMilli ?? 0)) problems.push("Önceki + bu dönem, toplam miktara eşit değil");
      if (found?.measured) problems.push("Miktarı metraj cetvelinden geliyor");
      if (found && !problems.length) { const before = found.currentQtyMilli ?? 0; item.status = before === item.currentQtyMilli ? "ayni" : before ? "degisen" : "yeni"; if (item.status === "degisen") item.change = "Bu dönem miktarı"; }
    } else if (kind === "pursantaj") {
      item.lineKind = "goturu"; item.unit = "%"; item.contractQtyMilli = FULL_PROGRESS_MILLI;
      const amount = read("amount", 100, "Tutar", MAX_AMOUNT_CENTS), raw = get("weight");
      // Excel'in yüzde biçimli hücresi 0,125 olarak gelir; aşağıda bütün sütuna bakılarak 100 ile çarpılır.
      item.weightMilli = read("weight", 1000, "Pursantaj", MAX_QTY_MILLI) ?? 0;
      if (typeof raw === "number") item.weightMilli = Math.round(raw * 1_000_000) / 1000;
      if (amount !== null) item.unitPriceCents = amount;
      else if (mapping.weight === undefined || blank(raw)) problems.push("Pursantaj veya tutar yok");
    } else {
      const unit = blank(get("unit")) ? input.defaultUnit || (found ? (found.unit as HakedisUnit) : null) : readUnit(get("unit")!) ?? (input.defaultUnit || null);
      if (unit) item.unit = unit; else problems.push(blank(get("unit")) ? "Birim yok" : `Birim tanınmadı: “${text("unit", 20)}”`);
      const qty = read("qty", 1000, "Miktar", MAX_QTY_MILLI), price = read("unitPrice", 100, "Birim fiyat", MAX_AMOUNT_CENTS), amount = /^#/.test(text("amount", 10)) && price !== null ? null : read("amount", 100, "Tutar", MAX_AMOUNT_CENTS); // Metin olarak yazılmış sayıda Excel tutarı #DEĞER! verir; miktar ve fiyat yeterlidir.
      item.lineKind = unit === "%" ? "goturu" : found?.line_kind === "ihzarat" ? "ihzarat" : "birim";
      if (item.lineKind === "goturu") { item.contractQtyMilli = FULL_PROGRESS_MILLI; item.unitPriceCents = amount ?? price ?? item.unitPriceCents; }
      else {
        item.contractQtyMilli = qty ?? (mapping.qty === undefined ? item.contractQtyMilli : 0);
        item.unitPriceCents = price ?? (amount !== null && item.contractQtyMilli ? Math.round((amount * 1000) / item.contractQtyMilli) : mapping.unitPrice === undefined ? item.unitPriceCents : 0);
        if (qty !== null && price !== null && amount !== null && Math.abs((qty * price) / 1000 - amount) > Math.max(100, amount * 0.001)) problems.push("Miktar × birim fiyat, tutara eşit değil");
      }
      if (kind === "poz" && !item.unitPriceCents && !problems.length && !found) problems.push("Birim fiyat yok");
    }
    const key = pozKey(pozNo);
    if (key && seen.has(key)) { item.status = "yinelenen"; problems.push(`Aynı poz ${seen.get(key)}. satırda da var`); } else if (key) seen.set(key, line);
    out.push(item);
  }

  if (kind === "pursantaj") {
    const weighted = out.filter((row) => row.weightMilli > 0), sum = weighted.reduce((total, row) => total + row.weightMilli, 0);
    const scale = sum > 0 && sum <= 1_010 && weighted.length > 0 ? 100 : 1, total = sum * scale;
    for (const row of weighted) row.weightMilli = Math.round(row.weightMilli * scale);
    if (weighted.length && Math.abs(total - 100_000) > 5) warnings.push(`Pursantaj toplamı %${(total / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 3 })}; %100 olmalı.`);
    const priced = out.some((row) => row.unitPriceCents > 0 && row.weightMilli === 0);
    if (mapping.amount === undefined && !priced) {
      const budget = input.budgetCents ?? 0;
      if (!budget && weighted.length) warnings.push("Pursantajı tutara çevirmek için dağıtılacak bedeli yazın.");
      let left = budget;
      for (const row of weighted) { row.unitPriceCents = Math.round((budget * row.weightMilli) / 100_000); left -= row.unitPriceCents; }
      // Yuvarlama farkı en büyük satıra eklenir; toplam bedele kuruşu kuruşuna eşit kalır.
      if (budget && weighted.length && Math.abs(total - 100_000) <= 5) weighted.reduce((max, row) => (row.unitPriceCents > max.unitPriceCents ? row : max)).unitPriceCents += left;
    }
  }
  if (kind !== "metraj") for (const row of out) {
    const old = byKey.get(pozKey(row.pozNo));
    if (row.status === "yinelenen" || !old || row.problems.length) continue;
    const changes = [
      old.description !== row.description && "Açıklama", old.unit !== row.unit && "Birim", kind !== "kutuphane" && old.contract_qty_milli !== row.contractQtyMilli && "Miktar", old.unit_price_cents !== row.unitPriceCents && "Fiyat", (old.line_kind ?? "birim") !== row.lineKind && "Ödeme biçimi", (old.section ?? "") !== row.section && "Bölüm",
    ].filter((value): value is string => Boolean(value));
    row.status = !changes.length ? "ayni" : old.locked && changes.some((value) => value !== "Bölüm") ? "kilitli" : "degisen"; row.change = changes.join(", ");
    if (row.status === "kilitli") row.problems.push("Onaylı veya onaydaki hak edişte kullanılmış; değiştirilemez");
  }
  for (const row of out) if (row.problems.length && row.status !== "yinelenen" && row.status !== "kilitli") row.status = "hatali";
  return { rows: out, skipped, warnings };
}

/** Kayıtlı şablon sütunu başlık adıyla hatırlar; sütun yeri değişse de eşleşir. */
export function mappingToTemplate(mapping: Mapping, header: Cell[]): Record<string, string> {
  return Object.fromEntries(Object.entries(mapping).map(([field, column]) => [field, normalize(header[column!]) || `#${column}`]));
}
export function templateToMapping(template: Record<string, string>, rows: Cell[][]): { headerRow: number; mapping: Mapping } | null {
  let best: { headerRow: number; mapping: Mapping; score: number } | null = null;
  for (let index = 0; index < Math.min(rows.length, 40); index += 1) {
    const names = rows[index].map(normalize), mapping: Mapping = {};
    for (const [field, name] of Object.entries(template)) { const column = name.startsWith("#") ? Number(name.slice(1)) : names.indexOf(name); if (field in FIELD_LABELS && column >= 0) mapping[field as Field] = column; }
    const score = Object.values(template).filter((name) => !name.startsWith("#") && names.includes(name)).length;
    if (score && (!best || score > best.score)) best = { headerRow: index, mapping, score };
  }
  return best;
}
