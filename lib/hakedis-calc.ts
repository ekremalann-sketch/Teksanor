// Saf tamsayı Hak Ediş hesap motoru, tipler ve biçimlendiriciler (veri tabanı bağımlılığı yok; istemci ve sunucu ortak kullanır).

export const ALLOWED_VAT_RATES = [0, 1, 10, 20] as const;
export type VatRate = (typeof ALLOWED_VAT_RATES)[number];

export const ALLOWED_TEVKIFAT_NUMS = [0, 2, 4, 5, 7, 9] as const;
export type TevkifatNum = (typeof ALLOWED_TEVKIFAT_NUMS)[number];

export const ALLOWED_UNITS = ["m2", "m3", "mt", "adet", "kg", "ton", "set", "gün",
  "km", "lt", "saat", "ay", "yıl", "kişi-gün", "kişi-ay", "ekipman-gün", "ekipman-saat", "sefer", "takım", "paket", "top", "%"] as const;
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

/** Tek bir tutar için üst sınır: 1 trilyon (kuruş cinsinden). Üstü yazım hatası sayılır. */
export const MAX_AMOUNT_CENTS = 100_000_000_000_000;
/** Tek bir metraj için üst sınır: 1 milyar birim (binde bir cinsinden). */
export const MAX_QTY_MILLI = 1_000_000_000_000;

export const EMPLOYER_TYPES = ["ozel", "kamu"] as const;
export type EmployerType = (typeof EMPLOYER_TYPES)[number];
export const CONTRACT_KINDS = ["birim_fiyat", "goturu_bedel", "karma"] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

/** Poz satırının ödeme biçimi. Götürü satırda miktar ilerleme yüzdesi, birim fiyat o satırın toplam bedelidir. */
export const LINE_KINDS = ["birim", "goturu", "ihzarat"] as const;
export type LineKind = (typeof LINE_KINDS)[number];
export const LINE_KIND_LABELS: Record<LineKind, string> = { birim: "Birim fiyat", goturu: "Götürü (ilerleme %)", ihzarat: "İhzarat / malzeme" };
export const FULL_PROGRESS_MILLI = 100_000;

