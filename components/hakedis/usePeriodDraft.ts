"use client";
import { useMemo, useState } from "react";
import {
  calculateHakedis, deductionAmountCents, findOverruns, priceDifference, takeoffQtyMilli,
  type DeductionCategory, type HakedisDetailBundle, type PriceDiffDetail, type ReportKind, type TakeoffRow, type TevkifatNum, type VatRate,
} from "@/lib/hakedis-calc";
import { centsToInput, milliToInput } from "@/lib/money-input";
import { parseNumber, type NumberKind } from "./shared";

export type TakeoffDraft = { boq_item_id: string; place: string; doc_no: string; measured_on: string; dims: [string, string, string, string]; is_minus: boolean };
export type DeductionDraft = { name: string; category: DeductionCategory; mode: "tutar" | "oran"; value: string; note: string };
export type PriceRowDraft = { name: string; weight: string; base: string; current: string };
export type PeriodDraft = {
  lines: Record<string, { qty: string; note: string }>;
  takeoffs: TakeoffDraft[]; deductions: DeductionDraft[];
  priceMode: "elle" | "endeks"; priceDiff: string; priceBasis: string; priceFactor: string; priceMethod: string; priceRows: PriceRowDraft[];
  vat: VatRate; tevkifat: TevkifatNum; retention: string; advance: string; penalty: string; stamp: string; withholding: string;
  notes: string; periodStart: string; periodEnd: string; reportKind: ReportKind;
};
const rate = (value: number) => milliToInput(value);

export function draftFrom(bundle: HakedisDetailBundle): PeriodDraft {
  const { report, priceDiff } = bundle;
  return {
    lines: Object.fromEntries(bundle.measurements.map((row) => [row.boq_item_id, { qty: milliToInput(row.current_qty_milli), note: row.note ?? "" }])),
    takeoffs: (bundle.takeoffs ?? []).map((row) => ({ boq_item_id: row.boq_item_id, place: row.place, doc_no: row.doc_no, measured_on: row.measured_on ?? "", is_minus: Boolean(row.is_minus), dims: [milliToInput(row.count_milli), milliToInput(row.width_milli), milliToInput(row.length_milli), milliToInput(row.height_milli)] })),
    deductions: (bundle.deductions ?? []).map((row) => ({ name: row.name, category: row.category, mode: row.rate_mpct === null ? "tutar" : "oran", value: row.rate_mpct === null ? centsToInput(row.amount_cents) : rate(row.rate_mpct), note: row.note })),
    priceMode: priceDiff ? "endeks" : "elle", priceDiff: centsToInput(report.price_diff_cents), priceBasis: priceDiff?.basisCents == null ? "" : centsToInput(priceDiff.basisCents), priceFactor: milliToInput(priceDiff?.factorMilli ?? 1000), priceMethod: priceDiff?.method ?? "",
    priceRows: (priceDiff?.rows ?? []).map((row) => ({ name: row.name, weight: rate(row.weightMilli), base: milliToInput(row.baseMilli), current: milliToInput(row.currentMilli) })),
    vat: Number(report.vat_rate) as VatRate, tevkifat: Number(report.tevkifat_num) as TevkifatNum, retention: rate(Number(report.retention_bps) * 10), advance: centsToInput(report.advance_deduction_cents), penalty: centsToInput(report.penalty_deduction_cents),
    stamp: rate(report.stamp_rate_mpct), withholding: rate(report.withholding_rate_mpct), notes: report.notes ?? "", periodStart: report.period_start, periodEnd: report.period_end, reportKind: report.report_kind ?? "ara",
  };
}

