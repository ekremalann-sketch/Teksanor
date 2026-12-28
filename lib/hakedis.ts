import { createId, ensureSchema, getDb } from "./db";
import { taxSettingOn } from "./tax-settings";
import { getOrganizationBranding } from "./org-branding";
import {
  calculateHakedis,
  deductionAmountCents,
  priceDifference,
  HakedisValidationError,
  findOverruns,
  publicWorkNotice,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisDetailBundle,
  type HakedisMeasurement,
  type HakedisReport,
  type HakedisUnit,
  type LineKind,
  type ContractChange,
  type DeductionRow,
  type PriceDiffDetail,
  type TakeoffRow,
  type TevkifatNum,
  type VatRate,
} from "./hakedis-calc";

export * from "./hakedis-calc";

/**
 * Aynı sözleşmenin, verilen hak ediş dışındaki bütün ONAYLANMIŞ dönemlerinden kalem bazlı devri hesaplar.
 * Dönem numarasına bakılmaz: numarası büyük bir dönem önce onaylanmışsa onun miktarı da sayılır.
 */
export async function getPriorApprovedQuantities(
  organizationId: string,
  contractId: string,
  exceptReportId: string,
): Promise<{ byBoqItem: Map<string, { qtyMilli: number; amountCents: number }>; prevCumulativeCents: number; approvedCount: number; approvedAdvanceCents: number }> {
  await ensureSchema();
  const rows = await getDb()
    .prepare(
      `SELECT m.boq_item_id,
              COALESCE(SUM(m.current_qty_milli), 0) AS total_qty_milli,
              COALESCE(SUM(m.current_amount_cents), 0) AS total_amount_cents
       FROM hakedis_measurements m
       JOIN hakedis_reports r ON r.id = m.report_id
       WHERE m.organization_id = ?
         AND r.organization_id = ?
         AND r.contract_id = ?
         AND r.status = 'onaylandi'
         AND r.id <> ?
       GROUP BY m.boq_item_id`,
    )
    .bind(organizationId, organizationId, contractId, exceptReportId)
    .all<{ boq_item_id: string; total_qty_milli: number; total_amount_cents: number }>();

  const byBoqItem = new Map<string, { qtyMilli: number; amountCents: number }>();
  let prevCumulativeCents = 0;
  for (const row of rows.results) {
    const qtyMilli = Number(row.total_qty_milli ?? 0);
    const amountCents = Number(row.total_amount_cents ?? 0);
    byBoqItem.set(row.boq_item_id, { qtyMilli, amountCents });
    prevCumulativeCents += amountCents;
  }
  const approved = await getDb()
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(advance_deduction_cents), 0) AS advance FROM hakedis_reports WHERE organization_id = ? AND contract_id = ? AND status = 'onaylandi' AND id <> ?")
    .bind(organizationId, contractId, exceptReportId).first<{ n: number; advance: number }>();
  return { byBoqItem, prevCumulativeCents, approvedCount: Number(approved?.n ?? 0), approvedAdvanceCents: Number(approved?.advance ?? 0) };
}

/** Sözleşme; bedeli onaylı iş artışı ve eksilişlerini içerir. İmzalanan ilk bedel base_amount_cents alanındadır. */
export async function loadContract(organizationId: string, contractId: string): Promise<HakedisContract | null> {
  const row = await getDb().prepare(`SELECT c.*, (SELECT COALESCE(SUM(k.amount_cents), 0) FROM hakedis_changes k WHERE k.contract_id = c.id AND k.organization_id = c.organization_id AND k.status = 'onaylandi') AS changes_cents
    FROM hakedis_contracts c WHERE c.id = ? AND c.organization_id = ?`).bind(contractId, organizationId).first<HakedisContract>();
  return row ? withEffectiveAmount(row) : null;
}
export function withEffectiveAmount(contract: HakedisContract): HakedisContract {
  const base = Number(contract.contract_amount_cents);
  return { ...contract, base_amount_cents: base, contract_amount_cents: Math.max(0, base + Number(contract.changes_cents ?? 0)) };
}
/** Onaylı hak ediş, onaylandığı andaki sözleşme bedeliyle gösterilir; sonraki iş artışı kilitli belgeyi değiştirmez. */
export function reportContractAmount(contract: HakedisContract, report: Pick<HakedisReport, "status" | "contract_amount_snapshot">): number {
  if (report.status !== "onaylandi") return Number(contract.contract_amount_cents);
  return Number(report.contract_amount_snapshot ?? contract.base_amount_cents ?? contract.contract_amount_cents);
}

