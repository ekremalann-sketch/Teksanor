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
  findOverruns,
  formatCents,
  getPriorApprovedQuantities,
  loadHakedisReportBundle,
  overrunLabel,
  MAX_QTY_MILLI,
  assertPeriod,
  assertRateMpct,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisMeasurement,
  type HakedisReport,
} from "@/lib/hakedis";
import { buildHakedisWorkbook } from "@/lib/hakedis-export";
import { rejectCrossSiteMutation } from "@/lib/security";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";
import { isMeaningfulNote, safeNote } from "@/lib/notes";
import { notificationStatements, usersWithProfiles } from "@/lib/notify";
import { taxSourceText } from "@/lib/tax-settings";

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

/** Onaylanmış diğer dönemlerin sayısı; okuma ile yazma arasında yeni bir onay girdiyse yazma tutmaz. */
const APPROVED_COUNT = "(SELECT COUNT(*) FROM hakedis_reports x WHERE x.organization_id = ? AND x.contract_id = ? AND x.id <> ? AND x.status = 'onaylandi')";
const APPROVER_PROFILES = ["owner", "company_admin", "ceo", "finance"];

async function editorsOf(orgId: string, reportId: string) {
  return (await getDb().prepare("SELECT user_id FROM hakedis_report_editors WHERE report_id = ? AND organization_id = ?").bind(reportId, orgId).all<{ user_id: string }>()).results.map((row) => row.user_id);
}

function assertAdvanceLimit(contract: HakedisContract, usedCents: number, currentCents: number) {
  if (contract.advance_total_cents === null || contract.advance_total_cents === undefined) return;
  const left = Number(contract.advance_total_cents) - usedCents;
  if (currentCents > left) {
    throw new HakedisValidationError(`Avans mahsubu kalan avansı aşıyor. Kalan avans: ${formatCents(Math.max(0, left), contract.currency)}.`, 409, "ADVANCE_EXCEEDED");
  }
}

type FreshLine = ReturnType<typeof calculateHakedis>["lines"][number] & { note: string | null };