export const REPORT_KINDS = ["ara", "son", "kesin"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_KIND_LABELS: Record<ReportKind, string> = { ara: "Ara hak ediş", son: "Son hak ediş", kesin: "Kesin hak ediş" };

export const PARTY_ROLES = ["alacakli", "odeyen"] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

export const DEDUCTION_CATEGORIES = { ceza: "Gecikme / ceza", sgk: "SGK", malzeme: "Malzeme / ekipman bedeli", isg: "İş güvenliği", vergi: "Vergi / harç", diger: "Diğer" } as const;
export type DeductionCategory = keyof typeof DEDUCTION_CATEGORIES;

export type OverrunItem = {
  kind: "miktar" | "sozlesme_disi" | "bedel" | "fiyat_farki";
  boqItemId: string;
  pozNo: string;
  description: string;
  contractQtyMilli: number;
  cumulativeQtyMilli: number;
  /** Sözleşme değerine oran (%); sözleşme değeri 0 ise null. */
  overrunPct: number | null;
};

/** Aşım satırının kısa yazımı: "15.120: %111,65" veya "15.130: sözleşmede miktarı yok". */
export function overrunLabel(item: OverrunItem): string {
  return `${item.pozNo}: ${item.overrunPct === null ? (item.kind === "bedel" ? "sözleşme bedeli girilmemiş" : "sözleşmede miktarı yok") : formatPercentTr(item.overrunPct)}`;
}

export function findQuantityOverruns(
  items: Array<{
    boqItemId: string;
    pozNo: string;
    description: string;
    contractQtyMilli: number;
    cumulativeQtyMilli: number;
  }>,
): OverrunItem[] {
  // Sözleşme miktarı 0 olan pozda yapılan her iş sözleşme dışıdır; o da aşım sayılır.
  return items
    .filter((item) => item.cumulativeQtyMilli > item.contractQtyMilli)
    .map((item) => ({
      ...item,
      kind: item.contractQtyMilli > 0 ? "miktar" as const : "sozlesme_disi" as const,
      overrunPct: item.contractQtyMilli > 0 ? Math.round((item.cumulativeQtyMilli * 10000) / item.contractQtyMilli) / 100 : null,
    }));
}

/**
 * Poz miktarlarının yanında sözleşme bedelini ve olağan dışı fiyat farkını da denetler.
 * Yalnız bu dönemde iş yazılan pozlar sayılır; önceki dönemde onaylanmış aşım yeniden sorulmaz.
 */
export function findOverruns(input: {
  items: Array<Parameters<typeof findQuantityOverruns>[0][number] & { currentQtyMilli: number }>;
  contractAmountCents: number;
  cumulativeGrossCents: number;
  priceDiffCents: number;
}): OverrunItem[] {
  const amount = (kind: "bedel" | "fiyat_farki", pozNo: string, description: string, value: number): OverrunItem => ({
    kind, boqItemId: `_${kind}`, pozNo, description, contractQtyMilli: 0, cumulativeQtyMilli: 0,
    overrunPct: input.contractAmountCents > 0 ? Math.round((value / input.contractAmountCents) * 10000) / 100 : null,
  });
  const working = input.items.filter((item) => item.currentQtyMilli > 0);
  const list = findQuantityOverruns(working.map(({ boqItemId, pozNo, description, contractQtyMilli, cumulativeQtyMilli }) => ({ boqItemId, pozNo, description, contractQtyMilli, cumulativeQtyMilli })));
  if (working.length && input.cumulativeGrossCents > input.contractAmountCents) list.push(amount("bedel", "Sözleşme bedeli", "Kümülatif iş tutarı sözleşme bedelini aşıyor", input.cumulativeGrossCents));
  if (input.priceDiffCents > input.contractAmountCents) list.push(amount("fiyat_farki", "Fiyat farkı", "Fiyat farkı sözleşme bedelinden büyük", input.priceDiffCents));
  return list;
}

/**
 * Kamu işinde iş artışı BİLGİ uyarısı. Kaynak: 4735 sayılı Kanun m.24 (götürü bedelde %10, birim fiyatta %20;
 * birim fiyatlı yapım işlerinde Cumhurbaşkanı kararıyla %40; %80 altında kalan işte ayrı hüküm).
 * Hukuki hüküm vermez, kaydı engellemez; değerlendirme idare ve hukuk danışmanınındır.
 */
export function publicWorkNotice(input: { employerType: string | null | undefined; contractKind: string | null | undefined; contractAmountCents: number; cumulativeGrossCents: number }) {
  // Karma sözleşmede sınır bölüm türüne göre değişir; tek oranla uyarı verilmez.
  if (input.employerType !== "kamu" || input.contractAmountCents <= 0 || input.contractKind === "karma") return null;
  const increasePct = Math.round(((input.cumulativeGrossCents - input.contractAmountCents) / input.contractAmountCents) * 10000) / 100;
  if (increasePct <= 0) return null;
  const limit = input.contractKind === "goturu_bedel" ? 10 : 20;
  const source = "Kaynak: 4735 sayılı Kanun m.24";
  const kind = limit === 10 ? "götürü bedel" : "birim fiyat";
  if (increasePct <= limit) {
    return { level: "bilgi" as const, increasePct, text: `Kamu işi: iş artışı sözleşme bedelinin üstünde (${formatPercentTr(increasePct)}). ${kind} sözleşmede anılan sınır %${limit}. İdarenin iş artışı onayını (olur yazısı no ve tarihi) gerekçeye yazın. ${source}.` };
  }
  return { level: "uyari" as const, increasePct, text: `Kamu işi: iş artışı ${formatPercentTr(increasePct)}, ${kind} sözleşmede anılan %${limit} sınırının üstünde.${limit === 20 ? " Birim fiyatlı yapım işlerinde Cumhurbaşkanı kararıyla %40'a kadar artış öngörülür." : ""} Devam etmeden idare ve hukuk danışmanına sorun. ${source}.` };
}

/** Takvimde var olan YYYY-AA-GG tarihi (1990–2100). */
export function assertDate(value: unknown, fieldLabel: string): string {
  const text = String(value ?? "").trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text || text < "1990-01-01" || text > "2100-12-31") {
    throw new HakedisValidationError(`${fieldLabel} geçerli bir tarih olmalıdır.`);
  }
  return text;
}