export function parsePriceDiff(json: string | null | undefined): PriceDiffDetail | null {
  if (!json) return null;
  try { return JSON.parse(json) as PriceDiffDetail; } catch { return null; }
}

const LIVE = ["taslak", "reddedildi"];
export type FreshLine = ReturnType<typeof calculateHakedis>["lines"][number] & { note: string | null };
type RecalcInput = { quantities?: Map<string, { currentQtyMilli: number; note: string | null | undefined }>; takeoffs?: TakeoffRow[]; deductions?: DeductionRow[] };

/**
 * Metrajı, fiyat farkını ve oranlı kesintileri güncel onaylı dönemlerle yeniden hesaplar.
 * `stale`, kayıtlı satırların artık doğru olmadığını söyler. Metraj cetveli olan pozun miktarı cetvelden gelir.
 */
export async function recalculateReport(orgId: string, report: HakedisReport, contract: HakedisContract, input: RecalcInput = {}) {
  const db = getDb();
  const items = (await db.prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC").bind(orgId, contract.id).all<HakedisBoqItem>()).results;
  const stored = new Map((await db.prepare("SELECT * FROM hakedis_measurements WHERE organization_id = ? AND report_id = ?").bind(orgId, report.id).all<HakedisMeasurement>()).results.map((row) => [row.boq_item_id, row]));
  const takeoffs = input.takeoffs ?? await loadTakeoffs(orgId, report.id);
  const known = new Set(items.map((item) => item.id));
  if (takeoffs.some((row) => !known.has(row.boq_item_id))) throw new HakedisValidationError("Metraj cetvelinde bu sözleşmeye ait olmayan poz var.", 409);
  const measured = new Map<string, number>();
  for (const row of takeoffs) measured.set(row.boq_item_id, (measured.get(row.boq_item_id) ?? 0) + row.qty_milli);
  const prior = await getPriorApprovedQuantities(orgId, contract.id, report.id);
  const base = {
    contractAmountCents: Number(contract.contract_amount_cents), prevCumulativeCents: prior.prevCumulativeCents,
    lines: items.map((item) => ({
      boqItemId: item.id, lineKind: item.line_kind, allowNegative: report.report_kind === "kesin" || item.line_kind === "ihzarat",
      prevQtyMilli: prior.byBoqItem.get(item.id)?.qtyMilli ?? 0,
      prevAmountCentsOverride: prior.byBoqItem.get(item.id)?.amountCents ?? 0,
      currentQtyMilli: measured.get(item.id) ?? input.quantities?.get(item.id)?.currentQtyMilli ?? Number(stored.get(item.id)?.current_qty_milli ?? 0),
      unitPriceCents: Number(item.unit_price_cents),
    })),
    advanceDeductionCents: Number(report.advance_deduction_cents), retentionBps: Number(report.retention_bps), penaltyDeductionCents: Number(report.penalty_deduction_cents),
    stampRateMpct: Number(report.stamp_rate_mpct), withholdingRateMpct: Number(report.withholding_rate_mpct), vatRate: report.vat_rate, tevkifatNum: report.tevkifat_num,
  };
  const detail = parsePriceDiff(report.price_diff_json);
  const gross = calculateHakedis({ ...base, priceDiffCents: 0 }).currentGrossCents;
  const priceDiffCents = detail ? priceDifference(detail, gross).cents : Number(report.price_diff_cents);
  const deductions = (input.deductions ?? await loadDeductions(orgId, report.id)).map((row) => ({ ...row, amount_cents: deductionAmountCents(row, gross + priceDiffCents) }));
  const extraDeductionsCents = deductions.reduce((sum, row) => sum + row.amount_cents, 0);
  const totals = calculateHakedis({ ...base, priceDiffCents, extraDeductionsCents });
  const boq = new Map(items.map((item) => [item.id, item]));
  const lines: FreshLine[] = totals.lines.map((line) => {
    const note = input.quantities?.get(line.boqItemId)?.note;
    return { ...line, note: note === undefined ? stored.get(line.boqItemId)?.note ?? null : note };
  });
  return {
    totals, lines, prior, items, stored, takeoffs, deductions, priceDiffCents, extraDeductionsCents,
    stale: priceDiffCents !== Number(report.price_diff_cents) || extraDeductionsCents !== Number(report.extra_deductions_cents ?? 0) || lines.some((line) => {
      const row = stored.get(line.boqItemId);
      return row ? Number(row.prev_qty_milli) !== line.prevQtyMilli || Number(row.current_amount_cents) !== line.currentAmountCents || Number(row.prev_amount_cents) !== line.prevAmountCents : line.prevQtyMilli > 0;
    }),
    overruns: findOverruns({
      items: totals.lines.map((line) => ({
        boqItemId: line.boqItemId, pozNo: boq.get(line.boqItemId)!.poz_no, description: boq.get(line.boqItemId)!.description,
        contractQtyMilli: Number(boq.get(line.boqItemId)!.contract_qty_milli), cumulativeQtyMilli: line.cumulativeQtyMilli, currentQtyMilli: line.currentQtyMilli,
      })),
      contractAmountCents: Number(contract.contract_amount_cents), cumulativeGrossCents: totals.cumulativeGrossCents, priceDiffCents: totals.priceDiffCents,
    }),
  };
}

const loadTakeoffs = async (orgId: string, reportId: string) => (await getDb().prepare("SELECT * FROM hakedis_takeoffs WHERE organization_id = ? AND report_id = ? ORDER BY sort_order, id").bind(orgId, reportId).all<TakeoffRow>()).results;
const loadDeductions = async (orgId: string, reportId: string) => (await getDb().prepare("SELECT * FROM hakedis_deductions WHERE organization_id = ? AND report_id = ? ORDER BY sort_order, id").bind(orgId, reportId).all<DeductionRow>()).results;

type Guard = { sql: string; values: unknown[] };
// Yüzlerce poz tek sorguyla yazılır; istek başına sorgu sınırı büyük sözleşmede aşılmaz.
export function measurementStatements(orgId: string, reportId: string, lines: FreshLine[], when: Guard = { sql: "1 = 1", values: [] }) {
  if (!lines.length) return [];
  const col = (n: number) => `json_extract(j.value, '$[${n}]')`;
  return [getDb().prepare(`INSERT INTO hakedis_measurements
       (id, organization_id, report_id, boq_item_id, prev_qty_milli, current_qty_milli, cumulative_qty_milli,
        unit_price_cents, prev_amount_cents, current_amount_cents, cumulative_amount_cents, note)
       SELECT ${col(0)}, ?, ?, ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(col).join(", ")} FROM json_each(?) j WHERE ${when.sql}
       ON CONFLICT(report_id, boq_item_id) DO UPDATE SET
         prev_qty_milli = excluded.prev_qty_milli, current_qty_milli = excluded.current_qty_milli, cumulative_qty_milli = excluded.cumulative_qty_milli,
         unit_price_cents = excluded.unit_price_cents, prev_amount_cents = excluded.prev_amount_cents, current_amount_cents = excluded.current_amount_cents,
         cumulative_amount_cents = excluded.cumulative_amount_cents, note = excluded.note`)
    .bind(orgId, reportId, JSON.stringify(lines.map((line) => [createId("hkm"), line.boqItemId, line.prevQtyMilli, line.currentQtyMilli, line.cumulativeQtyMilli,
      line.unitPriceCents, line.prevAmountCents, line.currentAmountCents, line.cumulativeAmountCents, line.note])), ...when.values)];
}

export function takeoffStatements(orgId: string, reportId: string, rows: TakeoffRow[], when: Guard) {
  const db = getDb(), keys = ["boq_item_id", "place", "doc_no", "measured_on", "count_milli", "width_milli", "length_milli", "height_milli", "is_minus", "qty_milli"] as const;
  return [
    db.prepare(`DELETE FROM hakedis_takeoffs WHERE report_id = ? AND organization_id = ? AND ${when.sql}`).bind(reportId, orgId, ...when.values),
    ...(rows.length ? [db.prepare(`INSERT INTO hakedis_takeoffs (id, organization_id, report_id, sort_order, ${keys.join(", ")})
      SELECT json_extract(j.value, '$.id'), ?, ?, j.key, ${keys.map((key) => `json_extract(j.value, '$.${key}')`).join(", ")} FROM json_each(?) j WHERE ${when.sql}`)
      .bind(orgId, reportId, JSON.stringify(rows.map((row) => ({ ...row, id: createId("hkt") }))), ...when.values)] : []),
  ];
}

export function deductionStatements(orgId: string, reportId: string, rows: DeductionRow[], when: Guard) {
  const db = getDb(), keys = ["name", "category", "rate_mpct", "amount_cents", "note"] as const;
  return [
    db.prepare(`DELETE FROM hakedis_deductions WHERE report_id = ? AND organization_id = ? AND ${when.sql}`).bind(reportId, orgId, ...when.values),
    ...(rows.length ? [db.prepare(`INSERT INTO hakedis_deductions (id, organization_id, report_id, sort_order, ${keys.join(", ")})
      SELECT json_extract(j.value, '$.id'), ?, ?, j.key, ${keys.map((key) => `json_extract(j.value, '$.${key}')`).join(", ")} FROM json_each(?) j WHERE ${when.sql}`)
      .bind(orgId, reportId, JSON.stringify(rows.map((row) => ({ ...row, id: createId("hkd") }))), ...when.values)] : []),
  ];
}

export async function listChanges(orgId: string, contractId: string) {
  return (await getDb().prepare(`SELECT k.*, uc.full_name AS created_by_name, ud.full_name AS decided_by_name FROM hakedis_changes k
    LEFT JOIN users uc ON uc.id = k.created_by LEFT JOIN users ud ON ud.id = k.decided_by
    WHERE k.organization_id = ? AND k.contract_id = ? ORDER BY k.change_date, k.created_at`).bind(orgId, contractId).all<ContractChange>()).results;
}

export async function loadHakedisReportBundle(
  organizationId: string,
  reportId: string,
  orgFallbackName?: string,
): Promise<HakedisDetailBundle | null> {
  await ensureSchema();
  const db = getDb();

  const report = await db
    .prepare(
      `SELECT r.*,
              up.full_name AS prepared_by_name,
              us.full_name AS submitted_by_name,
              ud.full_name AS decided_by_name,
              uo.full_name AS overrun_approved_by_name
       FROM hakedis_reports r
       LEFT JOIN users up ON up.id = r.prepared_by
       LEFT JOIN users us ON us.id = r.submitted_by
       LEFT JOIN users ud ON ud.id = r.decided_by
       LEFT JOIN users uo ON uo.id = r.overrun_approved_by
       WHERE r.id = ? AND r.organization_id = ?`,
    )
    .bind(reportId, organizationId)
    .first<
      HakedisReport & {
        prepared_by_name?: string | null;
        submitted_by_name?: string | null;
        decided_by_name?: string | null;
        overrun_approved_by_name?: string | null;
      }
    >();

  if (!report) return null;

  const loaded = await loadContract(organizationId, report.contract_id);
  if (!loaded) return null;
  const contract = { ...loaded, contract_amount_cents: reportContractAmount(loaded, report) };

  const [boqRes, measRes, branding] = await Promise.all([
    db
      .prepare(
        "SELECT * FROM hakedis_boq_items WHERE contract_id = ? AND organization_id = ? ORDER BY sort_order ASC, poz_no ASC",
      )
      .bind(contract.id, organizationId)
      .all<HakedisBoqItem>(),
    db
      .prepare(
        `SELECT m.*, b.poz_no, b.description, b.unit, b.contract_qty_milli, b.sort_order, b.section, b.line_kind
         FROM hakedis_measurements m
         JOIN hakedis_boq_items b ON b.id = m.boq_item_id
         WHERE m.report_id = ? AND m.organization_id = ? AND b.organization_id = ?
         ORDER BY b.sort_order ASC, b.poz_no ASC`,
      )
      .bind(report.id, organizationId, organizationId)
      .all<
        HakedisMeasurement & {
          poz_no: string;
          description: string;
          unit: HakedisUnit;
          contract_qty_milli: number;
          sort_order: number;
          section?: string;
          line_kind?: LineKind;
        }
      >(),
    getOrganizationBranding(organizationId, orgFallbackName),
  ]);

  // Taslak her açılışta güncel poz, fiyat ve önceki onaylı miktarla gösterilir; sonradan eklenen poz da listede görünür.
  const fresh = LIVE.includes(report.status) ? await recalculateReport(organizationId, report, contract) : null;
  if (fresh) {
    report.price_diff_cents = fresh.priceDiffCents;
    report.extra_deductions_cents = fresh.extraDeductionsCents;
    measRes.results = fresh.items.map((item, index) => {
      const line = fresh.lines[index];
      return {
        id: fresh.stored.get(item.id)?.id ?? `yeni-${item.id}`, organization_id: organizationId, report_id: report.id, boq_item_id: item.id,
        prev_qty_milli: line.prevQtyMilli, current_qty_milli: line.currentQtyMilli, cumulative_qty_milli: line.cumulativeQtyMilli, unit_price_cents: line.unitPriceCents,
        prev_amount_cents: line.prevAmountCents, current_amount_cents: line.currentAmountCents, cumulative_amount_cents: line.cumulativeAmountCents, note: line.note,
        poz_no: item.poz_no, description: item.description, unit: item.unit, contract_qty_milli: item.contract_qty_milli, sort_order: item.sort_order, section: item.section, line_kind: item.line_kind,
      };
    });
  }
  const totals = calculateHakedis({
    contractAmountCents: Number(contract.contract_amount_cents),
    lines: measRes.results.map((m) => ({
      boqItemId: m.boq_item_id,
      prevQtyMilli: Number(m.prev_qty_milli),
      currentQtyMilli: Number(m.current_qty_milli),
      unitPriceCents: Number(m.unit_price_cents),
      lineKind: m.line_kind,
      allowNegative: true,
      prevAmountCentsOverride: Number(m.prev_amount_cents),
    })),
    priceDiffCents: Number(report.price_diff_cents),
    advanceDeductionCents: Number(report.advance_deduction_cents),
    retentionBps: Number(report.retention_bps),
    penaltyDeductionCents: Number(report.penalty_deduction_cents),
    extraDeductionsCents: Number(report.extra_deductions_cents ?? 0),
    stampRateMpct: Number(report.stamp_rate_mpct),
    withholdingRateMpct: Number(report.withholding_rate_mpct),
    vatRate: Number(report.vat_rate) as VatRate,
    tevkifatNum: Number(report.tevkifat_num) as TevkifatNum,
  });
  const [approved, released, editors] = await Promise.all([
    approvedDeductions(organizationId, contract.id),
    db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total FROM ${contract.party_role === "odeyen" ? "hakedis_payables" : "receivables"} WHERE organization_id = ? AND contract_id = ? AND source_type = 'hakedis_teminat'`)
      .bind(organizationId, contract.id).first<{ total: number }>(),
    db.prepare("SELECT user_id FROM hakedis_report_editors WHERE report_id = ? AND organization_id = ?").bind(report.id, organizationId).all<{ user_id: string }>(),
  ]);

  return {
    report,
    contract,
    boqItems: boqRes.results,
    measurements: measRes.results,
    takeoffs: fresh?.takeoffs ?? await loadTakeoffs(organizationId, report.id),
    deductions: fresh?.deductions ?? await loadDeductions(organizationId, report.id),
    priceDiff: parsePriceDiff(report.price_diff_json),
    changes: await listChanges(organizationId, contract.id),
    totals,
    branding,
    overruns: findOverruns({
      items: measRes.results.map((m) => ({
        boqItemId: m.boq_item_id, pozNo: m.poz_no, description: m.description,
        contractQtyMilli: Number(m.contract_qty_milli), cumulativeQtyMilli: Number(m.cumulative_qty_milli), currentQtyMilli: Number(m.current_qty_milli),
      })),
      contractAmountCents: Number(contract.contract_amount_cents), cumulativeGrossCents: totals.cumulativeGrossCents, priceDiffCents: totals.priceDiffCents,
    }),
    tevkifatLimit: await taxSettingOn(organizationId, "tevkifat_alt_sinir", report.period_end),
    overrunApprovedByName: report.overrun_approved_by_name ?? null,
    publicNotice: publicWorkNotice({
      employerType: contract.employer_type, contractKind: contract.contract_kind,
      contractAmountCents: Number(contract.base_amount_cents ?? contract.contract_amount_cents), cumulativeGrossCents: totals.cumulativeGrossCents,
    }),
    balances: {
      advanceTotalCents: contract.advance_total_cents === null ? null : Number(contract.advance_total_cents),
      advanceUsedCents: approved.advanceCents, retentionHeldCents: approved.retentionCents, retentionReleasedCents: Number(released?.total ?? 0),
    },
    editorIds: editors.results.map((row) => row.user_id),
  };
}

/** Onaylı dönemlerden kesilen avans ve teminat toplamı (kuruş). Teminat, dönem tutarından aynı yuvarlamayla hesaplanır. */
export async function approvedDeductions(organizationId: string, contractId: string) {
  const rows = await getDb().prepare(`SELECT r.advance_deduction_cents, r.retention_bps, r.price_diff_cents,
      COALESCE((SELECT SUM(m.current_amount_cents) FROM hakedis_measurements m WHERE m.report_id = r.id), 0) AS gross_cents
    FROM hakedis_reports r WHERE r.organization_id = ? AND r.contract_id = ? AND r.status = 'onaylandi'`)
    .bind(organizationId, contractId).all<{ advance_deduction_cents: number; retention_bps: number; price_diff_cents: number; gross_cents: number }>();
  return rows.results.reduce((sum, row) => ({
    advanceCents: sum.advanceCents + Number(row.advance_deduction_cents),
    retentionCents: sum.retentionCents + Math.round(((Number(row.gross_cents) + Number(row.price_diff_cents)) * Number(row.retention_bps)) / 10000),
  }), { advanceCents: 0, retentionCents: 0 });
}
