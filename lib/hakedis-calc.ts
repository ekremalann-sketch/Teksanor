// Saf tamsayı Hak Ediş hesap motoru, tipler ve biçimlendiriciler (veri tabanı bağımlılığı yok; istemci ve sunucu ortak kullanır).

export const ALLOWED_VAT_RATES = [0, 1, 10, 20] as const;
export type VatRate = (typeof ALLOWED_VAT_RATES)[number];

export const ALLOWED_TEVKIFAT_NUMS = [0, 2, 4, 5, 7, 9] as const;
export type TevkifatNum = (typeof ALLOWED_TEVKIFAT_NUMS)[number];

export const ALLOWED_UNITS = ["m2", "m3", "mt", "adet", "kg", "ton", "set", "gün"] as const;
export type HakedisUnit = (typeof ALLOWED_UNITS)[number];

export const ALLOWED_CURRENCIES = ["TRY", "USD", "EUR"] as const;
export type HakedisCurrency = (typeof ALLOWED_CURRENCIES)[number];

export const CONTRACT_STATUSES = ["aktif", "tamamlandi", "iptal"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const REPORT_STATUSES = ["taslak", "onay_bekliyor", "onaylandi", "reddedildi"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export class HakedisValidationError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;
  constructor(message: string, status = 400, code?: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type OverrunItem = {
  boqItemId: string;
  pozNo: string;
  description: string;
  contractQtyMilli: number;
  cumulativeQtyMilli: number;
  overrunPct: number;
};

export function findQuantityOverruns(
  items: Array<{
    boqItemId: string;
    pozNo: string;
    description: string;
    contractQtyMilli: number;
    cumulativeQtyMilli: number;
  }>,
): OverrunItem[] {
  return items
    .filter((item) => item.contractQtyMilli > 0 && item.cumulativeQtyMilli > item.contractQtyMilli)
    .map((item) => ({
      ...item,
      overrunPct: Math.round((item.cumulativeQtyMilli * 10000) / item.contractQtyMilli) / 100,
    }));
}

export type OrganizationBrandingInfo = {
  organization_id: string;
  legal_name: string | null;
  tax_office: string | null;
  tax_number: string | null;
  address: string | null;
  logo_data_url: string | null;
  logo_mime: string | null;
  brand_color: string | null;
  signatory_name: string | null;
  signatory_title: string | null;
  bank_name: string | null;
  iban: string | null;
};

export type HakedisContract = {
  id: string;
  organization_id: string;
  project_id: string | null;
  contract_no: string;
  title: string;
  employer_name: string;
  employer_tax_no: string | null;
  contractor_name: string | null;
  contract_date: string | null;
  contract_amount_cents: number;
  currency: HakedisCurrency;
  default_vat_rate: VatRate;
  default_tevkifat_num: TevkifatNum;
  default_retention_bps: number;
  status: ContractStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type HakedisBoqItem = {
  id: string;
  organization_id: string;
  contract_id: string;
  poz_no: string;
  description: string;
  unit: HakedisUnit;
  contract_qty_milli: number;
  unit_price_cents: number;
  sort_order: number;
};

export type HakedisReport = {
  id: string;
  organization_id: string;
  contract_id: string;
  hakedis_no: number;
  period_start: string;
  period_end: string;
  status: ReportStatus;
  price_diff_cents: number;
  advance_deduction_cents: number;
  retention_bps: number;
  penalty_deduction_cents: number;
  vat_rate: VatRate;
  tevkifat_num: TevkifatNum;
  notes: string | null;
  prepared_by: string | null;
  submitted_by: string | null;
  decided_by: string | null;
  decision_note: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
};

export type HakedisMeasurement = {
  id: string;
  organization_id: string;
  report_id: string;
  boq_item_id: string;
  prev_qty_milli: number;
  current_qty_milli: number;
  cumulative_qty_milli: number;
  unit_price_cents: number;
  prev_amount_cents: number;
  current_amount_cents: number;
  cumulative_amount_cents: number;
  note: string | null;
};

export type HakedisCalcLineInput = {
  boqItemId: string;
  prevQtyMilli: number;
  currentQtyMilli: number;
  unitPriceCents: number;
  prevAmountCentsOverride?: number;
};

export type HakedisCalcLineResult = {
  boqItemId: string;
  prevQtyMilli: number;
  currentQtyMilli: number;
  cumulativeQtyMilli: number;
  unitPriceCents: number;
  prevAmountCents: number;
  currentAmountCents: number;
  cumulativeAmountCents: number;
};

export type HakedisCalculationInput = {
  contractAmountCents: number;
  prevCumulativeCents?: number;
  lines: HakedisCalcLineInput[];
  priceDiffCents: number;
  advanceDeductionCents: number;
  retentionBps: number;
  penaltyDeductionCents: number;
  vatRate: VatRate;
  tevkifatNum: TevkifatNum;
};

export type HakedisCalculation = {
  lines: HakedisCalcLineResult[];
  prevCumulativeCents: number;
  currentGrossCents: number;
  cumulativeGrossCents: number;
  contractCompletionPct: number;
  priceDiffCents: number;
  subtotalWithPriceDiffCents: number;
  vatRate: VatRate;
  vatCents: number;
  tevkifatNum: TevkifatNum;
  tevkifatCents: number;
  payableVatCents: number;
  retentionBps: number;
  retentionCents: number;
  advanceDeductionCents: number;
  penaltyDeductionCents: number;
  totalDeductionsCents: number;
  netPayableCents: number;
};

export type HakedisDetailBundle = {
  report: HakedisReport & {
    prepared_by_name?: string | null;
    submitted_by_name?: string | null;
    decided_by_name?: string | null;
  };
  contract: HakedisContract;
  boqItems: HakedisBoqItem[];
  measurements: Array<
    HakedisMeasurement & {
      poz_no: string;
      description: string;
      unit: HakedisUnit;
      contract_qty_milli: number;
    }
  >;
  totals: HakedisCalculation;
  branding: OrganizationBrandingInfo;
};

export function assertInt(value: unknown, fieldLabel: string, opts?: { min?: number; max?: number }): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new HakedisValidationError(`${fieldLabel} tam sayı olmalıdır.`);
  }
  if (opts?.min !== undefined && num < opts.min) {
    throw new HakedisValidationError(`${fieldLabel} en az ${opts.min} olmalıdır.`);
  }
  if (opts?.max !== undefined && num > opts.max) {
    throw new HakedisValidationError(`${fieldLabel} en fazla ${opts.max} olabilir.`);
  }
  return num;
}

export function assertVatRate(value: unknown): VatRate {
  const num = assertInt(value, "KDV oranı");
  if (!(ALLOWED_VAT_RATES as readonly number[]).includes(num)) {
    throw new HakedisValidationError("KDV oranı %0, %1, %10 veya %20 olmalıdır.");
  }
  return num as VatRate;
}

export function assertTevkifatNum(value: unknown): TevkifatNum {
  const num = assertInt(value, "KDV tevkifat oranı");
  if (!(ALLOWED_TEVKIFAT_NUMS as readonly number[]).includes(num)) {
    throw new HakedisValidationError("KDV tevkifat payı 0, 2, 4, 5, 7 veya 9 (x/10) olmalıdır.");
  }
  return num as TevkifatNum;
}

export function assertRetentionBps(value: unknown): number {
  return assertInt(value, "Teminat kesintisi oranı (bps)", { min: 0, max: 10000 });
}

export function assertUnit(value: unknown): HakedisUnit {
  const str = String(value ?? "").trim();
  if (!(ALLOWED_UNITS as readonly string[]).includes(str)) {
    throw new HakedisValidationError("Geçersiz birim. Desteklenen birimler: m2, m3, mt, adet, kg, ton, set, gün.");
  }
  return str as HakedisUnit;
}

export function assertCurrency(value: unknown): HakedisCurrency {
  const str = String(value ?? "TRY").trim().toUpperCase();
  if (!(ALLOWED_CURRENCIES as readonly string[]).includes(str)) {
    throw new HakedisValidationError("Para birimi TRY, USD veya EUR olmalıdır.");
  }
  return str as HakedisCurrency;
}

export function computeLineAmountCents(qtyMilli: number, unitPriceCents: number): number {
  const product = BigInt(qtyMilli) * BigInt(unitPriceCents);
  const abs = product < 0n ? -product : product;
  const rounded = (abs + 500n) / 1000n;
  const signed = product < 0n ? -rounded : rounded;
  return Number(signed);
}

export function calculateHakedis(input: HakedisCalculationInput): HakedisCalculation {
  const contractAmountCents = assertInt(input.contractAmountCents, "Sözleşme bedeli", { min: 0 });
  const priceDiffCents = assertInt(input.priceDiffCents, "Fiyat farkı");
  const advanceDeductionCents = assertInt(input.advanceDeductionCents, "Avans mahsubu", { min: 0 });
  const retentionBps = assertRetentionBps(input.retentionBps);
  const penaltyDeductionCents = assertInt(input.penaltyDeductionCents, "Ceza / SGK kesintisi", { min: 0 });
  const vatRate = assertVatRate(input.vatRate);
  const tevkifatNum = assertTevkifatNum(input.tevkifatNum);

  const lines: HakedisCalcLineResult[] = input.lines.map((line) => {
    const prevQtyMilli = assertInt(line.prevQtyMilli, "Önceki miktar", { min: 0 });
    const currentQtyMilli = assertInt(line.currentQtyMilli, "Bu dönem miktarı", { min: 0 });
    const unitPriceCents = assertInt(line.unitPriceCents, "Birim fiyat", { min: 0 });
    const cumulativeQtyMilli = prevQtyMilli + currentQtyMilli;
    const prevAmountCents =
      line.prevAmountCentsOverride !== undefined
        ? assertInt(line.prevAmountCentsOverride, "Önceki tutar", { min: 0 })
        : computeLineAmountCents(prevQtyMilli, unitPriceCents);
    const currentAmountCents = computeLineAmountCents(currentQtyMilli, unitPriceCents);
    const cumulativeAmountCents = prevAmountCents + currentAmountCents;
    return {
      boqItemId: line.boqItemId,
      prevQtyMilli,
      currentQtyMilli,
      cumulativeQtyMilli,
      unitPriceCents,
      prevAmountCents,
      currentAmountCents,
      cumulativeAmountCents,
    };
  });

  const derivedPrevCents = lines.reduce((sum, l) => sum + l.prevAmountCents, 0);
  const prevCumulativeCents =
    input.prevCumulativeCents !== undefined
      ? assertInt(input.prevCumulativeCents, "Önceki kümülatif tutar", { min: 0 })
      : derivedPrevCents;
  const currentGrossCents = lines.reduce((sum, l) => sum + l.currentAmountCents, 0);
  const cumulativeGrossCents = prevCumulativeCents + currentGrossCents;
  const contractCompletionPct =
    contractAmountCents > 0 ? Math.round((cumulativeGrossCents * 10000) / contractAmountCents) / 100 : 0;

  const subtotalWithPriceDiffCents = currentGrossCents + priceDiffCents;
  const vatCents = Math.round((subtotalWithPriceDiffCents * vatRate) / 100);
  const tevkifatCents = Math.round((vatCents * tevkifatNum) / 10);
  const payableVatCents = vatCents - tevkifatCents;
  const retentionCents = Math.round((subtotalWithPriceDiffCents * retentionBps) / 10000);
  const totalDeductionsCents = advanceDeductionCents + retentionCents + penaltyDeductionCents;
  const netPayableCents = subtotalWithPriceDiffCents + payableVatCents - totalDeductionsCents;

  return {
    lines,
    prevCumulativeCents,
    currentGrossCents,
    cumulativeGrossCents,
    contractCompletionPct,
    priceDiffCents,
    subtotalWithPriceDiffCents,
    vatRate,
    vatCents,
    tevkifatNum,
    tevkifatCents,
    payableVatCents,
    retentionBps,
    retentionCents,
    advanceDeductionCents,
    penaltyDeductionCents,
    totalDeductionsCents,
    netPayableCents,
  };
}

export function formatCents(cents: number, currency: string = "TRY"): string {
  const normalized = Object.is(cents, -0) || cents === 0 ? 0 : cents;
  const value = normalized / 100;
  try {
    return value.toLocaleString("tr-TR", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } catch {
    return `${value.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  }
}

export function formatDeductionCents(cents: number, currency: string = "TRY"): string {
  const abs = Math.abs(cents);
  if (abs === 0) return formatCents(0, currency);
  return `-${formatCents(abs, currency)}`;
}

export function formatPercentTr(pct: number): string {
  const normalized = Object.is(pct, -0) || pct === 0 ? 0 : pct;
  return `%${normalized.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatMilli(milli: number): string {
  const normalized = Object.is(milli, -0) || milli === 0 ? 0 : milli;
  const value = normalized / 1000;
  return value.toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: 3 });
}

export function hakedisStatusLabel(status: ReportStatus): string {
  switch (status) {
    case "taslak": return "Taslak";
    case "onay_bekliyor": return "Onay Bekliyor";
    case "onaylandi": return "Onaylandı";
    case "reddedildi": return "Reddedildi";
  }
}

export function tevkifatLabel(num: number): string {
  return num > 0 ? `${num}/10` : "Yok (0/10)";
}

export function formatIbanDisplay(iban: string | null | undefined): string {
  if (!iban) return "";
  return iban.replace(/(.{4})/g, "$1 ").trim();
}
