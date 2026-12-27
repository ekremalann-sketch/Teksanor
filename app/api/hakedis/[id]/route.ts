import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, ensureSchema, getDb } from "@/lib/db";
import {
  HakedisValidationError,
  assertInt,
  assertRetentionBps,
  assertTevkifatNum,
  assertVatRate,
  calculateHakedis,
  findQuantityOverruns,
  formatPercentTr,
  getPriorApprovedQuantities,
  loadHakedisReportBundle,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisReport,
} from "@/lib/hakedis";
import { buildHakedisWorkbook } from "@/lib/hakedis-export";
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

function safeFileSlug(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "hakedis";
}

export async function GET(request: Request, contextArg: { params: Promise<{ id: string }> }) {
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

  const { id } = await contextArg.params;
  const bundle = await loadHakedisReportBundle(context.organization.id, id, context.organization.name);
  if (!bundle) {
    return NextResponse.json({ error: "Hak ediş kaydı bulunamadı." }, { status: 404, headers: noStore });
  }

  const format = new URL(request.url).searchParams.get("format")?.toLowerCase();
  if (format === "xlsx") {
    const bytes = await buildHakedisWorkbook(bundle);
    const filename = `hakedis-${safeFileSlug(bundle.contract.contract_no)}-no-${bundle.report.hakedis_no}.xlsx`;
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return NextResponse.json(bundle, { headers: noStore });
}

export async function PATCH(request: Request, contextArg: { params: Promise<{ id: string }> }) {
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
  const { id } = await contextArg.params;

  const report = await db
    .prepare("SELECT * FROM hakedis_reports WHERE id = ? AND organization_id = ?")
    .bind(id, orgId)
    .first<HakedisReport>();
  if (!report) {
    return NextResponse.json({ error: "Hak ediş kaydı bulunamadı." }, { status: 404, headers: noStore });
  }

  const action = cleanStr(body.action || "update", 30);

  try {
    if (action === "submit") {
      if (report.status !== "taslak") {
        throw new HakedisValidationError("Yalnızca taslak durumundaki hak ediş onaya gönderilebilir.", 409);
      }
      const measRows = (
        await db
          .prepare(
            `SELECT m.boq_item_id, m.cumulative_qty_milli, b.poz_no, b.description, b.contract_qty_milli
             FROM hakedis_measurements m
             JOIN hakedis_boq_items b ON b.id = m.boq_item_id AND b.organization_id = m.organization_id
             WHERE m.organization_id = ? AND m.report_id = ?`,
          )
          .bind(orgId, id)
          .all<{
            boq_item_id: string;
            cumulative_qty_milli: number;
            poz_no: string;
            description: string;
            contract_qty_milli: number;
          }>()
      ).results;
      const submitOverruns = findQuantityOverruns(
        measRows.map((row) => ({
          boqItemId: row.boq_item_id,
          pozNo: row.poz_no,
          description: row.description,
          contractQtyMilli: Number(row.contract_qty_milli),
          cumulativeQtyMilli: Number(row.cumulative_qty_milli),
        })),
      );
      const overrunApproved = body.overrunApproved === true;
      const overrunReason = cleanStr(body.overrunReason ?? body.overrun_reason, 500);
      if (submitOverruns.length > 0 && (!overrunApproved || overrunReason.length < 10)) {
        throw new HakedisValidationError(
          "Sözleşme miktarı aşımı tespit edildi. Onaya göndermek için aşım onayı ve en az 10 karakterlik gerekçe zorunludur.",
          409,
          "CONTRACT_QTY_OVERRUN",
          submitOverruns,
        );
      }
      const submitSummary =
        submitOverruns.length > 0
          ? `Hak ediş #${report.hakedis_no} sözleşme miktarı aşımı onayıyla onaya gönderildi (${submitOverruns.map((o) => `${o.pozNo}: ${formatPercentTr(o.overrunPct)}`).join(", ")}). Gerekçe: ${overrunReason}`
          : `Hak ediş #${report.hakedis_no} onaya gönderildi.`;
      await db.batch([
        db
          .prepare(
            `UPDATE hakedis_reports
             SET status = 'onay_bekliyor', submitted_by = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'taslak'`,
          )
          .bind(user.id, id, orgId),
        auditStatement(
          user.id,
          "submit",
          "hakedis_report",
          id,
          submitSummary,
          orgId,
          true,
        ),
      ]);
      const updated = await loadHakedisReportBundle(orgId, id, context.organization.name);
      return NextResponse.json({ ok: true, ...updated }, { headers: noStore });
    }

    if (action === "approve") {
      if (report.status !== "onay_bekliyor") {
        throw new HakedisValidationError("Yalnızca onay bekleyen hak ediş onaylanabilir.", 409);
      }
      // Strict Separation of Duties (SoD)
      if (report.prepared_by === user.id || report.submitted_by === user.id) {
        throw new HakedisValidationError(
          "Görevler ayrılığı kuralı: Hak edişi hazırlayan veya onaya gönderen kişi kendi hak edişini onaylayamaz.",
          403,
        );
      }
      const decisionNote = cleanOptional(body.decisionNote ?? body.decision_note, 500);
      await db.batch([
        db
          .prepare(
            `UPDATE hakedis_reports
             SET status = 'onaylandi', decided_by = ?, decision_note = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor'`,
          )
          .bind(user.id, decisionNote, id, orgId),
        auditStatement(
          user.id,
          "approve",
          "hakedis_report",
          id,
          `Hak ediş #${report.hakedis_no} onaylandı ve kilitlendi.${decisionNote ? ` Not: ${decisionNote}` : ""}`,
          orgId,
          true,
        ),
      ]);
      const updated = await loadHakedisReportBundle(orgId, id, context.organization.name);
      return NextResponse.json({ ok: true, ...updated }, { headers: noStore });
    }

    if (action === "reject") {
      if (report.status !== "onay_bekliyor") {
        throw new HakedisValidationError("Yalnızca onay bekleyen hak ediş reddedilebilir.", 409);
      }
      if (report.prepared_by === user.id || report.submitted_by === user.id) {
        throw new HakedisValidationError(
          "Görevler ayrılığı kuralı: Hak edişi hazırlayan veya onaya gönderen kişi karar veremez.",
          403,
        );
      }
      const decisionNote = cleanStr(body.decisionNote ?? body.decision_note, 500);
      if (decisionNote.length < 5) {
        throw new HakedisValidationError("Reddetme gerekçesi zorunludur ve en az 5 karakter olmalıdır.", 400);
      }
      await db.batch([
        db
          .prepare(
            `UPDATE hakedis_reports
             SET status = 'reddedildi', decided_by = ?, decision_note = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor'`,
          )
          .bind(user.id, decisionNote, id, orgId),
        auditStatement(
          user.id,
          "reject",
          "hakedis_report",
          id,
          `Hak ediş #${report.hakedis_no} reddedildi. Gerekçe: ${decisionNote}`,
          orgId,
          true,
        ),
      ]);
      const updated = await loadHakedisReportBundle(orgId, id, context.organization.name);
      return NextResponse.json({ ok: true, ...updated }, { headers: noStore });
    }

    if (action === "reopen") {
      if (report.status !== "reddedildi") {
        throw new HakedisValidationError("Yalnızca reddedilen hak ediş tekrar taslağa alınabilir.", 409);
      }
      await db.batch([
        db
          .prepare(
            `UPDATE hakedis_reports
             SET status = 'taslak', submitted_by = NULL, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'reddedildi'`,
          )
          .bind(id, orgId),
        auditStatement(
          user.id,
          "reopen",
          "hakedis_report",
          id,
          `Reddedilen hak ediş #${report.hakedis_no} düzenleme için taslağa alındı.`,
          orgId,
          true,
        ),
      ]);
      const updated = await loadHakedisReportBundle(orgId, id, context.organization.name);
      return NextResponse.json({ ok: true, ...updated }, { headers: noStore });
    }

    // Default: edit draft report & measurements
    if (report.status === "onaylandi") {
      throw new HakedisValidationError("Onaylanmış hak ediş kilitlidir ve değiştirilemez.", 409);
    }
    if (report.status === "onay_bekliyor") {
      throw new HakedisValidationError("Onay bekleyen hak ediş düzenlenemez.", 409);
    }

    const contract = await db
      .prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
      .bind(report.contract_id, orgId)
      .first<HakedisContract>();
    if (!contract) throw new HakedisValidationError("Bağlı sözleşme bulunamadı.", 404);

    const periodStart = cleanStr(body.periodStart ?? body.period_start ?? report.period_start, 20);
    const periodEnd = cleanStr(body.periodEnd ?? body.period_end ?? report.period_end, 20);
    const vatRate = assertVatRate(body.vatRate ?? body.vat_rate ?? report.vat_rate);
    const tevkifatNum = assertTevkifatNum(body.tevkifatNum ?? body.tevkifat_num ?? report.tevkifat_num);
    const retentionBps = assertRetentionBps(body.retentionBps ?? body.retention_bps ?? report.retention_bps);
    const priceDiffCents = assertInt(body.priceDiffCents ?? body.price_diff_cents ?? report.price_diff_cents, "Fiyat farkı");
    const advanceDeductionCents = assertInt(
      body.advanceDeductionCents ?? body.advance_deduction_cents ?? report.advance_deduction_cents,
      "Avans mahsubu",
      { min: 0 },
    );
    const penaltyDeductionCents = assertInt(
      body.penaltyDeductionCents ?? body.penalty_deduction_cents ?? report.penalty_deduction_cents,
      "Ceza / SGK kesintisi",
      { min: 0 },
    );
    const notes = body.notes !== undefined ? cleanOptional(body.notes, 1000) : report.notes;

    const boqItems = (
      await db
        .prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC")
        .bind(orgId, contract.id)
        .all<HakedisBoqItem>()
    ).results;

    const existingMeas = (
      await db
        .prepare("SELECT boq_item_id, current_qty_milli, note FROM hakedis_measurements WHERE organization_id = ? AND report_id = ?")
        .bind(orgId, id)
        .all<{ boq_item_id: string; current_qty_milli: number; note: string | null }>()
    ).results;
    const existingMap = new Map(existingMeas.map((m) => [m.boq_item_id, m]));

    const prior = await getPriorApprovedQuantities(orgId, contract.id, report.hakedis_no);
    const inputMap = new Map<string, { currentQtyMilli: number; note: string | null }>();
    if (Array.isArray(body.measurements)) {
      for (const row of body.measurements as Array<Record<string, unknown>>) {
        const boqItemId = cleanStr(row.boqItemId ?? row.boq_item_id, 80);
        if (!boqItemId) continue;
        inputMap.set(boqItemId, {
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: 0 }),
          note: row.note !== undefined ? cleanOptional(row.note, 300) : existingMap.get(boqItemId)?.note ?? null,
        });
      }
    }

    const calc = calculateHakedis({
      contractAmountCents: Number(contract.contract_amount_cents),
      prevCumulativeCents: prior.prevCumulativeCents,
      lines: boqItems.map((item) => {
        const prev = prior.byBoqItem.get(item.id);
        const entered = inputMap.get(item.id);
        const existing = existingMap.get(item.id);
        return {
          boqItemId: item.id,
          prevQtyMilli: prev?.qtyMilli ?? 0,
          prevAmountCentsOverride: prev?.amountCents ?? 0,
          currentQtyMilli: entered ? entered.currentQtyMilli : Number(existing?.current_qty_milli ?? 0),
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

    const boqById = new Map(boqItems.map((item) => [item.id, item]));
    const saveOverruns = findQuantityOverruns(
      calc.lines.map((line) => {
        const boq = boqById.get(line.boqItemId);
        return {
          boqItemId: line.boqItemId,
          pozNo: boq?.poz_no ?? line.boqItemId,
          description: boq?.description ?? "",
          contractQtyMilli: Number(boq?.contract_qty_milli ?? 0),
          cumulativeQtyMilli: line.cumulativeQtyMilli,
        };
      }),
    );
    const overrunApproved = body.overrunApproved === true;
    const overrunReason = cleanStr(body.overrunReason ?? body.overrun_reason, 500);
    if (saveOverruns.length > 0 && (!overrunApproved || overrunReason.length < 10)) {
      throw new HakedisValidationError(
        "Sözleşme miktarı aşımı tespit edildi. Kaydetmek için aşım onayı ve en az 10 karakterlik gerekçe zorunludur.",
        409,
        "CONTRACT_QTY_OVERRUN",
        saveOverruns,
      );
    }

    const updateAuditSummary =
      saveOverruns.length > 0
        ? `Hak ediş #${report.hakedis_no} sözleşme miktarı aşımı onayıyla güncellendi (${saveOverruns.map((o) => `${o.pozNo}: ${formatPercentTr(o.overrunPct)}`).join(", ")}). Gerekçe: ${overrunReason}`
        : `Hak ediş #${report.hakedis_no} metraj ve kesinti değerleri güncellendi.`;

    const statements = [
      db
        .prepare(
          `UPDATE hakedis_reports
           SET period_start = ?, period_end = ?, price_diff_cents = ?, advance_deduction_cents = ?,
               retention_bps = ?, penalty_deduction_cents = ?, vat_rate = ?, tevkifat_num = ?,
               notes = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND organization_id = ? AND status IN ('taslak', 'reddedildi')`,
        )
        .bind(
          periodStart,
          periodEnd,
          priceDiffCents,
          advanceDeductionCents,
          retentionBps,
          penaltyDeductionCents,
          vatRate,
          tevkifatNum,
          notes,
          id,
          orgId,
        ),
      ...calc.lines.map((line) =>
        db
          .prepare(
            `INSERT INTO hakedis_measurements
             (id, organization_id, report_id, boq_item_id, prev_qty_milli, current_qty_milli, cumulative_qty_milli,
              unit_price_cents, prev_amount_cents, current_amount_cents, cumulative_amount_cents, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(report_id, boq_item_id) DO UPDATE SET
               prev_qty_milli = excluded.prev_qty_milli,
               current_qty_milli = excluded.current_qty_milli,
               cumulative_qty_milli = excluded.cumulative_qty_milli,
               unit_price_cents = excluded.unit_price_cents,
               prev_amount_cents = excluded.prev_amount_cents,
               current_amount_cents = excluded.current_amount_cents,
               cumulative_amount_cents = excluded.cumulative_amount_cents,
               note = excluded.note`,
          )
          .bind(
            createId("hkm"),
            orgId,
            id,
            line.boqItemId,
            line.prevQtyMilli,
            line.currentQtyMilli,
            line.cumulativeQtyMilli,
            line.unitPriceCents,
            line.prevAmountCents,
            line.currentAmountCents,
            line.cumulativeAmountCents,
            inputMap.has(line.boqItemId)
              ? inputMap.get(line.boqItemId)!.note
              : existingMap.get(line.boqItemId)?.note ?? null,
          ),
      ),
      auditStatement(
        user.id,
        "update",
        "hakedis_report",
        id,
        updateAuditSummary,
        orgId,
        saveOverruns.length > 0,
      ),
    ];

    await db.batch(statements);
    const updated = await loadHakedisReportBundle(orgId, id, context.organization.name);
    return NextResponse.json({ ok: true, ...updated }, { headers: noStore });
  } catch (error) {
    if (error instanceof HakedisValidationError) {
      return NextResponse.json(
        {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(error.details ? { overruns: error.details } : {}),
        },
        { status: error.status, headers: noStore },
      );
    }
    return NextResponse.json({ error: "Hak ediş güncellenemedi." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request, contextArg: { params: Promise<{ id: string }> }) {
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

  await ensureSchema();
  const db = getDb();
  const orgId = context.organization.id;
  const { id } = await contextArg.params;

  const report = await db
    .prepare("SELECT id, hakedis_no, status FROM hakedis_reports WHERE id = ? AND organization_id = ?")
    .bind(id, orgId)
    .first<{ id: string; hakedis_no: number; status: string }>();

  if (!report) {
    return NextResponse.json({ error: "Hak ediş kaydı bulunamadı." }, { status: 404, headers: noStore });
  }
  if (report.status === "onaylandi") {
    return NextResponse.json({ error: "Onaylanmış hak ediş silinemez." }, { status: 409, headers: noStore });
  }

  await db.batch([
    db.prepare("DELETE FROM hakedis_reports WHERE id = ? AND organization_id = ? AND status <> 'onaylandi'").bind(id, orgId),
    auditStatement(
      user.id,
      "delete",
      "hakedis_report",
      id,
      `Hak ediş #${report.hakedis_no} silindi.`,
      orgId,
      true,
    ),
  ]);

  return NextResponse.json({ ok: true }, { headers: noStore });
}
