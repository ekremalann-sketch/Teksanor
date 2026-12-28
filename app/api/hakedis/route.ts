import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, ensureSchema, getDb } from "@/lib/db";
import {
  HakedisValidationError,
  assertCurrency,
  assertInt,
  assertRetentionBps,
  assertTevkifatNum,
  assertVatRate,
  calculateHakedis,
  boqAmountCents,
  CONTRACT_STATUSES,
  listChanges,
  loadContract,
  measurementStatements,
  PARTY_ROLES,
  reportContractAmount,
  withEffectiveAmount,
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
import { contractActivity, draftEditors, hakedisCenterAction, readBoqValues } from "@/lib/hakedis-actions";
import { resolveReportKind } from "@/lib/hakedis-input";
import { CONTRACT_TYPES, counterparty, isPayer, TYPE_INFO, type ContractType } from "@/lib/hakedis-types";
import { todayTr } from "@/lib/format-tr";
import { buildListWorkbook, buildTemplateWorkbook } from "@/lib/hakedis-export";
import { cleanFilter, filterContracts, summarizeContract, type FilterBalance } from "@/lib/hakedis-filter";
import { IMPORT_KINDS, type ImportKind } from "@/lib/hakedis-import";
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
  const contractType = body.contractType === undefined ? current?.contract_type ?? null : choice(body.contractType, CONTRACT_TYPES, "yapim_birim", "Sözleşme türü");
  const forced = contractType && contractType in TYPE_INFO ? TYPE_INFO[contractType as ContractType].kind : undefined;
  const text = (value: unknown, fallback: string | null | undefined, limit: number) => (value === undefined ? fallback ?? null : cleanOptional(value, limit));
  return {
    contractType,
    partyRole: choice(body.partyRole, PARTY_ROLES, current?.party_role ?? "alacakli", "Taraf"),
    contractorTaxNo: text(body.contractorTaxNo, current?.contractor_tax_no, 40),
    parentContractId: text(body.parentContractId, current?.parent_contract_id, 80),
    endDate: body.endDate === undefined ? current?.end_date ?? null : body.endDate ? assertDate(body.endDate, "Bitiş tarihi") : null,
    employerType: choice(body.employerType, EMPLOYER_TYPES, current?.employer_type ?? "ozel", "İşveren türü"),
    contractKind: forced ?? choice(body.contractKind, CONTRACT_KINDS, current?.contract_kind ?? "birim_fiyat", "Ödeme biçimi"),
    advanceTotalCents: optionalInt(body.advanceTotalCents, current?.advance_total_cents ?? null, "Verilen avans"),
    paymentTermsDays: optionalInt(body.paymentTermsDays, current?.payment_terms_days ?? null, "Ödeme vadesi (gün)", 730),
    applyStampTax: flag(body.applyStampTax, current?.apply_stamp_tax ?? 0),
    applyWithholding: flag(body.applyWithholding, current?.apply_withholding ?? 0),
  };
}

