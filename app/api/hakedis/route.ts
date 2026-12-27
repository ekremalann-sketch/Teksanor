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
  CONTRACT_KINDS,
  EMPLOYER_TYPES,
  MAX_QTY_MILLI,
  approvedDeductions,
  assertDate,
  assertPeriod,
  assertRateMpct,
  findOverruns,
  formatCents,
  formatMilli,
  formatRateMpct,
  getPriorApprovedQuantities,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisReport,
  type TevkifatNum,
  type VatRate,
} from "@/lib/hakedis";
import { getOrganizationBranding } from "@/lib/org-branding";
import { rejectCrossSiteMutation } from "@/lib/security";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";
import { getMemberAccess } from "@/lib/access";
import { isMeaningfulNote, safeNote } from "@/lib/notes";
import { TAX_KINDS, TAX_LABELS, listTaxSettings, taxSettingOn, taxSourceText } from "@/lib/tax-settings";

const noStore = { "Cache-Control": "no-store" };

function cleanStr(value: unknown, limit: number): string {
  return String(value ?? "").trim().slice(0, limit);
}

function cleanOptional(value: unknown, limit: number): string | null {
  const s = cleanStr(value, limit);
  return s || null;
}

/** Sözleşme koşulları: gönderilmeyen alan sözleşmedeki değerini korur. */
function contractTerms(body: Record<string, unknown>, current: HakedisContract | null) {
  const choice = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, label: string): T => {
    if (value === undefined || value === null || value === "") return fallback;
    const found = allowed.find((item) => item === value);
    if (!found) throw new HakedisValidationError(`${label} geçersiz.`);
    return found;
  };
  const optionalInt = (value: unknown, fallback: number | null, label: string, max?: number) =>
    value === undefined ? fallback : value === null || value === "" ? null : assertInt(value, label, { min: 0, max });
  const flag = (value: unknown, fallback: number) => (value === undefined ? fallback : value === true || value === 1 || value === "on" ? 1 : 0);
  return {
    employerType: choice(body.employerType, EMPLOYER_TYPES, current?.employer_type ?? "ozel", "İşveren türü"),
    contractKind: choice(body.contractKind, CONTRACT_KINDS, current?.contract_kind ?? "birim_fiyat", "Sözleşme türü"),
    advanceTotalCents: optionalInt(body.advanceTotalCents, current?.advance_total_cents ?? null, "Verilen avans"),
    paymentTermsDays: optionalInt(body.paymentTermsDays, current?.payment_terms_days ?? null, "Ödeme vadesi (gün)", 730),
    applyStampTax: flag(body.applyStampTax, current?.apply_stamp_tax ?? 0),
    applyWithholding: flag(body.applyWithholding, current?.apply_withholding ?? 0),
  };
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
  const access = await getMemberAccess(user, context.organization);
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
      stampRateMpct: Number(report.stamp_rate_mpct),
      withholdingRateMpct: Number(report.withholding_rate_mpct),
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
      taxSettings: await listTaxSettings(orgId),
      canEdit: !context.organization.view_as && access.editModules.includes("payments"),
      canManage: canManageOrganization(user, context.organization) && !context.organization.view_as,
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
      const duplicateContract = await db
        .prepare("SELECT id FROM hakedis_contracts WHERE organization_id = ? AND LOWER(TRIM(contract_no)) = LOWER(TRIM(?)) LIMIT 1")
        .bind(orgId, contractNo)
        .first<{ id: string }>();
      if (duplicateContract) {
        throw new HakedisValidationError(`"${contractNo}" sözleşme numarası bu firmada zaten kayıtlı.`, 409);
      }

      const employerTaxNo = cleanOptional(body.employerTaxNo ?? body.employer_tax_no, 40);
      const contractorName = cleanOptional(body.contractorName ?? body.contractor_name, 180);
      const rawContractDate = cleanOptional(body.contractDate ?? body.contract_date, 20);
      const contractDate = rawContractDate ? assertDate(rawContractDate, "Sözleşme tarihi") : null;
      const terms = contractTerms(body, null);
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
        const contractQtyMilli = assertInt(item.contractQtyMilli ?? item.contract_qty_milli ?? 0, "Sözleşme miktarı", { min: 0, max: MAX_QTY_MILLI });
        const unitPriceCents = assertInt(item.unitPriceCents ?? item.unit_price_cents ?? 0, "Birim fiyat", { min: 0 });
        computeLineAmountCents(contractQtyMilli, unitPriceCents);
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
              employer_type, contract_kind, advance_total_cents, payment_terms_days, apply_stamp_tax, apply_withholding, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?)`,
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
            terms.employerType, terms.contractKind, terms.advanceTotalCents, terms.paymentTermsDays, terms.applyStampTax, terms.applyWithholding,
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
      const contractQtyMilli = assertInt(body.contractQtyMilli ?? body.contract_qty_milli ?? 0, "Sözleşme miktarı", { min: 0, max: MAX_QTY_MILLI });
      const unitPriceCents = assertInt(body.unitPriceCents ?? body.unit_price_cents ?? 0, "Birim fiyat", { min: 0 });
      computeLineAmountCents(contractQtyMilli, unitPriceCents);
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

    if (action === "update_boq_item" || action === "delete_boq_item") {
      const itemId = cleanStr(body.id ?? body.boqItemId, 80);
      const item = await db.prepare("SELECT * FROM hakedis_boq_items WHERE id = ? AND organization_id = ?").bind(itemId, orgId).first<HakedisBoqItem>();
      if (!item) throw new HakedisValidationError("Poz bulunamadı.", 404);
      // Onaya gönderilmiş veya onaylanmış bir dönemde kullanılan poz, geçmiş belgeyi değiştireceği için sabittir.
      const inUse = `EXISTS (SELECT 1 FROM hakedis_measurements m JOIN hakedis_reports r ON r.id = m.report_id
        WHERE m.boq_item_id = hakedis_boq_items.id AND r.status IN ('onay_bekliyor', 'onaylandi') AND m.cumulative_qty_milli > 0)`;
      const locked = () => new HakedisValidationError("Bu poz onaydaki veya onaylanmış bir hak edişte kullanılmış; değiştirilemez ve silinemez. İlave iş için yeni poz ekleyin.", 409);
      // Fiyatı değiştiren kişi, etkilenen taslakların düzenleyeni sayılır ve onları onaylayamaz.
      const editors = db.prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id)
        SELECT r.id, r.organization_id, ? FROM hakedis_reports r WHERE changes() > 0 AND r.organization_id = ? AND r.contract_id = ? AND r.status IN ('taslak', 'reddedildi')
        ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(user.id, orgId, item.contract_id);
      if (action === "delete_boq_item") {
        const results = await db.batch([
          db.prepare(`DELETE FROM hakedis_boq_items WHERE id = ? AND organization_id = ? AND NOT ${inUse} RETURNING id`).bind(itemId, orgId),
          auditStatement(user.id, "delete", "hakedis_boq_item", itemId, `Keşif pozu silindi: ${item.poz_no} · ${item.description}`, orgId, true),
          editors,
        ]);
        if (!results[0].results?.length) throw locked();
        return NextResponse.json({ ok: true }, { headers: noStore });
      }
      const pozNo = cleanStr(body.pozNo ?? item.poz_no, 60);
      const description = cleanStr(body.description ?? item.description, 240);
      if (!pozNo || !description) throw new HakedisValidationError("Poz numarası ve iş kalemi tanımı zorunludur.");
      const unit = assertUnit(body.unit ?? item.unit);
      const contractQtyMilli = assertInt(body.contractQtyMilli ?? item.contract_qty_milli, "Sözleşme miktarı", { min: 0, max: MAX_QTY_MILLI });
      const unitPriceCents = assertInt(body.unitPriceCents ?? item.unit_price_cents, "Birim fiyat", { min: 0 });
      computeLineAmountCents(contractQtyMilli, unitPriceCents);
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_boq_items SET poz_no = ?, description = ?, unit = ?, contract_qty_milli = ?, unit_price_cents = ?
          WHERE id = ? AND organization_id = ? AND NOT ${inUse} RETURNING id`).bind(pozNo, description, unit, contractQtyMilli, unitPriceCents, itemId, orgId),
        auditStatement(user.id, "update", "hakedis_boq_item", itemId,
          `Keşif pozu değişti: ${item.poz_no} → ${pozNo}; miktar ${formatMilli(item.contract_qty_milli)} → ${formatMilli(contractQtyMilli)}; birim fiyat ${formatCents(item.unit_price_cents)} → ${formatCents(unitPriceCents)}.`, orgId, true),
        editors,
      ]);
      if (!results[0].results?.length) throw locked();
      return NextResponse.json({ ok: true }, { headers: noStore });
    }

    if (action === "update_contract") {
      const contractId = cleanStr(body.contractId, 80);
      const contract = await db.prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?").bind(contractId, orgId).first<HakedisContract>();
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);
      const terms = contractTerms(body, contract);
      const used = await approvedDeductions(orgId, contractId);
      if (terms.advanceTotalCents !== null && terms.advanceTotalCents < used.advanceCents) {
        throw new HakedisValidationError(`Avans tutarı, onaylı dönemlerde mahsup edilen ${formatCents(used.advanceCents, contract.currency)} tutarının altına inemez.`, 409);
      }
      await db.batch([
        db.prepare(`UPDATE hakedis_contracts SET employer_type = ?, contract_kind = ?, advance_total_cents = ?, payment_terms_days = ?,
          apply_stamp_tax = ?, apply_withholding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ?`)
          .bind(terms.employerType, terms.contractKind, terms.advanceTotalCents, terms.paymentTermsDays, terms.applyStampTax, terms.applyWithholding, contractId, orgId),
        auditStatement(user.id, "update", "hakedis_contract", contractId, `Sözleşme koşulları güncellendi: ${contract.contract_no}`, orgId, true),
      ]);
      return NextResponse.json({ ok: true }, { headers: noStore });
    }

    if (action === "release_retention") {
      const contractId = cleanStr(body.contractId, 80);
      const contract = await db.prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?").bind(contractId, orgId).first<HakedisContract>();
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);
      const amount = assertInt(body.amountCents, "İade tutarı", { min: 1 });
      const dueDate = body.dueDate ? assertDate(body.dueDate, "Vade") : null;
      const note = cleanStr(body.note, 200);
      if (!isMeaningfulNote(note)) throw new HakedisValidationError("Teminat iadesinin dayanağını en az 10 karakterle yazın (ör. geçici kabul tutanağı tarihi).");
      const held = (await approvedDeductions(orgId, contractId)).retentionCents;
      const id = createId("rcv");
      const results = await db.batch([
        db.prepare(`INSERT INTO receivables (id, organization_id, source_type, source_id, contract_id, debtor_name, description, currency, amount_cents, due_date, created_by)
          SELECT ?, ?, 'hakedis_teminat', ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM receivables WHERE organization_id = ? AND contract_id = ? AND source_type = 'hakedis_teminat') + ? <= ? RETURNING id`)
          .bind(id, orgId, id, contractId, contract.employer_name, `${contract.contract_no} · Teminat iadesi: ${safeNote(note)}`, contract.currency, amount, dueDate, user.id, orgId, contractId, amount, held),
        auditStatement(user.id, "create", "receivable", id, `${contract.contract_no} teminat iadesi alacağı: ${formatCents(amount, contract.currency)}. ${safeNote(note)}`, orgId, true),
      ]);
      if (!results[0].results?.length) throw new HakedisValidationError("İade tutarı, kesilen teminat bakiyesini aşamaz.", 409);
      return NextResponse.json({ ok: true, id }, { status: 201, headers: noStore });
    }

    if (action === "save_tax_setting" || action === "delete_tax_setting") {
      const kind = TAX_KINDS.find((value) => value === body.kind);
      if (!kind) throw new HakedisValidationError("Geçersiz vergi ayarı.");
      const effectiveFrom = assertDate(body.effectiveFrom, "Geçerlilik tarihi");
      if (action === "delete_tax_setting") {
        await db.batch([
          db.prepare("DELETE FROM tax_settings WHERE organization_id = ? AND kind = ? AND effective_from = ?").bind(orgId, kind, effectiveFrom),
          auditStatement(user.id, "delete", "tax_setting", kind, `${TAX_LABELS[kind]} ayarı silindi (geçerlilik ${effectiveFrom}).`, orgId, true),
        ]);
        return NextResponse.json({ ok: true }, { headers: noStore });
      }
      const value = kind === "tevkifat_alt_sinir" ? assertInt(body.value, "Alt sınır", { min: 1 }) : assertRateMpct(body.value, "Oran");
      const source = cleanStr(body.source, 300);
      if (source.length < 5) throw new HakedisValidationError("Kaynağı yazın (ör. Resmî Gazete tarihi ve sayısı veya mali müşavir görüşü).");
      await db.batch([
        db.prepare(`INSERT INTO tax_settings (organization_id, kind, effective_from, value, source, updated_by) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(organization_id, kind, effective_from) DO UPDATE SET value = excluded.value, source = excluded.source, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
          .bind(orgId, kind, effectiveFrom, value, source, user.id),
        auditStatement(user.id, "update", "tax_setting", kind, `${TAX_LABELS[kind]}: ${kind === "tevkifat_alt_sinir" ? formatCents(value) : formatRateMpct(value)}, geçerlilik ${effectiveFrom}, kaynak: ${source}`, orgId, true),
      ]);
      return NextResponse.json({ ok: true }, { headers: noStore });
    }

    if (action === "create_report") {
      const contractId = cleanStr(body.contractId ?? body.contract_id, 80);
      const contract = await db
        .prepare("SELECT * FROM hakedis_contracts WHERE id = ? AND organization_id = ?")
        .bind(contractId, orgId)
        .first<HakedisContract>();
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);
      if (contract.status !== "aktif") throw new HakedisValidationError("Yalnız aktif sözleşmeye hak ediş açılabilir.", 409);
      const { periodStart, periodEnd } = assertPeriod(body.periodStart ?? body.period_start, body.periodEnd ?? body.period_end);

      const existingNos = (
        await db
          .prepare("SELECT hakedis_no FROM hakedis_reports WHERE organization_id = ? AND contract_id = ? ORDER BY hakedis_no ASC")
          .bind(orgId, contractId)
          .all<{ hakedis_no: number }>()
      ).results;
      const usedNos = new Set(existingNos.map((r) => Number(r.hakedis_no)));
      let hakedisNo = 1;
      while (usedNos.has(hakedisNo)) hakedisNo += 1;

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

      const prior = await getPriorApprovedQuantities(orgId, contractId, "");
      const inputLines = Array.isArray(body.measurements)
        ? (body.measurements as Array<Record<string, unknown>>)
        : [];
      const inputMap = new Map<string, { currentQtyMilli: number; note: string | null }>();
      for (const row of inputLines) {
        const boqItemId = cleanStr(row.boqItemId ?? row.boq_item_id, 80);
        if (!boqItemId) continue;
        inputMap.set(boqItemId, {
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: 0, max: MAX_QTY_MILLI }),
          note: cleanOptional(row.note, 300),
        });
      }

      // Oran yalnız sözleşmede açılmışsa ve firma o gün için ayar girmişse gelir; aksi hâlde 0 kalır.
      const stamp = contract.apply_stamp_tax ? await taxSettingOn(orgId, "damga", periodEnd) : null;
      const withholding = contract.apply_withholding ? await taxSettingOn(orgId, "stopaj", periodEnd) : null;
      const stampRateMpct = stamp?.value ?? 0;
      const withholdingRateMpct = withholding?.value ?? 0;
      const calc = calculateHakedis({
        stampRateMpct,
        withholdingRateMpct,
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

      const boqById = new Map(boqItems.map((item) => [item.id, item]));
      const overruns = findOverruns({
        items: calc.lines.map((line) => ({
          boqItemId: line.boqItemId, pozNo: boqById.get(line.boqItemId)!.poz_no, description: boqById.get(line.boqItemId)!.description,
          contractQtyMilli: Number(boqById.get(line.boqItemId)!.contract_qty_milli), cumulativeQtyMilli: line.cumulativeQtyMilli, currentQtyMilli: line.currentQtyMilli,
        })),
        contractAmountCents: Number(contract.contract_amount_cents), cumulativeGrossCents: calc.cumulativeGrossCents, priceDiffCents,
      });
      const overrunReason = cleanStr(body.overrunReason, 500);
      if (overruns.length && (body.overrunApproved !== true || !isMeaningfulNote(overrunReason))) {
        throw new HakedisValidationError("Girilen miktarlar sözleşmeyi aşıyor. Aşımı işaretleyip en az 10 karakterlik gerekçe yazın.", 409, "CONTRACT_QTY_OVERRUN", overruns);
      }
      if (contract.advance_total_cents !== null && advanceDeductionCents > Number(contract.advance_total_cents) - prior.approvedAdvanceCents) {
        throw new HakedisValidationError("Avans mahsubu kalan avansı aşıyor.", 409, "ADVANCE_EXCEEDED");
      }

      const reportId = createId("hkr");
      const statements = [
        db
          .prepare(
            `INSERT INTO hakedis_reports
             (id, organization_id, contract_id, hakedis_no, period_start, period_end, status,
              price_diff_cents, advance_deduction_cents, retention_bps, penalty_deduction_cents,
              vat_rate, tevkifat_num, notes, stamp_rate_mpct, withholding_rate_mpct, tax_source, overrun_reason, prepared_by)
             VALUES (?, ?, ?, ?, ?, ?, 'taslak', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            stampRateMpct,
            withholdingRateMpct,
            await taxSourceText(orgId, periodEnd, stampRateMpct, withholdingRateMpct),
            overruns.length ? overrunReason : null,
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
      return NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(Array.isArray(error.details) ? { overruns: error.details } : {}) }, { status: error.status, headers: noStore });
    }
    if (/UNIQUE/i.test(String(error))) return NextResponse.json({ error: "Aynı anda başka bir dönem açıldı. Yenileyip tekrar deneyin." }, { status: 409, headers: noStore });
    return NextResponse.json({ error: "Hak ediş işlemi tamamlanamadı." }, { status: 500, headers: noStore });
  }
}
