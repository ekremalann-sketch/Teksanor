import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, ensureSchema, getDb } from "@/lib/db";
import { isMeaningfulNote, maskIban, safeNote } from "@/lib/notes";
import { notificationStatements, usersWithProfiles } from "@/lib/notify";
import { BrandingValidationError, normalizeIban, validateBrandColor } from "@/lib/org-branding";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";
import { rejectCrossSiteMutation } from "@/lib/security";

const fields = [
  ["legalName", "legal_name"], ["taxOffice", "tax_office"], ["taxNumber", "tax_number"], ["mersisNumber", "mersis_number"],
  ["tradeRegistryNumber", "trade_registry_number"], ["sector", "sector"], ["phone", "phone"], ["email", "email"],
  ["website", "website"], ["address", "address"], ["about", "about"],
] as const;

function clean(value: unknown, limit: number) {
  return String(value ?? "").trim().slice(0, limit) || null;
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  let context;
  try { context = await requireOrganization(request, user); }
  catch { return NextResponse.json({ error: "Çalışma alanına erişim reddedildi." }, { status: 403 }); }
  if (!canManageOrganization(user, context.organization)) return NextResponse.json({ error: "Firma bilgilerini yalnızca firma yetkilisi değiştirebilir." }, { status: 403 });

  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; }
  catch { return NextResponse.json({ error: "Geçersiz istek." }, { status: 400 }); }
  await ensureSchema();
  const db = getDb();
  const organizationId = context.organization.id;
  const existing = await db.prepare("SELECT * FROM organization_profiles WHERE organization_id = ?").bind(organizationId).first<Record<string, string | null>>();
  // Gönderilmeyen alan olduğu gibi kalır; alanı boşaltmak için boş değer açıkça gönderilir.
  const pick = (key: string, column: string, limit: number) => (body[key] === undefined ? existing?.[column] ?? null : clean(body[key], limit));
  const values = fields.map(([key, column]) => pick(key, column, key === "about" || key === "address" ? 1000 : 180));
  const email = values[7];
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "Geçerli bir e-posta adresi girin." }, { status: 400 });

  let brandColor: string | null;
  let iban: string | null;
  const previousIban = existing?.iban ? existing.iban.replace(/\s+/g, "").toUpperCase() : null;
  try {
    brandColor = body.brandColor === undefined ? existing?.brand_color ?? null : validateBrandColor(body.brandColor);
    iban = body.iban === undefined ? previousIban : normalizeIban(body.iban);
  } catch (error) {
    if (error instanceof BrandingValidationError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Geçersiz kurumsal profil bilgisi." }, { status: 400 });
  }
  const signatoryName = pick("signatoryName", "signatory_name", 140);
  const signatoryTitle = pick("signatoryTitle", "signatory_title", 140);
  const previousBank = existing?.bank_name ?? null;
  const bankName = pick("bankName", "bank_name", 140);
  const note = clean(body.ibanConfirmationNote, 300);

  // Banka hesabı (IBAN veya banka adı) değişikliği. Kayıtlı bir IBAN varken değiştirme ve silme ikinci bir
  // firma yöneticisinin onayını bekler; ilk kez tanımlama hemen geçerli olur. Her durumda yöneticiler bilgilendirilir.
  const bankChanged = iban !== previousIban || (Boolean(previousIban) && bankName !== previousBank);
  if (bankChanged && !isMeaningfulNote(note)) {
    return NextResponse.json(
      { error: "Banka hesabı (IBAN) değişikliği için en az 10 karakterlik, anlaşılır bir doğrulama notu (ör. yetkili telefon teyidi) zorunludur." },
      { status: 400 },
    );
  }
  const needsApproval = bankChanged && Boolean(previousIban);
  if (needsApproval && await db.prepare("SELECT 1 FROM iban_change_requests WHERE organization_id = ? AND status = 'bekliyor'").bind(organizationId).first()) {
    return NextResponse.json({ error: "Onay bekleyen bir IBAN değişikliği zaten var. Önce o istek sonuçlandırılmalı." }, { status: 409 });
  }
  const auditNote = note ? safeNote(note) : "";
  const signatoryChanged = Boolean(existing) && (signatoryName !== (existing?.signatory_name ?? null) || signatoryTitle !== (existing?.signatory_title ?? null));
  const auditDetail = [
    bankChanged && !needsApproval ? `Firma profil ve IBAN bilgileri güncellendi (önceki: ${maskIban(previousIban)}, yeni: ${maskIban(iban)}, teyit: ${auditNote}).` : "Firma profil bilgileri güncellendi.",
    signatoryChanged ? "Yetkili imza bilgisi değişti." : "",
  ].filter(Boolean).join(" ");

  const managers = bankChanged ? await usersWithProfiles(organizationId, ["owner", "company_admin", "ceo", "finance"], [user.id]) : [];
  const requestId = createId("iban");
  const statements = [
    db.prepare(`INSERT INTO organization_profiles
    (organization_id, legal_name, tax_office, tax_number, mersis_number, trade_registry_number, sector, phone, email, website, address, about,
     brand_color, signatory_name, signatory_title, bank_name, iban, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(organization_id) DO UPDATE SET
      legal_name = excluded.legal_name, tax_office = excluded.tax_office, tax_number = excluded.tax_number,
      mersis_number = excluded.mersis_number, trade_registry_number = excluded.trade_registry_number,
      sector = excluded.sector, phone = excluded.phone, email = excluded.email, website = excluded.website,
      address = excluded.address, about = excluded.about,
      brand_color = excluded.brand_color, signatory_name = excluded.signatory_name,
      signatory_title = excluded.signatory_title, bank_name = excluded.bank_name, iban = excluded.iban,
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
    WHERE COALESCE(organization_profiles.iban, '') = ?`)
      .bind(organizationId, ...values, brandColor, signatoryName, signatoryTitle, needsApproval ? previousBank : bankName, needsApproval ? existing?.iban ?? null : iban, user.id, existing?.iban ?? ""),
    auditStatement(user.id, "update", "organization_profile", organizationId, auditDetail, organizationId, true),
    ...(needsApproval ? [
      db.prepare(`INSERT INTO iban_change_requests (id, organization_id, previous_iban, new_iban, previous_bank_name, new_bank_name, note, requested_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(requestId, organizationId, previousIban, iban, previousBank, bankName, auditNote, user.id),
      auditStatement(user.id, "request", "iban_change", requestId, `IBAN değişikliği ikinci yönetici onayına gönderildi (${maskIban(previousIban)} → ${maskIban(iban)}). Teyit: ${auditNote}`, organizationId, true),
    ] : []),
    ...(bankChanged ? notificationStatements(managers, {
      organizationId, type: "warning", entityType: "iban_change", entityId: needsApproval ? requestId : null,
      title: needsApproval ? "IBAN değişikliği onay bekliyor" : "Firma IBAN'ı tanımlandı",
      body: `${user.full_name}: ${maskIban(previousIban)} → ${maskIban(iban)}. Bilginiz dışındaysa değişikliği isteyen kişiyi telefonla arayın.`,
    }) : []),
  ];
  try {
    const [saved] = await db.batch(statements);
    if (saved.meta && saved.meta.changes === 0) return NextResponse.json({ error: "Banka bilgisi başka bir işlemle değişti. Sayfayı yenileyip tekrar deneyin." }, { status: 409 });
  } catch (error) {
    if (/UNIQUE/i.test(String(error))) return NextResponse.json({ error: "Onay bekleyen bir IBAN değişikliği zaten var." }, { status: 409 });
    throw error;
  }
  return NextResponse.json({ ok: true, ibanPending: needsApproval });
}
