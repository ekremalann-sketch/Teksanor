import { ensureSchema, getDb } from "./db";
import { taxSettingOn } from "./tax-settings";
import { getOrganizationBranding } from "./org-branding";
import {
  calculateHakedis,
  findOverruns,
  publicWorkNotice,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisDetailBundle,
  type HakedisMeasurement,
  type HakedisReport,
  type HakedisUnit,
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

  const contract = await db
    .prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
    .bind(report.contract_id, organizationId)
    .first<HakedisContract>();
  if (!contract) return null;

  const [boqRes, measRes, branding] = await Promise.all([
    db
      .prepare(
        "SELECT * FROM hakedis_boq_items WHERE contract_id = ? AND organization_id = ? ORDER BY sort_order ASC, poz_no ASC",
      )
      .bind(contract.id, organizationId)
      .all<HakedisBoqItem>(),
    db
      .prepare(
        `SELECT m.*, b.poz_no, b.description, b.unit, b.contract_qty_milli, b.sort_order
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
        }
      >(),
    getOrganizationBranding(organizationId, orgFallbackName),
  ]);

  const totals = calculateHakedis({
    contractAmountCents: Number(contract.contract_amount_cents),
    lines: measRes.results.map((m) => ({
      boqItemId: m.boq_item_id,
      prevQtyMilli: Number(m.prev_qty_milli),
      currentQtyMilli: Number(m.current_qty_milli),
      unitPriceCents: Number(m.unit_price_cents),
      prevAmountCentsOverride: Number(m.prev_amount_cents),
    })),
    priceDiffCents: Number(report.price_diff_cents),
    advanceDeductionCents: Number(report.advance_deduction_cents),
    retentionBps: Number(report.retention_bps),
    penaltyDeductionCents: Number(report.penalty_deduction_cents),
    stampRateMpct: Number(report.stamp_rate_mpct),
    withholdingRateMpct: Number(report.withholding_rate_mpct),
    vatRate: Number(report.vat_rate) as VatRate,
    tevkifatNum: Number(report.tevkifat_num) as TevkifatNum,
  });
  const [approved, released, editors] = await Promise.all([
    approvedDeductions(organizationId, contract.id),
    db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM receivables WHERE organization_id = ? AND contract_id = ? AND source_type = 'hakedis_teminat'")
      .bind(organizationId, contract.id).first<{ total: number }>(),
    db.prepare("SELECT user_id FROM hakedis_report_editors WHERE report_id = ? AND organization_id = ?").bind(report.id, organizationId).all<{ user_id: string }>(),
  ]);

  return {
    report,
    contract,
    boqItems: boqRes.results,
    measurements: measRes.results,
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
      contractAmountCents: Number(contract.contract_amount_cents), cumulativeGrossCents: totals.cumulativeGrossCents,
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