/** Metrajı güncel onaylı dönemlerle yeniden hesaplar. `stale`, kayıtlı satırların artık doğru olmadığını söyler. */
async function recalculate(orgId: string, report: HakedisReport, contract: HakedisContract, input?: Map<string, { currentQtyMilli: number; note: string | null | undefined }>) {
  const db = getDb();
  const items = (await db.prepare("SELECT * FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC").bind(orgId, contract.id).all<HakedisBoqItem>()).results;
  const stored = new Map((await db.prepare("SELECT * FROM hakedis_measurements WHERE organization_id = ? AND report_id = ?").bind(orgId, report.id).all<HakedisMeasurement>()).results.map((row) => [row.boq_item_id, row]));
  const prior = await getPriorApprovedQuantities(orgId, contract.id, report.id);
  const totals = calculateHakedis({
    contractAmountCents: Number(contract.contract_amount_cents),
    prevCumulativeCents: prior.prevCumulativeCents,
    lines: items.map((item) => ({
      boqItemId: item.id,
      prevQtyMilli: prior.byBoqItem.get(item.id)?.qtyMilli ?? 0,
      prevAmountCentsOverride: prior.byBoqItem.get(item.id)?.amountCents ?? 0,
      currentQtyMilli: input?.get(item.id)?.currentQtyMilli ?? Number(stored.get(item.id)?.current_qty_milli ?? 0),
      unitPriceCents: Number(item.unit_price_cents),
    })),
    priceDiffCents: Number(report.price_diff_cents),
    advanceDeductionCents: Number(report.advance_deduction_cents),
    retentionBps: Number(report.retention_bps),
    penaltyDeductionCents: Number(report.penalty_deduction_cents),
    stampRateMpct: Number(report.stamp_rate_mpct),
    withholdingRateMpct: Number(report.withholding_rate_mpct),
    vatRate: report.vat_rate,
    tevkifatNum: report.tevkifat_num,
  });
  const boq = new Map(items.map((item) => [item.id, item]));
  const lines: FreshLine[] = totals.lines.map((line) => {
    const note = input?.get(line.boqItemId)?.note;
    return { ...line, note: note === undefined ? stored.get(line.boqItemId)?.note ?? null : note };
  });
  return {
    totals, lines, prior,
    stale: lines.some((line) => {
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

function measurementStatements(orgId: string, reportId: string, lines: FreshLine[], when: { sql: string; values: unknown[] }) {
  return lines.map((line) => getDb().prepare(`INSERT INTO hakedis_measurements
       (id, organization_id, report_id, boq_item_id, prev_qty_milli, current_qty_milli, cumulative_qty_milli,
        unit_price_cents, prev_amount_cents, current_amount_cents, cumulative_amount_cents, note)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}
       ON CONFLICT(report_id, boq_item_id) DO UPDATE SET
         prev_qty_milli = excluded.prev_qty_milli, current_qty_milli = excluded.current_qty_milli, cumulative_qty_milli = excluded.cumulative_qty_milli,
         unit_price_cents = excluded.unit_price_cents, prev_amount_cents = excluded.prev_amount_cents, current_amount_cents = excluded.current_amount_cents,
         cumulative_amount_cents = excluded.cumulative_amount_cents, note = excluded.note`)
    .bind(createId("hkm"), orgId, reportId, line.boqItemId, line.prevQtyMilli, line.currentQtyMilli, line.cumulativeQtyMilli,
      line.unitPriceCents, line.prevAmountCents, line.currentAmountCents, line.cumulativeAmountCents, line.note, ...when.values));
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
    const contract = await db
      .prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
      .bind(report.contract_id, orgId)
      .first<HakedisContract>();
    if (!contract) throw new HakedisValidationError("Bağlı sözleşme bulunamadı.", 404);
    const name = `Hak ediş #${report.hakedis_no}`;
    // Her yazma bu isteğe özel bir işaret bırakır; aynı toplu işlemdeki diğer kayıtlar yalnız işaret yerindeyse yazılır.
    // Böylece okuma ile yazma arasında rapor değiştiyse metraj, alacak veya bildirim tek başına yazılamaz.
    const token = createId("hke");
    const written = { sql: "EXISTS (SELECT 1 FROM hakedis_reports WHERE id = ? AND edit_token = ?)", values: [id, token] };
    const respond = async () => NextResponse.json({ ok: true, ...(await loadHakedisReportBundle(orgId, id, context.organization.name)) }, { headers: noStore });
    const conflict = () => new HakedisValidationError("Hak ediş bu sırada başka bir işlemle değişti. Güncel hâlini inceleyip yeniden deneyin.", 409, "REPORT_CHANGED");
    const requireStatus = (status: HakedisReport["status"], message: string) => {
      if (report.status !== status) throw new HakedisValidationError(message, 409);
    };
    const requireEarlierClosed = async () => {
      const open = await db.prepare("SELECT hakedis_no FROM hakedis_reports WHERE organization_id = ? AND contract_id = ? AND hakedis_no < ? AND status <> 'onaylandi' ORDER BY hakedis_no LIMIT 1")
        .bind(orgId, contract.id, report.hakedis_no).first<{ hakedis_no: number }>();
      if (open) throw new HakedisValidationError(`Önce Hak Ediş #${open.hakedis_no} onaylanmalı veya silinmeli. Dönemler sırayla onaylanır.`, 409, "EARLIER_PERIOD_OPEN");
    };

    if (action === "submit") {
      requireStatus("taslak", "Yalnızca taslak durumundaki hak ediş onaya gönderilebilir.");
      await requireEarlierClosed();
      const fresh = await recalculate(orgId, report, contract);
      const reason = cleanStr(body.overrunReason ?? body.overrun_reason, 500);
      if (fresh.overruns.length && (body.overrunApproved !== true || !isMeaningfulNote(reason))) {
        throw new HakedisValidationError(
          "Sözleşme aşımı var. Onaya göndermek için aşımı gördüğünüzü işaretleyin ve en az 10 karakterlik, anlaşılır bir gerekçe yazın. Aşımı onaylayan kişi ayrıca onaylar.",
          409, "CONTRACT_QTY_OVERRUN", fresh.overruns,
        );
      }
      assertAdvanceLimit(contract, fresh.prior.approvedAdvanceCents, Number(report.advance_deduction_cents));
      const approvers = await usersWithProfiles(orgId, APPROVER_PROFILES, [user.id, report.prepared_by, ...(await editorsOf(orgId, id))]);
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_reports
             SET status = 'onay_bekliyor', submitted_by = ?, overrun_reason = ?, overrun_approved_by = NULL, overrun_approved_at = NULL,
                 decided_by = NULL, decision_note = NULL, decided_at = NULL, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'taslak' AND version = ? AND ${APPROVED_COUNT} = ? RETURNING id`)
          .bind(user.id, fresh.overruns.length ? reason : null, token, id, orgId, report.version, orgId, contract.id, id, fresh.prior.approvedCount),
        auditStatement(user.id, "submit", "hakedis_report", id,
          fresh.overruns.length
            ? `${name} sözleşme aşımı gerekçesiyle onaya gönderildi (${fresh.overruns.map(overrunLabel).join(", ")}). Gerekçe: ${safeNote(reason)}`
            : `${name} onaya gönderildi.`, orgId, true),
        ...measurementStatements(orgId, id, fresh.lines, written),
        ...notificationStatements(approvers, {
          organizationId: orgId, type: fresh.overruns.length ? "warning" : "info", entityType: "hakedis_report", entityId: id,
          title: `${name} onayınızı bekliyor`, body: `${contract.contract_no} · ${contract.title}. Gönderen: ${user.full_name}.${fresh.overruns.length ? " Sözleşme aşımı var." : ""}`,
        }, written),
      ]);
      if (!results[0].results?.length) throw conflict();
      return respond();
    }

    if (action === "approve" || action === "reject") {
      const approving = action === "approve";
      requireStatus("onay_bekliyor", approving ? "Yalnızca onay bekleyen hak ediş onaylanabilir." : "Yalnızca onay bekleyen hak ediş reddedilebilir.");
      // Görevler ayrılığı: hazırlayan, gönderen ve taslağı bir kez bile düzenleyen kişi karar veremez.
      if ([report.prepared_by, report.submitted_by, ...(await editorsOf(orgId, id))].includes(user.id)) {
        throw new HakedisValidationError("Görevler ayrılığı kuralı: Hak edişi hazırlayan, düzenleyen veya onaya gönderen kişi karar veremez.", 403);
      }
      const decisionNote = cleanOptional(body.decisionNote ?? body.decision_note, 500);
      if (!approving && (decisionNote?.length ?? 0) < 5) throw new HakedisValidationError("Reddetme gerekçesi zorunludur ve en az 5 karakter olmalıdır.", 400);
      const informed = [report.prepared_by, report.submitted_by].filter((value): value is string => Boolean(value));

      if (!approving) {
        const results = await db.batch([
          db.prepare(`UPDATE hakedis_reports SET status = 'reddedildi', decided_by = ?, decision_note = ?, decided_at = CURRENT_TIMESTAMP,
              edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor' AND version = ? RETURNING id`)
            .bind(user.id, decisionNote, token, id, orgId, report.version),
          auditStatement(user.id, "reject", "hakedis_report", id, `${name} reddedildi. Gerekçe: ${decisionNote}`, orgId, true),
          ...notificationStatements(informed, { organizationId: orgId, type: "warning", entityType: "hakedis_report", entityId: id, title: `${name} reddedildi`, body: `${contract.contract_no} · ${user.full_name}: ${decisionNote}` }, written),
        ]);
        if (!results[0].results?.length) throw conflict();
        return respond();
      }

      await requireEarlierClosed();
      const fresh = await recalculate(orgId, report, contract);
      if (fresh.stale) {
        // Onaylayan, gördüğünden farklı bir tutarı onaylamış olmasın: güncel hesap yazılır, onay yeniden istenir.
        await db.batch([
          db.prepare("UPDATE hakedis_reports SET edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor' AND version = ?").bind(token, id, orgId, report.version),
          auditStatement(user.id, "recalculate", "hakedis_report", id, `${name}: önceki onaylı miktarlar değiştiği için yeniden hesaplandı.`, orgId, true),
          ...measurementStatements(orgId, id, fresh.lines, written),
        ]);
        throw new HakedisValidationError("Önceki onaylı miktarlar değişti; hak ediş yeniden hesaplandı. Güncel tutarları inceleyip yeniden karar verin.", 409, "PREVIOUS_CHANGED", fresh.overruns);
      }
      if (fresh.overruns.length && body.overrunApproved !== true) {
        throw new HakedisValidationError("Bu hak edişte sözleşme aşımı var. Onaylamak için aşımı inceleyip aşım onayını ayrıca vermeniz gerekir.", 409, "CONTRACT_QTY_OVERRUN", fresh.overruns);
      }
      assertAdvanceLimit(contract, fresh.prior.approvedAdvanceCents, Number(report.advance_deduction_cents));
      const net = fresh.totals.netPayableCents;
      const terms = contract.payment_terms_days;
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_reports
             SET status = 'onaylandi', decided_by = ?, decision_note = ?, decided_at = CURRENT_TIMESTAMP,
                 overrun_approved_by = ?, overrun_approved_at = CASE WHEN ? THEN CURRENT_TIMESTAMP END,
                 edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor' AND version = ? AND ${APPROVED_COUNT} = ? RETURNING id`)
          .bind(user.id, decisionNote, fresh.overruns.length ? user.id : null, fresh.overruns.length ? 1 : 0, token, id, orgId, report.version, orgId, contract.id, id, fresh.prior.approvedCount),
        auditStatement(user.id, "approve", "hakedis_report", id,
          `${name} onaylandı ve kilitlendi.${fresh.overruns.length ? ` Sözleşme aşımı onaylandı (${fresh.overruns.map(overrunLabel).join(", ")}).` : ""}${decisionNote ? ` Not: ${decisionNote}` : ""}`, orgId, true),
        ...(net > 0 ? [
          db.prepare(`INSERT INTO receivables (id, organization_id, source_type, source_id, contract_id, debtor_name, description, currency, amount_cents, due_date, created_by)
            SELECT ?, ?, 'hakedis', ?, ?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE date('now', '+3 hours', '+' || ? || ' days') END, ? WHERE ${written.sql}
            ON CONFLICT(organization_id, source_type, source_id) DO NOTHING`)
            .bind(createId("rcv"), orgId, id, contract.id, contract.employer_name, `${contract.contract_no} · ${name}`, contract.currency, net, terms, terms ?? 0, user.id, ...written.values),
          auditStatement(user.id, "create", "receivable", id, `${name} için ${formatCents(net, contract.currency)} alacak kaydı açıldı.`, orgId, true),
        ] : []),
        ...notificationStatements(informed, { organizationId: orgId, type: "success", entityType: "hakedis_report", entityId: id, title: `${name} onaylandı`, body: `${contract.contract_no} · Onaylayan: ${user.full_name}.` }, written),
        ...(net > 0 ? notificationStatements(await usersWithProfiles(orgId, ["finance"], [user.id, ...informed]), { organizationId: orgId, type: "info", entityType: "receivable", entityId: id, title: `Yeni alacak: ${contract.employer_name}`, body: `${contract.contract_no} · ${name}: ${formatCents(net, contract.currency)}` }, written) : []),
      ]);
      if (!results[0].results?.length) throw conflict();
      return respond();
    }

    if (action === "reopen") {
      requireStatus("reddedildi", "Yalnızca reddedilen hak ediş tekrar taslağa alınabilir.");
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_reports SET status = 'taslak', submitted_by = NULL, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'reddedildi' AND version = ? RETURNING id`)
          .bind(token, id, orgId, report.version),
        auditStatement(user.id, "reopen", "hakedis_report", id, `Reddedilen hak ediş #${report.hakedis_no} düzenleme için taslağa alındı.`, orgId, true),
      ]);
      if (!results[0].results?.length) throw conflict();
      return respond();
    }

    if (action !== "update") throw new HakedisValidationError("Geçersiz işlem.");
    if (report.status === "onaylandi") throw new HakedisValidationError("Onaylanmış hak ediş kilitlidir ve değiştirilemez.", 409);
    if (report.status === "onay_bekliyor") throw new HakedisValidationError("Onay bekleyen hak ediş düzenlenemez.", 409);

    const { periodStart, periodEnd } = assertPeriod(body.periodStart ?? body.period_start ?? report.period_start, body.periodEnd ?? body.period_end ?? report.period_end);
    const inputMap = new Map<string, { currentQtyMilli: number; note: string | null | undefined }>();
    if (Array.isArray(body.measurements)) {
      for (const row of body.measurements as Array<Record<string, unknown>>) {
        const boqItemId = cleanStr(row.boqItemId ?? row.boq_item_id, 80);
        if (!boqItemId) continue;
        inputMap.set(boqItemId, {
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: 0, max: MAX_QTY_MILLI }),
          note: row.note !== undefined ? cleanOptional(row.note, 300) : undefined,
        });
      }
    }
    const stampRate = assertRateMpct(body.stampRateMpct ?? report.stamp_rate_mpct, "Damga vergisi oranı");
    const withholdingRate = assertRateMpct(body.withholdingRateMpct ?? report.withholding_rate_mpct, "Stopaj oranı");
    const next: HakedisReport = {
      ...report,
      period_start: periodStart,
      period_end: periodEnd,
      vat_rate: assertVatRate(body.vatRate ?? body.vat_rate ?? report.vat_rate),
      tevkifat_num: assertTevkifatNum(body.tevkifatNum ?? body.tevkifat_num ?? report.tevkifat_num),
      retention_bps: assertRetentionBps(body.retentionBps ?? body.retention_bps ?? report.retention_bps),
      price_diff_cents: assertInt(body.priceDiffCents ?? body.price_diff_cents ?? report.price_diff_cents, "Fiyat farkı"),
      advance_deduction_cents: assertInt(body.advanceDeductionCents ?? body.advance_deduction_cents ?? report.advance_deduction_cents, "Avans mahsubu", { min: 0 }),
      penalty_deduction_cents: assertInt(body.penaltyDeductionCents ?? body.penalty_deduction_cents ?? report.penalty_deduction_cents, "Ceza / SGK kesintisi", { min: 0 }),
      stamp_rate_mpct: stampRate,
      withholding_rate_mpct: withholdingRate,
      notes: body.notes !== undefined ? cleanOptional(body.notes, 1000) : report.notes,
    };
    next.tax_source = await taxSourceText(orgId, periodEnd, stampRate, withholdingRate);
    const fresh = await recalculate(orgId, next, contract, inputMap);
    const reason = cleanStr(body.overrunReason ?? body.overrun_reason, 500);
    if (fresh.overruns.length && (body.overrunApproved !== true || !isMeaningfulNote(reason))) {
      throw new HakedisValidationError(
        "Sözleşme aşımı var. Kaydetmek için aşımı gördüğünüzü işaretleyin ve en az 10 karakterlik, anlaşılır bir gerekçe yazın.",
        409, "CONTRACT_QTY_OVERRUN", fresh.overruns,
      );
    }
    assertAdvanceLimit(contract, fresh.prior.approvedAdvanceCents, next.advance_deduction_cents);
    const results = await db.batch([
      db.prepare(`UPDATE hakedis_reports
           SET period_start = ?, period_end = ?, price_diff_cents = ?, advance_deduction_cents = ?,
               retention_bps = ?, penalty_deduction_cents = ?, vat_rate = ?, tevkifat_num = ?,
               stamp_rate_mpct = ?, withholding_rate_mpct = ?, tax_source = ?, overrun_reason = ?,
               notes = ?, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND organization_id = ? AND status IN ('taslak', 'reddedildi') AND version = ? RETURNING id`)
        .bind(next.period_start, next.period_end, next.price_diff_cents, next.advance_deduction_cents, next.retention_bps, next.penalty_deduction_cents,
          next.vat_rate, next.tevkifat_num, next.stamp_rate_mpct, next.withholding_rate_mpct, next.tax_source, fresh.overruns.length ? reason : null,
          next.notes, token, id, orgId, report.version),
      auditStatement(user.id, "update", "hakedis_report", id,
        fresh.overruns.length
          ? `${name} sözleşme aşımı gerekçesiyle güncellendi (${fresh.overruns.map(overrunLabel).join(", ")}). Gerekçe: ${safeNote(reason)}`
          : `${name} metraj ve kesinti değerleri güncellendi.`, orgId, true),
      db.prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id) SELECT ?, ?, ? WHERE ${written.sql}
        ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(id, orgId, user.id, ...written.values),
      ...measurementStatements(orgId, id, fresh.lines, written),
    ]);
    if (!results[0].results?.length) throw conflict();
    return respond();
  } catch (error) {
    if (error instanceof HakedisValidationError) {
      return NextResponse.json(
        {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(Array.isArray(error.details) ? { overruns: error.details } : {}),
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
    .prepare("SELECT id, hakedis_no, status, prepared_by FROM hakedis_reports WHERE id = ? AND organization_id = ?")
    .bind(id, orgId)
    .first<{ id: string; hakedis_no: number; status: string; prepared_by: string | null }>();

  if (!report) {
    return NextResponse.json({ error: "Hak ediş kaydı bulunamadı." }, { status: 404, headers: noStore });
  }
  if (report.status === "onaylandi") {
    return NextResponse.json({ error: "Onaylanmış hak ediş silinemez." }, { status: 409, headers: noStore });
  }

  if (report.status === "onay_bekliyor") {
    return NextResponse.json({ error: "Onay bekleyen hak ediş silinemez. Önce reddedilmesi gerekir." }, { status: 409, headers: noStore });
  }
  if (report.prepared_by !== user.id && !canManageOrganization(user, context.organization)) {
    return NextResponse.json({ error: "Taslağı yalnız hazırlayan kişi veya firma yöneticisi silebilir." }, { status: 403, headers: noStore });
  }

  const [removed] = await db.batch([
    db.prepare("DELETE FROM hakedis_reports WHERE id = ? AND organization_id = ? AND status IN ('taslak', 'reddedildi') RETURNING id").bind(id, orgId),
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
  if (!removed.results?.length) return NextResponse.json({ error: "Hak ediş bu sırada değişti. Yenileyin." }, { status: 409, headers: noStore });

  return NextResponse.json({ ok: true }, { headers: noStore });
}