export function assertPeriod(start: unknown, end: unknown): { periodStart: string; periodEnd: string } {
  const periodStart = assertDate(start, "Dönem başlangıcı");
  const periodEnd = assertDate(end, "Dönem bitişi");
  if (periodEnd < periodStart) throw new HakedisValidationError("Dönem bitişi başlangıçtan önce olamaz.");
  return { periodStart, periodEnd };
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
  employer_type: EmployerType;
  contract_kind: ContractKind;
  advance_total_cents: number | null;
  payment_terms_days: number | null;
  apply_stamp_tax: number;
  apply_withholding: number;
  /** Eski kayıtlarda boştur; türü ödeme biçiminden anlaşılır (bkz. contractTypeOf). */
  contract_type?: string | null;
  party_role?: PartyRole;
  contractor_tax_no?: string | null;
  parent_contract_id?: string | null;
  end_date?: string | null;
  boq_version?: number;
  /** Onaylı iş artışı/eksilişi toplamı ve sözleşme bedeliyle birlikte geçerli bedel. */
  changes_cents?: number;
  base_amount_cents?: number;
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
  section?: string;
  line_kind?: LineKind;
  /** Onaydaki veya onaylı dönemde kullanıldıysa 1; poz değiştirilemez. */
  locked?: number;
};

export type TakeoffRow = {
  id?: string;
  boq_item_id: string;
  place: string;
  doc_no: string;
  measured_on: string | null;
  count_milli: number | null;
  width_milli: number | null;
  length_milli: number | null;
  height_milli: number | null;
  is_minus: number;
  qty_milli: number;
};

export type DeductionRow = { id?: string; name: string; category: DeductionCategory; rate_mpct: number | null; amount_cents: number; note: string };
export type PriceDiffRow = { name: string; weightMilli: number; baseMilli: number; currentMilli: number };
export type PriceDiffDetail = { /** Boşsa dönemin iş tutarı esas alınır. */ basisCents: number | null; factorMilli: number; method: string; rows: PriceDiffRow[] };
export type ContractChange = {
  id: string; contract_id: string; change_date: string; amount_cents: number; extra_days: number; reason: string; document_ref: string;
  status: "bekliyor" | "onaylandi" | "reddedildi"; created_by: string; created_by_name?: string | null; decided_by_name?: string | null;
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
  stamp_rate_mpct: number;
  withholding_rate_mpct: number;
  tax_source: string | null;
  overrun_reason: string | null;
  overrun_approved_by: string | null;
  overrun_approved_at: string | null;
  report_kind?: ReportKind;
  price_diff_json?: string | null;
  extra_deductions_cents?: number;
  contract_amount_snapshot?: number | null;
  version: number;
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
  lineKind?: LineKind;
  /** İhzarat mahsubunda ve kesin hak ediş düzeltmesinde bu dönem eksi olabilir; toplam eksiye düşemez. */
  allowNegative?: boolean;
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
  /** Firma kesinti türlerinin toplamı; eski kayıtlarda 0. */
  extraDeductionsCents?: number;
  /** Oranlar binde bir yüzde cinsindendir: 948 = %0,948 (binde 9,48), 5000 = %5. */
  stampRateMpct?: number;
  withholdingRateMpct?: number;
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
  extraDeductionsCents: number;
  stampRateMpct: number;
  stampTaxCents: number;
  withholdingRateMpct: number;
  withholdingCents: number;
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
      section?: string;
      line_kind?: LineKind;
    }
  >;
  takeoffs?: TakeoffRow[];
  deductions?: DeductionRow[];
  priceDiff?: PriceDiffDetail | null;
  changes?: ContractChange[];
  totals: HakedisCalculation;
  branding: OrganizationBrandingInfo;
  overruns: OverrunItem[];
  overrunApprovedByName: string | null;
  publicNotice: ReturnType<typeof publicWorkNotice>;
  tevkifatLimit: { value: number; effective_from: string; source: string } | null;
  balances: { advanceTotalCents: number | null; advanceUsedCents: number; retentionHeldCents: number; retentionReleasedCents: number };
  editorIds: string[];
};