/** Alt yüklenici sözleşmesinin bağlandığı ana sözleşme aynı firmanın ve işverenden alınan bir iş olmalıdır. */
async function assertParent(orgId: string, parentId: string | null, selfId: string | null) {
  if (!parentId) return;
  const parent = parentId === selfId ? null : await loadContract(orgId, parentId);
  if (!parent || parent.party_role === "odeyen") throw new HakedisValidationError("Bağlanacak ana sözleşme bulunamadı veya işverenden alınan bir iş değil.", 409);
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
  const params = new URL(request.url).searchParams;
  const contractIdFilter = params.get("contractId")?.trim() || null;
  // Liste ekranı pozları istemez; binlerce poz yalnız açılan sözleşmede okunur.
  const summary = params.get("summary") === "1";
  if (params.get("library") !== null) {
    const like = `%${params.get("library")!.trim().slice(0, 80).replace(/[%_\\]/g, "\\$&")}%`;
    const rows = await db.prepare("SELECT * FROM hakedis_library WHERE organization_id = ? AND (poz_no LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR section LIKE ? ESCAPE '\\') ORDER BY section, poz_no LIMIT 2000").bind(orgId, like, like, like).all();
    return NextResponse.json({ library: rows.results }, { headers: noStore });
  }

  const [contractsRes, boqRes, reportsRes, branding] = await Promise.all([
    db
      .prepare(`SELECT c.*,
          (SELECT COALESCE(SUM(k.amount_cents), 0) FROM hakedis_changes k WHERE k.contract_id = c.id AND k.organization_id = c.organization_id AND k.status = 'onaylandi') AS changes_cents,
          (SELECT COUNT(*) FROM hakedis_changes k WHERE k.contract_id = c.id AND k.status = 'bekliyor') AS pending_changes,
          (SELECT COUNT(*) FROM hakedis_boq_items b WHERE b.contract_id = c.id) AS boq_count
        FROM hakedis_contracts c WHERE c.organization_id = ? ORDER BY c.created_at DESC`)
      .bind(orgId)
      .all<HakedisContract>(),
    contractIdFilter
      ? db
          .prepare(
            `SELECT hakedis_boq_items.*, EXISTS (SELECT 1 FROM hakedis_measurements m JOIN hakedis_reports r ON r.id = m.report_id WHERE m.boq_item_id = hakedis_boq_items.id AND r.status IN ('onay_bekliyor', 'onaylandi') AND m.cumulative_qty_milli <> 0) AS locked,
              (SELECT COALESCE(SUM(m.current_qty_milli), 0) FROM hakedis_measurements m JOIN hakedis_reports r ON r.id = m.report_id WHERE m.boq_item_id = hakedis_boq_items.id AND r.status = 'onaylandi') AS approved_qty_milli
            FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ? ORDER BY sort_order ASC, poz_no ASC`,
          )
          .bind(orgId, contractIdFilter)
          .all<HakedisBoqItem>()
      : summary ? Promise.resolve({ results: [] as HakedisBoqItem[] }) : db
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

  contractsRes.results = contractsRes.results.map(withEffectiveAmount);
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
      contractAmountCents: contract ? reportContractAmount(contract, report) : 0,
      prevCumulativeCents: prevCents,
      // Eksi dönem (ihzarat mahsubu, kesin hak ediş düzeltmesi) eksi miktarla gösterilir.
      lines: [
        {
          boqItemId: "_summary",
          prevQtyMilli: 1000,
          currentQtyMilli: currCents < 0 ? -1000 : 1000,
          unitPriceCents: Math.abs(currCents),
          prevAmountCentsOverride: prevCents,
          allowNegative: true,
        },
      ],
      extraDeductionsCents: Number(report.extra_deductions_cents ?? 0),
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

  const file = (bytes: Uint8Array, name: string) => new Response(Buffer.from(bytes), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  const template = params.get("template");
  if (template) {
    if (!Object.hasOwn(IMPORT_KINDS, template)) return NextResponse.json({ error: "Şablon bulunamadı." }, { status: 404, headers: noStore });
    return file(await buildTemplateWorkbook(template as ImportKind, contractIdFilter ? boqRes.results : []), `${template}-sablonu.xlsx`);
  }

  const [templates, views, deductionTypes, balances, deductionTotals, activity, changes, overruns] = await Promise.all([
    db.prepare("SELECT id, name, kind, mapping_json FROM hakedis_import_templates WHERE organization_id = ? ORDER BY name").bind(orgId).all(),
    db.prepare("SELECT id, name, filter_json FROM hakedis_views WHERE organization_id = ? AND user_id = ? ORDER BY name").bind(orgId, user.id).all(),
    db.prepare("SELECT id, name, category, rate_mpct FROM hakedis_deduction_types WHERE organization_id = ? ORDER BY name").bind(orgId).all(),
    // Gecikme ve kalan tutar: alacaklı sözleşmede alacak, ödeyen sözleşmede borç kaydından.
    db.prepare(`SELECT 'alacak' AS side, contract_id, source_id, currency, amount_cents, paid_cents, due_date FROM receivables WHERE organization_id = ? AND contract_id IS NOT NULL
      UNION ALL SELECT 'borc', contract_id, source_id, currency, amount_cents, paid_cents, due_date FROM hakedis_payables WHERE organization_id = ?`).bind(orgId, orgId).all(),
    db.prepare(`SELECT d.name, d.category, c.currency, c.party_role, SUM(d.amount_cents) AS cents FROM hakedis_deductions d JOIN hakedis_reports r ON r.id = d.report_id JOIN hakedis_contracts c ON c.id = r.contract_id
      WHERE d.organization_id = ? AND r.status = 'onaylandi' GROUP BY d.name, d.category, c.currency, c.party_role`).bind(orgId).all(),
    contractIdFilter ? contractActivity(orgId, contractIdFilter) : null,
    contractIdFilter ? listChanges(orgId, contractIdFilter) : [],
    // Poz bazında aşım: onaylı toplam miktarı sözleşme miktarını geçen pozlar.
    db.prepare(`SELECT b.id, b.contract_id, b.poz_no, b.description, b.unit, b.contract_qty_milli, SUM(m.current_qty_milli) AS done_milli FROM hakedis_boq_items b
      JOIN hakedis_measurements m ON m.boq_item_id = b.id JOIN hakedis_reports r ON r.id = m.report_id AND r.status = 'onaylandi'
      WHERE b.organization_id = ? GROUP BY b.id HAVING done_milli > b.contract_qty_milli ORDER BY (done_milli * 1.0 / MAX(1, b.contract_qty_milli)) DESC LIMIT 20`).bind(orgId).all(),
  ]);

  if (params.get("export") === "liste") {
    let filter: unknown = {};
    try { filter = JSON.parse(params.get("filter") ?? "{}"); } catch { return NextResponse.json({ error: "Süzgeç okunamadı." }, { status: 400, headers: noStore }); }
    const rows = contractsRes.results.map((contract) => summarizeContract(contract, reports, balances.results as FilterBalance[], todayTr()));
    return file(await buildListWorkbook(filterContracts(rows, cleanFilter(filter)), branding.brand_color), "hak-edis-listesi.xlsx");
  }

  return NextResponse.json(
    {
      templates: templates.results, views: views.results, deductionTypes: deductionTypes.results, balances: balances.results, deductionTotals: deductionTotals.results,
      activity, changes, pozOverruns: overruns.results, today: todayTr(),
      organization: context.organization,
      user: { id: user.id, fullName: user.full_name, canDecide: ["owner", "company_admin", "ceo", "finance"].includes(access.profile) },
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
    const access = await getMemberAccess(user, context.organization);
    const handled = await hakedisCenterAction(action, body, { orgId, userId: user.id, fullName: user.full_name, profile: access.profile });
    if (handled) return NextResponse.json(handled, { status: 200, headers: noStore });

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
      if (terms.partyRole === "odeyen" && !contractorName) throw new HakedisValidationError("Ödeme yapılacak alt yüklenici veya tedarikçinin unvanını yazın.");
      await assertParent(orgId, terms.parentContractId, null);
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
        const values = readBoqValues({
          pozNo: item.pozNo ?? item.poz_no, description: item.description, unit: item.unit, section: item.section, lineKind: item.lineKind ?? item.line_kind,
          contractQtyMilli: item.contractQtyMilli ?? item.contract_qty_milli, unitPriceCents: item.unitPriceCents ?? item.unit_price_cents,
        }, `Keşif satırı #${idx + 1}`);
        return { ...values, id: createId("hkb"), sortOrder: idx + 1 };
      });

      const computedAmount = parsedItems.reduce(
        (sum, item) => sum + boqAmountCents({ ...item }),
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
              employer_type, contract_kind, advance_total_cents, payment_terms_days, apply_stamp_tax, apply_withholding,
              contract_type, party_role, contractor_tax_no, parent_contract_id, end_date, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?)`,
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
            terms.contractType, terms.partyRole, terms.contractorTaxNo, terms.parentContractId, terms.endDate,
            user.id,
          ),
        ...parsedItems.map((item) =>
          db
            .prepare(
              `INSERT INTO hakedis_boq_items
               (id, organization_id, contract_id, poz_no, description, unit, contract_qty_milli, unit_price_cents, sort_order, section, line_kind)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              item.id,
              orgId,
              contractId,
              item.poz_no,
              item.description,
              item.unit,
              item.contract_qty_milli,
              item.unit_price_cents,
              item.sortOrder,
              item.section,
              item.line_kind,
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

      const item = readBoqValues({
        pozNo: body.pozNo ?? body.poz_no, description: body.description, unit: body.unit, section: body.section, lineKind: body.lineKind,
        contractQtyMilli: body.contractQtyMilli ?? body.contract_qty_milli, unitPriceCents: body.unitPriceCents ?? body.unit_price_cents,
      }, "Poz");
      const maxOrder = await db
        .prepare("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM hakedis_boq_items WHERE organization_id = ? AND contract_id = ?")
        .bind(orgId, contractId)
        .first<{ max_order: number }>();

      const itemId = createId("hkb");
      await db.batch([
        db
          .prepare(
            `INSERT INTO hakedis_boq_items
             (id, organization_id, contract_id, poz_no, description, unit, contract_qty_milli, unit_price_cents, sort_order, section, line_kind)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(itemId, orgId, contractId, item.poz_no, item.description, item.unit, item.contract_qty_milli, item.unit_price_cents, Number(maxOrder?.max_order ?? 0) + 1, item.section, item.line_kind),
        db.prepare("UPDATE hakedis_contracts SET boq_version = boq_version + 1 WHERE id = ? AND organization_id = ?").bind(contractId, orgId),
        auditStatement(
          user.id,
          "create",
          "hakedis_boq_item",
          itemId,
          `Keşif pozu eklendi: ${item.poz_no} · ${item.description}`,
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
      const bump = db.prepare("UPDATE hakedis_contracts SET boq_version = boq_version + 1 WHERE id = ? AND organization_id = ?").bind(item.contract_id, orgId);
      const editors = db.prepare(`INSERT INTO hakedis_report_editors (report_id, organization_id, user_id)
        SELECT r.id, r.organization_id, ? FROM hakedis_reports r WHERE changes() > 0 AND r.organization_id = ? AND r.contract_id = ? AND r.status IN ('taslak', 'reddedildi')
        ON CONFLICT(report_id, user_id) DO UPDATE SET last_edited_at = CURRENT_TIMESTAMP`).bind(user.id, orgId, item.contract_id);
      if (action === "delete_boq_item") {
        const results = await db.batch([
          db.prepare(`DELETE FROM hakedis_boq_items WHERE id = ? AND organization_id = ? AND NOT ${inUse} RETURNING id`).bind(itemId, orgId),
          auditStatement(user.id, "delete", "hakedis_boq_item", itemId, `Keşif pozu silindi: ${item.poz_no} · ${item.description}`, orgId, true),
          editors,
          bump,
        ]);
        if (!results[0].results?.length) throw locked();
        return NextResponse.json({ ok: true }, { headers: noStore });
      }
      const next = readBoqValues(body, "Poz", { ...item, section: item.section ?? "", line_kind: item.line_kind ?? "birim" });
      const results = await db.batch([
        db.prepare(`UPDATE hakedis_boq_items SET poz_no = ?, description = ?, unit = ?, contract_qty_milli = ?, unit_price_cents = ?, section = ?, line_kind = ?
          WHERE id = ? AND organization_id = ? AND NOT ${inUse} RETURNING id`).bind(next.poz_no, next.description, next.unit, next.contract_qty_milli, next.unit_price_cents, next.section, next.line_kind, itemId, orgId),
        auditStatement(user.id, "update", "hakedis_boq_item", itemId,
          `Keşif pozu değişti: ${item.poz_no} → ${next.poz_no}; miktar ${formatMilli(item.contract_qty_milli)} → ${formatMilli(next.contract_qty_milli)}; birim fiyat ${formatCents(item.unit_price_cents)} → ${formatCents(next.unit_price_cents)}.`, orgId, true),
        editors,
        bump,
      ]);
      if (!results[0].results?.length) throw locked();
      return NextResponse.json({ ok: true }, { headers: noStore });
    }

    if (action === "update_contract") {
      const contractId = cleanStr(body.contractId, 80);
      const contract = await loadContract(orgId, contractId);
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);
      const terms = contractTerms(body, contract);
      const used = await approvedDeductions(orgId, contractId);
      if (terms.advanceTotalCents !== null && terms.advanceTotalCents < used.advanceCents) {
        throw new HakedisValidationError(`Avans tutarı, onaylı dönemlerde mahsup edilen ${formatCents(used.advanceCents, contract.currency)} tutarının altına inemez.`, 409);
      }
      const contractorName = body.contractorName === undefined ? contract.contractor_name : cleanOptional(body.contractorName, 180);
      if (terms.partyRole === "odeyen" && !contractorName) throw new HakedisValidationError("Ödeme yapılacak alt yüklenici veya tedarikçinin unvanını yazın.");
      if (terms.partyRole !== (contract.party_role ?? "alacakli") && await db.prepare("SELECT 1 AS ok FROM hakedis_reports WHERE organization_id = ? AND contract_id = ? LIMIT 1").bind(orgId, contractId).first()) {
        throw new HakedisValidationError("Hak ediş açılmış sözleşmede alacaklı/ödeyen taraf değiştirilemez.", 409);
      }
      await assertParent(orgId, terms.parentContractId, contractId);
      const status = body.status === undefined ? contract.status : CONTRACT_STATUSES.find((value) => value === body.status);
      if (!status) throw new HakedisValidationError("Sözleşme durumu geçersiz.");
      const base = Number(contract.base_amount_cents ?? contract.contract_amount_cents);
      const nextBase = body.contractAmountCents === undefined || body.contractAmountCents === null ? base : assertInt(body.contractAmountCents, "Sözleşme bedeli", { min: 0 });
      if (nextBase !== base) {
        // Bedel yalnız onaydaki veya onaylı dönem yokken düzeltilir; sonrasında değişiklik iş artışı/eksilişiyle yapılır.
        const results = await db.batch([
          db.prepare(`UPDATE hakedis_contracts SET contract_amount_cents = ?, boq_version = boq_version + 1 WHERE id = ? AND organization_id = ? AND contract_amount_cents = ?
            AND NOT EXISTS (SELECT 1 FROM hakedis_reports r WHERE r.contract_id = hakedis_contracts.id AND r.status IN ('onay_bekliyor', 'onaylandi')) RETURNING id`).bind(nextBase, contractId, orgId, base),
          auditStatement(user.id, "update", "hakedis_contract", contractId, `Sözleşme bedeli düzeltildi: ${formatCents(base, contract.currency)} → ${formatCents(nextBase, contract.currency)}`, orgId, true),
          ...draftEditors(orgId, contractId, user.id, "changes() > 0 AND ? <> ''", contractId),
        ]);
        if (!results[0].results?.length) throw new HakedisValidationError("Onaydaki veya onaylı hak edişi olan sözleşmenin bedeli değiştirilemez. Değişikliği iş artışı veya eksilişi olarak girin.", 409);
      }
      await db.batch([
        db.prepare("UPDATE hakedis_contracts SET contract_type = ?, party_role = ?, contractor_name = ?, contractor_tax_no = ?, parent_contract_id = ?, end_date = ?, status = ? WHERE id = ? AND organization_id = ?")
          .bind(terms.contractType, terms.partyRole, contractorName, terms.contractorTaxNo, terms.parentContractId, terms.endDate, status, contractId, orgId),
        db.prepare(`UPDATE hakedis_contracts SET employer_type = ?, contract_kind = ?, advance_total_cents = ?, payment_terms_days = ?,
          apply_stamp_tax = ?, apply_withholding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ?`)
          .bind(terms.employerType, terms.contractKind, terms.advanceTotalCents, terms.paymentTermsDays, terms.applyStampTax, terms.applyWithholding, contractId, orgId),
        auditStatement(user.id, "update", "hakedis_contract", contractId, `Sözleşme koşulları güncellendi: ${contract.contract_no}`, orgId, true),
      ]);
      return NextResponse.json({ ok: true }, { headers: noStore });
    }

    if (action === "release_retention") {
      const contractId = cleanStr(body.contractId, 80);
      const contract = await loadContract(orgId, contractId);
      if (!contract) throw new HakedisValidationError("Sözleşme bulunamadı.", 404);
      const amount = assertInt(body.amountCents, "İade tutarı", { min: 1 });
      const dueDate = body.dueDate ? assertDate(body.dueDate, "Vade") : null;
      const note = cleanStr(body.note, 200);
      if (!isMeaningfulNote(note)) throw new HakedisValidationError("Teminat iadesinin dayanağını en az 10 karakterle yazın (ör. geçici kabul tutanağı tarihi).");
      const held = (await approvedDeductions(orgId, contractId)).retentionCents;
      const payer = isPayer(contract), ledger = payer ? "hakedis_payables" : "receivables";
      const id = createId(payer ? "hkp" : "rcv");
      const results = await db.batch([
        db.prepare(`INSERT INTO ${ledger} (id, organization_id, source_type, source_id, contract_id, ${payer ? "creditor_name" : "debtor_name"}, description, currency, amount_cents, due_date, created_by)
          SELECT ?, ?, 'hakedis_teminat', ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM ${ledger} WHERE organization_id = ? AND contract_id = ? AND source_type = 'hakedis_teminat') + ? <= ? RETURNING id`)
          .bind(id, orgId, id, contractId, counterparty(contract), `${contract.contract_no} · Teminat iadesi: ${safeNote(note)}`, contract.currency, amount, dueDate, user.id, orgId, contractId, amount, held),
        auditStatement(user.id, "create", payer ? "hakedis_payable" : "receivable", id, `${contract.contract_no} teminat iadesi ${payer ? "borcu" : "alacağı"}: ${formatCents(amount, contract.currency)}. ${safeNote(note)}`, orgId, true),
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
      const contract = await loadContract(orgId, contractId);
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

      const reportKind = await resolveReportKind(orgId, contractId, body.reportKind ?? "ara");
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
          currentQtyMilli: assertInt(row.currentQtyMilli ?? row.current_qty_milli ?? 0, "Bu dönem miktarı", { min: -MAX_QTY_MILLI, max: MAX_QTY_MILLI }),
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
            lineKind: item.line_kind,
            allowNegative: reportKind === "kesin" || item.line_kind === "ihzarat",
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
              vat_rate, tevkifat_num, notes, stamp_rate_mpct, withholding_rate_mpct, tax_source, overrun_reason, report_kind, prepared_by)
             VALUES (?, ?, ?, ?, ?, ?, 'taslak', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            reportKind,
            user.id,
          ),
        ...measurementStatements(orgId, reportId, calc.lines.map((line) => ({ ...line, note: inputMap.get(line.boqItemId)?.note ?? null }))),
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
