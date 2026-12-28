// Hak ediş isteklerindeki satır listelerini doğrular. Tutar ve toplamlar istemciden alınmaz, sunucuda hesaplanır.
import { getDb } from "./db";
import {
  assertDate, assertInt, assertRateMpct, DEDUCTION_CATEGORIES, HakedisValidationError, MAX_QTY_MILLI, priceDifference, REPORT_KINDS, takeoffQtyMilli,
  type DeductionCategory, type DeductionRow, type HakedisReport, type PriceDiffDetail, type ReportKind, type TakeoffRow,
} from "./hakedis-calc";

type Raw = Record<string, unknown>;
export const MAX_TAKEOFF_ROWS = 2000;
export const cleanText = (value: unknown, limit: number) => String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, limit);

export function readRows(value: unknown, limit: number, label: string): Raw[] {
  if (!Array.isArray(value)) throw new HakedisValidationError(`${label} listesi geçersiz.`);
  if (value.length > limit) throw new HakedisValidationError(`${label} en çok ${limit} satır olabilir.`, 413);
  if (value.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new HakedisValidationError(`${label} listesinde geçersiz satır var.`);
  return value as Raw[];
}

export function readTakeoffs(value: unknown): TakeoffRow[] {
  return readRows(value, MAX_TAKEOFF_ROWS, "Metraj cetveli").map((row, index) => {
    const size = (raw: unknown) => (raw === null || raw === undefined || raw === "" ? null : assertInt(raw, `Metraj satırı ${index + 1}`, { min: 0, max: MAX_QTY_MILLI }));
    const parsed = {
      boq_item_id: cleanText(row.boq_item_id, 80), place: cleanText(row.place, 200), doc_no: cleanText(row.doc_no, 60),
      measured_on: row.measured_on ? assertDate(row.measured_on, `Metraj satırı ${index + 1} tarihi`) : null,
      count_milli: size(row.count_milli), width_milli: size(row.width_milli), length_milli: size(row.length_milli), height_milli: size(row.height_milli),
      is_minus: row.is_minus ? 1 : 0,
    };
    if ([parsed.count_milli, parsed.width_milli, parsed.length_milli, parsed.height_milli].every((item) => item === null)) throw new HakedisValidationError(`Metraj satırı ${index + 1} için en az bir ölçü yazın.`);
    return { ...parsed, qty_milli: takeoffQtyMilli(parsed) };
  });
}

export function readDeductions(value: unknown): DeductionRow[] {
  return readRows(value, 40, "Kesinti").map((row, index) => {
    const name = cleanText(row.name, 80);
    if (!name) throw new HakedisValidationError(`Kesinti satırı ${index + 1} için ad yazın.`);
    const category = (Object.hasOwn(DEDUCTION_CATEGORIES, String(row.category)) ? row.category : "diger") as DeductionCategory;
    const rate = row.rate_mpct === null || row.rate_mpct === undefined || row.rate_mpct === "" ? null : assertRateMpct(row.rate_mpct, `${name} oranı`);
    return { name, category, rate_mpct: rate, amount_cents: rate === null ? assertInt(row.amount_cents ?? 0, name, { min: 0 }) : 0, note: cleanText(row.note, 200) };
  });
}

export function readPriceDiff(value: unknown): PriceDiffDetail {
  const raw = (value ?? {}) as Raw;
  const rows = readRows(raw.rows ?? [], 30, "Fiyat farkı").map((row, index) => {
    const label = `Fiyat farkı satırı ${index + 1}`;
    return {
      name: cleanText(row.name, 80) || `Endeks ${index + 1}`,
      weightMilli: assertInt(row.weightMilli, `${label} ağırlığı`, { min: 0, max: 100_000 }),
      baseMilli: assertInt(row.baseMilli, `${label} temel endeksi`, { min: 1, max: MAX_QTY_MILLI }),
      currentMilli: assertInt(row.currentMilli, `${label} güncel endeksi`, { min: 1, max: MAX_QTY_MILLI }),
    };
  });
  const detail: PriceDiffDetail = {
    basisCents: raw.basisCents === null || raw.basisCents === undefined || raw.basisCents === "" ? null : assertInt(raw.basisCents, "Fiyat farkına esas tutar", { min: 0 }),
    factorMilli: assertInt(raw.factorMilli ?? 1000, "Fiyat farkı çarpanı", { min: 0, max: 10_000 }), method: cleanText(raw.method, 300), rows,
  };
  // Ağırlıklar %100 değilse sonuç anlamsızdır; eksik satır sessizce fiyat farkını değiştirmesin.
  if (rows.length && priceDifference(detail).weightMilli !== 100_000) throw new HakedisValidationError("Fiyat farkı ağırlıklarının toplamı %100 olmalıdır. Fiyat farkı verilmeyen kısmı, temel ve güncel endeksi 1 olan ayrı bir satır olarak yazın.");
  return detail;
}

/** Son hak edişten sonra yalnız kesin hak ediş, kesin hak edişten sonra hiçbir dönem açılmaz. */
export async function resolveReportKind(orgId: string, contractId: string, value: unknown, current?: Pick<HakedisReport, "id" | "hakedis_no">): Promise<ReportKind> {
  const kind = REPORT_KINDS.find((item) => item === value);
  if (!kind) throw new HakedisValidationError("Hak ediş türü ara, son veya kesin olmalıdır.");
  const others = (await getDb().prepare("SELECT hakedis_no, report_kind FROM hakedis_reports WHERE organization_id = ? AND contract_id = ? AND id <> ?").bind(orgId, contractId, current?.id ?? "").all<{ hakedis_no: number; report_kind: ReportKind }>()).results;
  const earlier = others.filter((row) => !current || row.hakedis_no < current.hakedis_no);
  if (earlier.some((row) => row.report_kind === "kesin")) throw new HakedisValidationError("Bu sözleşmenin kesin hak edişi açılmış; yeni dönem eklenemez.", 409);
  if (kind !== "kesin" && earlier.some((row) => row.report_kind === "son")) throw new HakedisValidationError("Son hak edişten sonra yalnız kesin hak ediş açılabilir.", 409);
  if (kind !== "ara" && current && others.some((row) => row.hakedis_no > current.hakedis_no)) throw new HakedisValidationError("Sonrasında açılmış dönem varken bu dönem son veya kesin yapılamaz.", 409);
  return kind;
}
