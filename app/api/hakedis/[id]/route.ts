import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, ensureSchema, getDb } from "@/lib/db";
import {
  HakedisValidationError,
  assertInt,
  assertRetentionBps,
  assertTevkifatNum,
  assertVatRate,
  deductionStatements,
  loadContract,
  measurementStatements,
  recalculateReport,
  takeoffStatements,
  formatCents,
  loadHakedisReportBundle,
  overrunLabel,
  MAX_QTY_MILLI,
  assertPeriod,
  assertRateMpct,
  type HakedisContract,
  type HakedisReport,
} from "@/lib/hakedis";
import { readDeductions, readPriceDiff, readTakeoffs, resolveReportKind } from "@/lib/hakedis-input";
import { counterparty, isPayer } from "@/lib/hakedis-types";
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
/** Poz, fiyat veya sözleşme bedeli hesapla yazma arasında değiştiyse hak ediş eski tutarla onaya gitmez. */
const BOQ_VERSION = "(SELECT boq_version FROM hakedis_contracts WHERE id = ? AND organization_id = ?)";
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
    const contract = await loadContract(orgId, report.contract_id);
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
      const fresh = await recalculateReport(orgId, report, contract);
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
                 price_diff_cents = ?, extra_deductions_cents = ?, decided_by = NULL, decision_note = NULL, decided_at = NULL, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'taslak' AND version = ? AND ${APPROVED_COUNT} = ? AND ${BOQ_VERSION} = ? RETURNING id`)
          .bind(user.id, fresh.overruns.length ? reason : null, fresh.priceDiffCents, fresh.extraDeductionsCents, token, id, orgId, report.version, orgId, contract.id, id, fresh.prior.approvedCount, contract.id, orgId, Number(contract.boq_version ?? 0)),
        auditStatement(user.id, "submit", "hakedis_report", id,
          fresh.overruns.length
            ? `${name} sözleşme aşımı gerekçesiyle onaya gönderildi (${fresh.overruns.map(overrunLabel).join(", ")}). Gerekçe: ${safeNote(reason)}`
            : `${name} onaya gönderildi.`, orgId, true),
        ...measurementStatements(orgId, id, fresh.lines, written),
        ...deductionStatements(orgId, id, fresh.deductions, written),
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
      const fresh = await recalculateReport(orgId, report, contract);
      if (fresh.stale) {
        // Onaylayan, gördüğünden farklı bir tutarı onaylamış olmasın: güncel hesap yazılır, onay yeniden istenir.
        await db.batch([
          db.prepare("UPDATE hakedis_reports SET price_diff_cents = ?, extra_deductions_cents = ?, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor' AND version = ?").bind(fresh.priceDiffCents, fresh.extraDeductionsCents, token, id, orgId, report.version),
          auditStatement(user.id, "recalculate", "hakedis_report", id, `${name}: önceki onaylı miktarlar değiştiği için yeniden hesaplandı.`, orgId, true),
          ...measurementStatements(orgId, id, fresh.lines, written),
          ...deductionStatements(orgId, id, fresh.deductions, written),
        ]);
        throw new HakedisValidationError("Önceki onaylı miktarlar değişti; hak ediş yeniden hesaplandı. Güncel tutarları inceleyip yeniden karar verin.", 409, "PREVIOUS_CHANGED", fresh.overruns);
      }
      if (fresh.overruns.length && body.overrunApproved !== true) {
        throw new HakedisValidationError("Bu hak edişte sözleşme aşımı var. Onaylamak için aşımı inceleyip aşım onayını ayrıca vermeniz gerekir.", 409, "CONTRACT_QTY_OVERRUN", fresh.overruns);
      }
      assertAdvanceLimit(contract, fresh.prior.approvedAdvanceCents, Number(report.advance_deduction_cents));
      const net = fresh.totals.netPayableCents;
      // Net eksiyse para ters yönde akar: alacaklıysak karşı tarafa borçlanır, ödeyensek ondan alacaklı oluruz.
      const refund = net < 0, amount = Math.abs(net);
      if (refund && body.negativeNetApproved !== true) {
        throw new HakedisValidationError(`Bu hak edişin net tutarı eksi: ${formatCents(amount, contract.currency)} iade edilecek. Onaylamak için iade tutarını ayrıca onaylamanız gerekir.`, 409, "NEGATIVE_NET");
      }
      const terms = contract.payment_terms_days;
      const payer = isPayer(contract) !== refund, party = counterparty(contract), entry = payer ? "borç" : "alacak", label = refund ? `${name} iadesi` : name;
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_reports
             SET status = 'onaylandi', contract_amount_snapshot = ?, decided_by = ?, decision_note = ?, decided_at = CURRENT_TIMESTAMP,
                 overrun_approved_by = ?, overrun_approved_at = CASE WHEN ? THEN CURRENT_TIMESTAMP END,
                 edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND organization_id = ? AND status = 'onay_bekliyor' AND version = ? AND ${APPROVED_COUNT} = ? AND ${BOQ_VERSION} = ? RETURNING id`)
          .bind(contract.contract_amount_cents, user.id, decisionNote, fresh.overruns.length ? user.id : null, fresh.overruns.length ? 1 : 0, token, id, orgId, report.version, orgId, contract.id, id, fresh.prior.approvedCount, contract.id, orgId, Number(contract.boq_version ?? 0)),
        auditStatement(user.id, "approve", "hakedis_report", id,
          `${name} onaylandı ve kilitlendi.${fresh.overruns.length ? ` Sözleşme aşımı onaylandı (${fresh.overruns.map(overrunLabel).join(", ")}).` : ""}${decisionNote ? ` Not: ${decisionNote}` : ""}`, orgId, true),
        ...(report.report_kind === "kesin" ? [db.prepare(`UPDATE hakedis_contracts SET status = 'tamamlandi', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND ${written.sql}`).bind(contract.id, orgId, ...written.values)] : []),
        ...(amount > 0 ? [
          db.prepare(`INSERT INTO ${payer ? "hakedis_payables" : "receivables"} (id, organization_id, source_type, source_id, contract_id, ${payer ? "creditor_name" : "debtor_name"}, description, currency, amount_cents, due_date, created_by)
            SELECT ?, ?, 'hakedis', ?, ?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE date('now', '+3 hours', '+' || ? || ' days') END, ? WHERE ${written.sql}
            ON CONFLICT(organization_id, source_type, source_id) DO NOTHING`)
            .bind(createId(payer ? "hkp" : "rcv"), orgId, id, contract.id, party, `${contract.contract_no} · ${label}`, contract.currency, amount, terms, terms ?? 0, user.id, ...written.values),
          auditStatement(user.id, "create", payer ? "hakedis_payable" : "receivable", id, `${label} için ${formatCents(amount, contract.currency)} ${entry} kaydı açıldı.`, orgId, true),
        ] : []),
        ...notificationStatements(informed, { organizationId: orgId, type: "success", entityType: "hakedis_report", entityId: id, title: `${name} onaylandı`, body: `${contract.contract_no} · Onaylayan: ${user.full_name}.` }, written),
        ...(amount > 0 ? notificationStatements(await usersWithProfiles(orgId, ["finance"], [user.id, ...informed]), { organizationId: orgId, type: "info", entityType: payer ? "hakedis_report" : "receivable", entityId: id, title: `Yeni ${entry}: ${party}`, body: `${contract.contract_no} · ${label}: ${formatCents(amount, contract.currency)}` }, written) : []),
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
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: -MAX_QTY_MILLI, max: MAX_QTY_MILLI }),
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
      report_kind: await resolveReportKind(orgId, contract.id, body.reportKind ?? report.report_kind ?? "ara", report),
    };
    // Elle fiyat farkı yazılırsa hesap tablosu bırakılır; tablo gelirse tutar ondan hesaplanır.
    if (body.priceDiff !== undefined) next.price_diff_json = body.priceDiff === null ? null : JSON.stringify(readPriceDiff(body.priceDiff));
    else if (body.priceDiffCents !== undefined && Number(body.priceDiffCents) !== Number(report.price_diff_cents)) next.price_diff_json = null;
    next.tax_source = await taxSourceText(orgId, periodEnd, stampRate, withholdingRate);
    const fresh = await recalculateReport(orgId, next, contract, {
      quantities: inputMap,
      takeoffs: body.takeoffs === undefined ? undefined : readTakeoffs(body.takeoffs),
      deductions: body.deductions === undefined ? undefined : readDeductions(body.deductions),
    });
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
               report_kind = ?, price_diff_json = ?, extra_deductions_cents = ?,
               notes = ?, edit_token = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND organization_id = ? AND status IN ('taslak', 'reddedildi') AND version = ? RETURNING id`)
        .bind(next.period_start, next.period_end, fresh.priceDiffCents, next.advance_deduction_cents, next.retention_bps, next.penalty_deduction_cents,
          next.vat_rate, next.tevkifat_num, next.stamp_rate_mpct, next.withholding_rate_mpct, next.tax_source, fresh.overruns.length ? reason : null,
          next.report_kind, next.price_diff_json ?? null, fresh.extraDeductionsCents, next.notes, token, id, orgId, report.version),
      auditStatement(user.id, "update", "hakedis_report", id,
        fresh.overruns.length
          ? `${name} sözleşme aşımı gerekçesiyle güncellendi (${fresh.overruns.map(overrunLabel).join(", ")}). Gerekçe: ${safeNote(reason)}`
          : `${name} metraj ve kesinti değerleri güncellendi.`, orgId, true),
      db.prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id) SELECT ?, ?, ? WHERE ${written.sql}
        ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(id, orgId, user.id, ...written.values),
      ...measurementStatements(orgId, id, fresh.lines, written),
      ...(body.takeoffs === undefined ? [] : takeoffStatements(orgId, id, fresh.takeoffs, written)),
      ...deductionStatements(orgId, id, fresh.deductions, written),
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