/** Taslağı sunucuyla aynı hesap motorundan geçirir. `problems` doluysa kayıt düğmesi çalışmaz; yanlış yazım 0 sayılmaz. */
export function readDraft(bundle: HakedisDetailBundle, draft: PeriodDraft) {
  const problems: string[] = [];
  const read = (text: string, kind: NumberKind, label: string, min = 0) => {
    const value = parseNumber(text, kind);
    if (value === null) problems.push(`${label}: “${text}” anlaşılmadı.`);
    else if (value < min) problems.push(`${label} eksi olamaz.`);
    return value === null || value < min ? 0 : value;
  };
  const poz = new Map(bundle.measurements.map((row) => [row.boq_item_id, row]));
  const takeoffs: TakeoffRow[] = draft.takeoffs.map((row, index) => {
    const size = row.dims.map((text) => (text.trim() ? read(text, "qty", `Metraj satırı ${index + 1}`) : null));
    const parsed = { boq_item_id: row.boq_item_id, place: row.place, doc_no: row.doc_no, measured_on: row.measured_on || null, count_milli: size[0], width_milli: size[1], length_milli: size[2], height_milli: size[3], is_minus: row.is_minus ? 1 : 0 };
    if (!poz.has(row.boq_item_id)) problems.push(`Metraj satırı ${index + 1} için poz seçin.`);
    if (size.every((value) => value === null)) problems.push(`Metraj satırı ${index + 1} için ölçü yazın.`);
    let qty = 0;
    try { qty = takeoffQtyMilli(parsed); } catch (error) { problems.push((error as Error).message); }
    return { ...parsed, qty_milli: qty };
  });
  const measured = new Map<string, number>();
  for (const row of takeoffs) measured.set(row.boq_item_id, (measured.get(row.boq_item_id) ?? 0) + row.qty_milli);
  const lines = bundle.measurements.map((row) => {
    const allowNegative = draft.reportKind === "kesin" || row.line_kind === "ihzarat", low = allowNegative ? -Number(row.prev_qty_milli) : 0;
    let qty = measured.get(row.boq_item_id) ?? read(draft.lines[row.boq_item_id]?.qty ?? "", "qty", `${row.poz_no} miktarı`, -Number.MAX_SAFE_INTEGER);
    if (qty < low) { problems.push(`${row.poz_no}: ${allowNegative ? "toplam miktar eksiye düşemez" : "bu dönem miktarı eksi olamaz"}.`); qty = 0; }
    return { boqItemId: row.boq_item_id, lineKind: row.line_kind, allowNegative, prevQtyMilli: Number(row.prev_qty_milli), prevAmountCentsOverride: Number(row.prev_amount_cents), currentQtyMilli: qty, unitPriceCents: Number(row.unit_price_cents) };
  });
  const priceDiff: PriceDiffDetail | null = draft.priceMode === "elle" ? null : {
    basisCents: draft.priceBasis.trim() ? read(draft.priceBasis, "money", "Fiyat farkına esas tutar") : null, factorMilli: read(draft.priceFactor, "qty", "Fiyat farkı çarpanı"), method: draft.priceMethod,
    rows: draft.priceRows.map((row, index) => ({ name: row.name || `Endeks ${index + 1}`, weightMilli: read(row.weight, "rate", `${row.name || "Endeks"} ağırlığı`), baseMilli: read(row.base, "qty", `${row.name || "Endeks"} temel endeksi`), currentMilli: read(row.current, "qty", `${row.name || "Endeks"} güncel endeksi`) })),
  };
  if (priceDiff?.rows.some((row) => !row.baseMilli || !row.currentMilli)) problems.push("Fiyat farkı endeksleri sıfırdan büyük olmalıdır.");
  const weight = priceDiff ? priceDiff.rows.reduce((sum, row) => sum + row.weightMilli, 0) : 0;
  if (priceDiff?.rows.length && weight !== 100_000) problems.push(`Fiyat farkı ağırlıklarının toplamı %${milliToInput(weight)}; %100 olmalıdır.`);
  const fixed = {
    contractAmountCents: Number(bundle.contract.contract_amount_cents), lines, advanceDeductionCents: read(draft.advance, "money", "Avans mahsubu"), retentionBps: Math.min(10_000, Math.round(read(draft.retention, "rate", "Teminat oranı") / 10)),
    penaltyDeductionCents: read(draft.penalty, "money", "Ceza / SGK kesintisi"), stampRateMpct: Math.min(100_000, read(draft.stamp, "rate", "Damga vergisi")), withholdingRateMpct: Math.min(100_000, read(draft.withholding, "rate", "Stopaj")), vatRate: draft.vat, tevkifatNum: draft.tevkifat,
  };
  const manual = draft.priceMode === "elle" ? read(draft.priceDiff, "money", "Fiyat farkı", -Number.MAX_SAFE_INTEGER) : 0;
  const deductionInput = draft.deductions.map((row, index) => {
    if (!row.name.trim()) problems.push(`Kesinti satırı ${index + 1} için ad yazın.`);
    const value = read(row.value, row.mode === "oran" ? "rate" : "money", row.name || "Kesinti");
    return { name: row.name, category: row.category, note: row.note, rate_mpct: row.mode === "oran" ? value : null, amount_cents: row.mode === "oran" ? 0 : value };
  });
  let totals = bundle.totals, priceFactor = 0, deductions = deductionInput;
  try {
    const gross = calculateHakedis({ ...fixed, priceDiffCents: 0 }).currentGrossCents;
    const usable = priceDiff && !priceDiff.rows.some((row) => !row.baseMilli) && weight === 100_000;
    const price = usable ? priceDifference(priceDiff, gross) : { factor: 0, cents: manual };
    priceFactor = price.factor;
    deductions = deductionInput.map((row) => ({ ...row, amount_cents: deductionAmountCents(row, gross + price.cents) }));
    totals = calculateHakedis({ ...fixed, priceDiffCents: price.cents, extraDeductionsCents: deductions.reduce((sum, row) => sum + row.amount_cents, 0) });
  } catch (error) { problems.push((error as Error).message); }
  const overruns = findOverruns({
    items: bundle.measurements.map((row, index) => ({ boqItemId: row.boq_item_id, pozNo: row.poz_no, description: row.description, contractQtyMilli: Number(row.contract_qty_milli), cumulativeQtyMilli: totals.lines[index]?.cumulativeQtyMilli ?? 0, currentQtyMilli: totals.lines[index]?.currentQtyMilli ?? 0 })),
    contractAmountCents: fixed.contractAmountCents, cumulativeGrossCents: totals.cumulativeGrossCents, priceDiffCents: totals.priceDiffCents,
  });
  const body = {
    action: "update", vatRate: draft.vat, tevkifatNum: draft.tevkifat, retentionBps: fixed.retentionBps, advanceDeductionCents: fixed.advanceDeductionCents, penaltyDeductionCents: fixed.penaltyDeductionCents, stampRateMpct: fixed.stampRateMpct, withholdingRateMpct: fixed.withholdingRateMpct,
    priceDiff, priceDiffCents: manual, notes: draft.notes, periodStart: draft.periodStart, periodEnd: draft.periodEnd, reportKind: draft.reportKind, takeoffs, deductions: deductionInput,
    measurements: lines.map((line) => ({ boqItemId: line.boqItemId, currentQtyMilli: line.currentQtyMilli, note: draft.lines[line.boqItemId]?.note ?? "" })),
  };
  return { problems, body, totals, overruns, takeoffs, measured, deductions, priceDiff, priceFactor };
}