export function assertInt(value: unknown, fieldLabel: string, opts?: { min?: number; max?: number }): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new HakedisValidationError(`${fieldLabel} tam sayı olmalıdır.`);
  }
  if (!Number.isSafeInteger(num) || Math.abs(num) > (opts?.max ?? MAX_AMOUNT_CENTS)) {
    throw new HakedisValidationError(opts?.max !== undefined ? `${fieldLabel} en fazla ${opts.max} olabilir.` : `${fieldLabel} izin verilen üst sınırı aşıyor.`);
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

export function assertRateMpct(value: unknown, label: string): number {
  return assertInt(value, label, { min: 0, max: 100_000 });
}

export function formatRateMpct(mpct: number): string {
  return `%${(mpct / 1000).toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: 3 })}`;
}

export function assertUnit(value: unknown): HakedisUnit {
  const str = String(value ?? "").trim();
  if (!(ALLOWED_UNITS as readonly string[]).includes(str)) {
    throw new HakedisValidationError(`Geçersiz birim. Desteklenen birimler: ${ALLOWED_UNITS.join(", ")}.`);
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
  if (rounded > BigInt(MAX_AMOUNT_CENTS)) throw new HakedisValidationError("Miktar ile birim fiyatın çarpımı izin verilen üst sınırı aşıyor.");
  const signed = product < 0n ? -rounded : rounded;
  return Number(signed);
}

/** Götürü satır: birim fiyat bedelin tamamıdır, miktar binde bir yüzde. 100 = bedelin tamamı. */
export function progressAmountCents(pctMilli: number, totalCents: number): number {
  const product = BigInt(pctMilli) * BigInt(totalCents);
  const abs = product < 0n ? -product : product;
  const rounded = (abs + 50_000n) / 100_000n;
  if (rounded > BigInt(MAX_AMOUNT_CENTS)) throw new HakedisValidationError("İlerleme tutarı izin verilen üst sınırı aşıyor.");
  return Number(product < 0n ? -rounded : rounded);
}

/** Pozun sözleşme tutarı. */
export function boqAmountCents(item: Pick<HakedisBoqItem, "contract_qty_milli" | "unit_price_cents" | "line_kind">): number {
  return item.line_kind === "goturu" ? progressAmountCents(item.contract_qty_milli, item.unit_price_cents) : computeLineAmountCents(item.contract_qty_milli, item.unit_price_cents);
}

/** Metraj satırı miktarı: girilen boyutların çarpımı (boş boyut çarpana girmez), minha ise eksi. Binde bir hassasiyet, yarım yukarı. */
export function takeoffQtyMilli(row: Pick<TakeoffRow, "count_milli" | "width_milli" | "length_milli" | "height_milli" | "is_minus">): number {
  const parts = [row.count_milli, row.width_milli, row.length_milli, row.height_milli].filter((value): value is number => value !== null && value !== undefined);
  if (!parts.length) return 0;
  const divisor = 1000n ** BigInt(parts.length - 1);
  const qty = Number((parts.reduce((product, value) => product * BigInt(value), 1n) + divisor / 2n) / divisor);
  if (qty > MAX_QTY_MILLI) throw new HakedisValidationError("Metraj satırının miktarı izin verilen üst sınırı aşıyor.");
  return row.is_minus ? -qty : qty;
}

/** Kullanıcının girdiği ağırlık ve endekslerle fiyat farkı: tutar × çarpan × (Σ ağırlık × güncel/temel − 1). */
export function priceDifference(detail: PriceDiffDetail, periodGrossCents = 0): { factor: number; cents: number; weightMilli: number } {
  const weightMilli = detail.rows.reduce((sum, row) => sum + row.weightMilli, 0);
  if (!detail.rows.length) return { factor: 0, cents: 0, weightMilli };
  const factor = detail.rows.reduce((sum, row) => sum + (row.weightMilli / 100_000) * (row.currentMilli / row.baseMilli), 0);
  const cents = Math.round((detail.basisCents ?? periodGrossCents) * (detail.factorMilli / 1000) * (factor - 1));
  return { factor, cents: Object.is(cents, -0) ? 0 : cents, weightMilli };
}

/** Oranlı kesinti dönem tutarı (KDV hariç) üzerinden, diğeri girilen tutarla hesaplanır. */
export function deductionAmountCents(row: Pick<DeductionRow, "rate_mpct" | "amount_cents">, baseCents: number): number {
  return row.rate_mpct === null || row.rate_mpct === undefined ? row.amount_cents : Math.round((Math.max(0, baseCents) * row.rate_mpct) / 100_000);
}

export function calculateHakedis(input: HakedisCalculationInput): HakedisCalculation {
  const contractAmountCents = assertInt(input.contractAmountCents, "Sözleşme bedeli", { min: 0 });
  const priceDiffCents = assertInt(input.priceDiffCents, "Fiyat farkı");
  const advanceDeductionCents = assertInt(input.advanceDeductionCents, "Avans mahsubu", { min: 0 });
  const retentionBps = assertRetentionBps(input.retentionBps);
  const penaltyDeductionCents = assertInt(input.penaltyDeductionCents, "Ceza / SGK kesintisi", { min: 0 });
  const extraDeductionsCents = assertInt(input.extraDeductionsCents ?? 0, "Diğer kesintiler", { min: 0 });
  const vatRate = assertVatRate(input.vatRate);
  const tevkifatNum = assertTevkifatNum(input.tevkifatNum);

  const lines: HakedisCalcLineResult[] = input.lines.map((line) => {
    const prevQtyMilli = assertInt(line.prevQtyMilli, "Önceki miktar", { min: 0, max: MAX_QTY_MILLI });
    const currentQtyMilli = assertInt(line.currentQtyMilli, "Bu dönem miktarı", { min: line.allowNegative ? -prevQtyMilli : 0, max: MAX_QTY_MILLI });
    const unitPriceCents = assertInt(line.unitPriceCents, "Birim fiyat", { min: 0 });
    const cumulativeQtyMilli = prevQtyMilli + currentQtyMilli;
    const prevAmountCents =
      line.prevAmountCentsOverride !== undefined
        ? assertInt(line.prevAmountCentsOverride, "Önceki tutar", { min: 0 })
        : line.lineKind === "goturu" ? progressAmountCents(prevQtyMilli, unitPriceCents) : computeLineAmountCents(prevQtyMilli, unitPriceCents);
    // Götürü satırda tutar kümülatif yüzdeden bulunur; %100'de bedelin tamamı kuruşu kuruşuna ödenir.
    const currentAmountCents = line.lineKind === "goturu"
      ? (currentQtyMilli === 0 ? 0 : progressAmountCents(cumulativeQtyMilli, unitPriceCents) - prevAmountCents)
      : computeLineAmountCents(currentQtyMilli, unitPriceCents);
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
  // Damga vergisi ve stopaj, KDV hariç dönem tutarı üzerinden; oranı firma ayarından gelir, 0 ise satır etkisizdir.
  const stampRateMpct = assertRateMpct(input.stampRateMpct ?? 0, "Damga vergisi oranı");
  const withholdingRateMpct = assertRateMpct(input.withholdingRateMpct ?? 0, "Stopaj oranı");
  const taxable = Math.max(0, subtotalWithPriceDiffCents);
  const stampTaxCents = Math.round((taxable * stampRateMpct) / 100_000);
  const withholdingCents = Math.round((taxable * withholdingRateMpct) / 100_000);
  const totalDeductionsCents = advanceDeductionCents + retentionCents + penaltyDeductionCents + extraDeductionsCents + stampTaxCents + withholdingCents;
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
    extraDeductionsCents,
    stampRateMpct,
    stampTaxCents,
    withholdingRateMpct,
    withholdingCents,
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

/**
 * Belgedeki imza sahipleri. Kontrol eden, hazırlayandan farklı bir kişi değilse alan ıslak imza için boş kalır;
 * onaylayan yalnız hak ediş gerçekten onaylandıysa kayıttan yazılır (reddeden kişi onaylayan görünmez).
 */
export function documentSigners(
  report: Pick<HakedisReport, "status" | "prepared_by" | "submitted_by"> & { prepared_by_name?: string | null; submitted_by_name?: string | null; decided_by_name?: string | null },
  branding: { signatory_name?: string | null },
) {
  return {
    prepared: report.prepared_by_name || "",
    checked: report.submitted_by && report.submitted_by !== report.prepared_by ? report.submitted_by_name || "" : "",
    approved: (report.status === "onaylandi" ? report.decided_by_name : null) || branding.signatory_name || "",
  };
}
