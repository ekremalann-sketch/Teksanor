import { ensureSchema, getDb } from "./db";
import { getOrganizationBranding } from "./org-branding";
import {
  calculateHakedis,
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
 * Aynı sözleşmeye ait önceki ONAYLANMIŞ hak edişlerden kalem bazlı kümülatif metraj devrini hesaplar.
 */
export async function getPriorApprovedQuantities(
  organizationId: string,
  contractId: string,
  beforeHakedisNo: number,
): Promise<{ byBoqItem: Map<string, { qtyMilli: number; amountCents: number }>; prevCumulativeCents: number }> {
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
         AND r.hakedis_no < ?
       GROUP BY m.boq_item_id`,
    )
    .bind(organizationId, organizationId, contractId, beforeHakedisNo)
    .all<{ boq_item_id: string; total_qty_milli: number; total_amount_cents: number }>();

  const byBoqItem = new Map<string, { qtyMilli: number; amountCents: number }>();
  let prevCumulativeCents = 0;
  for (const row of rows.results) {
    const qtyMilli = Number(row.total_qty_milli ?? 0);
    const amountCents = Number(row.total_amount_cents ?? 0);
    byBoqItem.set(row.boq_item_id, { qtyMilli, amountCents });
    prevCumulativeCents += amountCents;
  }
  return { byBoqItem, prevCumulativeCents };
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
              ud.full_name AS decided_by_name
       FROM hakedis_reports r
       LEFT JOIN users up ON up.id = r.prepared_by
       LEFT JOIN users us ON us.id = r.submitted_by
       LEFT JOIN users ud ON ud.id = r.decided_by
       WHERE r.id = ? AND r.organization_id = ?`,
    )
    .bind(reportId, organizationId)
    .first<
      HakedisReport & {
        prepared_by_name?: string | null;
        submitted_by_name?: string | null;
        decided_by_name?: string | null;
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
    vatRate: Number(report.vat_rate) as VatRate,
    tevkifatNum: Number(report.tevkifat_num) as TevkifatNum,
  });

  return {
    report,
    contract,
    boqItems: boqRes.results,
    measurements: measRes.results,
    totals,
    branding,
  };
}