export function usePeriodDraft(bundle: HakedisDetailBundle | null) {
  const [state, setState] = useState<{ key: string; draft: PeriodDraft; dirty: boolean } | null>(null);
  const key = bundle ? `${bundle.report.id}:${bundle.report.version}:${bundle.contract.boq_version ?? 0}` : "";
  const current = bundle ? (state?.key === key ? state : { key, draft: draftFrom(bundle), dirty: false }) : null;
  const locked = !bundle || ["onaylandi", "onay_bekliyor"].includes(bundle.report.status);
  const parsed = useMemo(() => {
    if (!bundle || !current) return null;
    // Kilitli belge kayıtlı tutarla gösterilir, yeniden hesaplanmaz.
    const live = readDraft(bundle, current.draft);
    return locked ? { ...live, problems: [], totals: bundle.totals, overruns: bundle.overruns } : live;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundle, current?.draft, locked]);
  return {
    draft: current?.draft ?? null, dirty: Boolean(current?.dirty), locked, parsed,
    change: (patch: Partial<PeriodDraft> | ((draft: PeriodDraft) => Partial<PeriodDraft>)) => setState((previous) => { const base = previous?.key === key ? previous.draft : current!.draft; return { key, dirty: true, draft: { ...base, ...(typeof patch === "function" ? patch(base) : patch) } }; }),
    reset: () => setState(null),
  };
}
export type DraftApi = ReturnType<typeof usePeriodDraft>;
