import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, ensureSchema, getDb } from "@/lib/db";
import {
  HakedisValidationError,
  assertCurrency,
  assertInt,
  assertRetentionBps,
  assertTevkifatNum,
  assertUnit,
  assertVatRate,
  calculateHakedis,
  computeLineAmountCents,
  getPriorApprovedQuantities,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisReport,
  type TevkifatNum,
  type VatRate,
} from "@/lib/hakedis";
import { getOrganizationBranding } from "@/lib/org-branding";
import { rejectCrossSiteMutation } from "@/lib/security";
import { requireOrganization } from "@/lib/tenancy";

const noStore = { "Cache-Control": "no-store" };

function cleanStr(value: unknown, limit: number): string {
  return String(value ?? "").trim().slice(0, limit);
}

function cleanOptional(value: unknown, limit: number): string | null {
  const s = cleanStr(value, limit);
  return s || null;
}

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers: noStore });

  let context;
  try {
    context = await requireOrganization(request, user);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Çalışma alanına erişim reddedildi." },
      { status: error instanceof Error && error.message.includes("İki aşamalı") ? 428 : 403, headers: noStore },
    );
  }

  await ensureSchema();
  const db = getDb();
  const orgId = context.organization.id;
  const contractIdFilter = new URL(request.url).searchParams.get("contractId")?.trim() || null;

  const [contractsRes, boqRes, reportsRes, branding] = await Promise.all([
    db
      .prepare("SELECT * FROM hakedis_contracts WHERE organization_id = ? ORDER BY created_at DESC")
      .bind(orgId)
      .all<HakedisContract>(),
    contractIdFilter
      ? db
          .prepare(
            "SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC",
          )
          .bind(orgId, contractIdFilter)
          .all<HakedisBoqItem>()
      : db
          .prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? ORDER BY contract_id, sort_order ASC, poz_no ASC")
          .bind(orgId)
          .all<HakedisBoqItem>(),
    contractIdFilter
      ? db
          .prepare(
            `SELECT r.*, up.full_name AS prepared_by_name, us.full_name AS submitted_by_name, ud.full_name AS decided_by_name
             FROM hakedis_reports r
             LEFT JOIN users up ON up.id = r.prepared_by
             LEFT JOIN users us ON us.id = r.submitted_by
             LEFT JOIN users ud ON ud.id = r.decided_by
             WHERE r.organization_id = ? AND r.contract_id = ?
             ORDER BY r.hakedis_no DESC`,
          )
          .bind(orgId, contractIdFilter)
          .all<HakedisReport & { prepared_by_name?: string | null; submitted_by_name?: string | null; decided_by_name?: string | null }>()
      : db
          .prepare(
            `SELECT r.*, up.full_name AS prepared_by_name, us.full_name AS submitted_by_name, ud.full_name AS decided_by_name
             FROM hakedis_reports r
             LEFT JOIN users up ON up.id = r.prepared_by
             LEFT JOIN users us ON us.id = r.submitted_by
             LEFT JOIN users ud ON ud.id = r.decided_by
             WHERE r.organization_id = ?
             ORDER BY r.created_at DESC, r.hakedis_no DESC`,
          )
          .bind(orgId)
          .all<HakedisReport & { prepared_by_name?: string | null; submitted_by_name?: string | null; decided_by_name?: string | null }>(),
    getOrganizationBranding(orgId, context.organization.name),
  ]);

  const contractMap = new Map(contractsRes.results.map((c) => [c.id, c]));
  const reportIds = reportsRes.results.map((r) => r.id);

  // Summarize report totals in one tenant-scoped query
  const sumsRes = reportIds.length
    ? await db
        .prepare(
          `SELECT report_id,
                  COALESCE(SUM(prev_amount_cents), 0) AS prev_cents,
                  COALESCE(SUM(current_amount_cents), 0) AS current_cents
           FROM hakedis_measurements
           WHERE organization_id = ?
           GROUP BY report_id`,
        )
        .bind(orgId)
        .all<{ report_id: string; prev_cents: number; current_cents: number }>()
    : { results: [] };
  const sumsMap = new Map(sumsRes.results.map((s) => [s.report_id, s]));

  const reports = reportsRes.results.map((report) => {
    const contract = contractMap.get(report.contract_id);
    const sums = sumsMap.get(report.id);
    const prevCents = Number(sums?.prev_cents ?? 0);
    const currCents = Number(sums?.current_cents ?? 0);
    const totals = calculateHakedis({
      contractAmountCents: Number(contract?.contract_amount_cents ?? 0),
      prevCumulativeCents: prevCents,
      lines: [
        {
          boqItemId: "_summary",
          prevQtyMilli: 0,
          currentQtyMilli: 1000,
          unitPriceCents: currCents,
          prevAmountCentsOverride: prevCents,
        },
      ],
      priceDiffCents: Number(report.price_diff_cents),
      advanceDeductionCents: Number(report.advance_deduction_cents),
      retentionBps: Number(report.retention_bps),
      penaltyDeductionCents: Number(report.penalty_deduction_cents),
      vatRate: Number(report.vat_rate) as VatRate,
      tevkifatNum: Number(report.tevkifat_num) as TevkifatNum,
    });
    return { ...report, totals };
  });

  return NextResponse.json(
    {
      organization: context.organization,
      user: { id: user.id, fullName: user.full_name },
      branding,
      contracts: contractsRes.results,
      boqItems: boqRes.results,
      reports,
    },
    { headers: noStore },
  );
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request);
  if (rejected) return rejected;

  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers: noStore });

  let context;
  try {
    context = await requireOrganization(request, user);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Çalışma alanına erişim reddedildi." },
      { status: error instanceof Error && error.message.includes("İki aşamalı") ? 428 : 403, headers: noStore },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Geçersiz JSON gövdesi." }, { status: 400, headers: noStore });
  }

  await ensureSchema();
  const db = getDb();
  const orgId = context.organization.id;
  const action = cleanStr(body.action || "create_contract", 40);

  try {
    if (action === "create_contract") {
      const contractNo = cleanStr(body.contractNo ?? body.contract_no, 80);
      const title = cleanStr(body.title, 200);
      const employerName = cleanStr(body.employerName ?? body.employer_name, 180);
      if (!contractNo || !title || !employerName) {
        throw new HakedisValidationError("Sözleşme numarası, işin adı ve işveren unvanı zorunludur.");
      }

      const employerTaxNo = cleanOptional(body.employerTaxNo ?? body.employer_tax_no, 40);
      const contractorName = cleanOptional(body.contractorName ?? body.contractor_name, 180);
      const contractDate = cleanOptional(body.contractDate ?? body.contract_date, 20);
      const projectId = cleanOptional(body.projectId ?? body.project_id, 80);
      const currency = assertCurrency(body.currency ?? "TRY");
      const defaultVatRate = assertVatRate(body.defaultVatRate ?? body.default_vat_rate ?? 20);
      const defaultTevkifatNum = assertTevkifatNum(body.defaultTevkifatNum ?? body.default_tevkifat_num ?? 4);
      const defaultRetentionBps = assertRetentionBps(body.defaultRetentionBps ?? body.default_retention_bps ?? 500);

      if (projectId) {
        const proj = await db
          .prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?")
          .bind(projectId, orgId)
          .first<{ id: string }>();
        if (!proj) throw new HakedisValidationError("Seçilen proje bu firmaya ait değil.", 404);
      }

      const rawItems = Array.isArray(body.boqItems) ? (body.boqItems as Array<Record<string, unknown>>) : [];
      const contractId = createId("hkc");

      const parsedItems = rawItems.map((item, idx) => {
        const pozNo = cleanStr(item.pozNo ?? item.poz_no, 60);
        const description = cleanStr(item.description, 240);
        if (!pozNo || !description) {
          throw new HakedisValidationError(`Keşif satırı #${idx + 1} için poz no ve tanım zorunludur.`);
        }
        const unit = assertUnit(item.unit ?? "adet");
        const contractQtyMilli = assertInt(item.contractQtyMilli ?? item.contract_qty_milli ?? 0, "Sözleşme miktarı", { min: 0 });
        const unitPriceCents = assertInt(item.unitPriceCents ?? item.unit_price_cents ?? 0, "Birim fiyat", { min: 0 });
        return {
          id: createId("hkb"),
          pozNo,
          description,
          unit,
          contractQtyMilli,
          unitPriceCents,
          sortOrder: idx + 1,
        };
      });

      const computedAmount = parsedItems.reduce(
        (sum, item) => sum + computeLineAmountCents(item.contractQtyMilli, item.unitPriceCents),
        0,
      );
      const explicitAmount = body.contractAmountCents ?? body.contract_amount_cents;
      const contractAmountCents =
        explicitAmount !== undefined && explicitAmount !== null && explicitAmount !== ""
          ? assertInt(explicitAmount, "Sözleşme tutarı", { min: 0 })
          : computedAmount;

      const statements = [
        db
          .prepare(
            `INSERT INTO hakedis_contracts
             (id, organization_id, project_id, contract_no, title, employer_name, employer_tax_no, contractor_name,
              contract_date, contract_amount_cents, currency, default_vat_rate, default_tevkifat_num, default_retention_bps,
              status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?)`,
          )
          .bind(
            contractId,
            orgId,
            projectId,
            contractNo,
            title,
            employerName,
            employerTaxNo,
            contractorName,
            contractDate,
            contractAmountCents,
            currency,
            defaultVatRate,
            defaultTevkifatNum,
            defaultRetentionBps,
            user.id,
          ),
        ...parsedItems.map((item) =>
          db
            .prepare(
              `INSERT INTO hakedis_boq_items
               (id, organization_id, contract_id, poz_no, description, unit, contract_qty_milli, unit_price_cents, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              item.id,
              orgId,
              contractId,
              item.pozNo,
              item.description,
              item.unit,
              item.contractQtyMilli,
              item.unitPriceCents,
              item.sortOrder,
            ),
        ),
        auditStatement(
          user.id,
          "create",
          "hakedis_contract",
          contractId,
          `Hak ediş sözleşmesi oluşturuldu: ${contractNo} · ${title}`,
          orgId,
        ),
      ];

      await db.batch(statements);
      return NextResponse.json({ ok: true, id: contractId, boqItemIds: parsedItems.map((i) => i.id) }, { status: 201, headers: noStore });
    }

    if (action === "add_boq_item") {
      const contractId = cleanStr(body.contractId ?? body.contract_id, 80);
      const contract = await db
        .prepare("SELECT id FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
        .bind(contractId, orgId)
        .first<{ id: string }>();
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);

      const pozNo = cleanStr(body.pozNo ?? body.poz_no, 60);
      const description = cleanStr(body.description, 240);
      if (!pozNo || !description) throw new HakedisValidationError("Poz numarası ve iş kalemi tanımı zorunludur.");

      const unit = assertUnit(body.unit ?? "adet");
      const contractQtyMilli = assertInt(body.contractQtyMilli ?? body.contract_qty_milli ?? 0, "Sözleşme miktarı", { min: 0 });
      const unitPriceCents = assertInt(body.unitPriceCents ?? body.unit_price_cents ?? 0, "Birim fiyat", { min: 0 });
      const maxOrder = await db
        .prepare("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ?")
        .bind(orgId, contractId)
        .first<{ max_order: number }>();

      const itemId = createId("hkb");
      await db.batch([
        db
          .prepare(
            `INSERT INTO hakedis_boq_items
             (id, organization_id, contract_id, poz_no, description, unit, contract_qty_milli, unit_price_cents, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(itemId, orgId, contractId, pozNo, description, unit, contractQtyMilli, unitPriceCents, Number(maxOrder?.max_order ?? 0) + 1),
        auditStatement(
          user.id,
          "create",
          "hakedis_boq_item",
          itemId,
          `Keşif pozu eklendi: ${pozNo} · ${description}`,
          orgId,
        ),
      ]);
      return NextResponse.json({ ok: true, id: itemId }, { status: 201, headers: noStore });
    }

    if (action === "create_report") {
      const contractId = cleanStr(body.contractId ?? body.contract_id, 80);
      const contract = await db
        .prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
        .bind(contractId, orgId)
        .first<HakedisContract>();
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);

      const periodStart = cleanStr(body.periodStart ?? body.period_start, 20);
      const periodEnd = cleanStr(body.periodEnd ?? body.period_end, 20);
      if (!periodStart || !periodEnd) {
        throw new HakedisValidationError("Hak ediş dönemi başlangıç ve bitiş tarihleri zorunludur.");
      }

      const maxRow = await db
        .prepare("SELECT COALESCE(MAX(hakedis_no), 0) AS max_no FROM hakedis_reports WHERE organization_id = ? AND contract_id = ?")
        .bind(orgId, contractId)
        .first<{ max_no: number }>();
      const hakedisNo = Number(maxRow?.max_no ?? 0) + 1;

      const vatRate = assertVatRate(body.vatRate ?? body.vat_rate ?? contract.default_vat_rate);
      const tevkifatNum = assertTevkifatNum(body.tevkifatNum ?? body.tevkifat_num ?? contract.default_tevkifat_num);
      const retentionBps = assertRetentionBps(body.retentionBps ?? body.retention_bps ?? contract.default_retention_bps);
      const priceDiffCents = assertInt(body.priceDiffCents ?? body.price_diff_cents ?? 0, "Fiyat farkı");
      const advanceDeductionCents = assertInt(body.advanceDeductionCents ?? body.advance_deduction_cents ?? 0, "Avans mahsubu", { min: 0 });
      const penaltyDeductionCents = assertInt(body.penaltyDeductionCents ?? body.penalty_deduction_cents ?? 0, "Ceza / SGK kesintisi", { min: 0 });
      const notes = cleanOptional(body.notes, 1000);

      const boqItems = (
        await db
          .prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC")
          .bind(orgId, contractId)
          .all<HakedisBoqItem>()
      ).results;

      const prior = await getPriorApprovedQuantities(orgId, contractId, hakedisNo);
      const inputLines = Array.isArray(body.measurements)
        ? (body.measurements as Array<Record<string, unknown>>)
        : [];
      const inputMap = new Map<string, { currentQtyMilli: number; note: string | null }>();
      for (const row of inputLines) {
        const boqItemId = cleanStr(row.boqItemId ?? row.boq_item_id, 80);
        if (!boqItemId) continue;
        inputMap.set(boqItemId, {
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: 0 }),
          note: cleanOptional(row.note, 300),
        });
      }

      const calc = calculateHakedis({
        contractAmountCents: Number(contract.contract_amount_cents),
        prevCumulativeCents: prior.prevCumulativeCents,
        lines: boqItems.map((item) => {
          const prev = prior.byBoqItem.get(item.id);
          const entered = inputMap.get(item.id);
          return {
            boqItemId: item.id,
            prevQtyMilli: prev?.qtyMilli ?? 0,
            prevAmountCentsOverride: prev?.amountCents ?? 0,
            currentQtyMilli: entered?.currentQtyMilli ?? 0,
            unitPriceCents: Number(item.unit_price_cents),
          };
        }),
        priceDiffCents,
        advanceDeductionCents,
        retentionBps,
        penaltyDeductionCents,
        vatRate,
        tevkifatNum,
      });

      const reportId = createId("hkr");
      const statements = [
        db
          .prepare(
            `INSERT INTO hakedis_reports
             (id, organization_id, contract_id, hakedis_no, period_start, period_end, status,
              price_diff_cents, advance_deduction_cents, retention_bps, penalty_deduction_cents,
              vat_rate, tevkifat_num, notes, prepared_by)
             VALUES (?, ?, ?, ?, ?, ?, 'taslak', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            reportId,
            orgId,
            contractId,
            hakedisNo,
            periodStart,
            periodEnd,
            priceDiffCents,
            advanceDeductionCents,
            retentionBps,
            penaltyDeductionCents,
            vatRate,
            tevkifatNum,
            notes,
            user.id,
          ),
        ...calc.lines.map((line) =>
          db
            .prepare(
              `INSERT INTO hakedis_measurements
               (id, organization_id, report_id, boq_item_id, prev_qty_milli, current_qty_milli, cumulative_qty_milli,
                unit_price_cents, prev_amount_cents, current_amount_cents, cumulative_amount_cents, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              createId("hkm"),
              orgId,
              reportId,
              line.boqItemId,
              line.prevQtyMilli,
              line.currentQtyMilli,
              line.cumulativeQtyMilli,
              line.unitPriceCents,
              line.prevAmountCents,
              line.currentAmountCents,
              line.cumulativeAmountCents,
              inputMap.get(line.boqItemId)?.note ?? null,
            ),
        ),
        auditStatement(
          user.id,
          "create",
          "hakedis_report",
          reportId,
          `Hak ediş #${hakedisNo} oluşturuldu (${contract.contract_no}, ${periodStart} – ${periodEnd}).`,
          orgId,
        ),
      ];

      await db.batch(statements);
      return NextResponse.json({ ok: true, id: reportId, hakedisNo, totals: calc }, { status: 201, headers: noStore });
    }

    throw new HakedisValidationError("Bilinmeyen işlem türü.");
  } catch (error) {
    if (error instanceof HakedisValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStore });
    }
    return NextResponse.json({ error: "Hak ediş işlemi tamamlanamadı." }, { status: 500, headers: noStore });
  }
}
