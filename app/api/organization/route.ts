import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, ensureSchema, getDb } from "@/lib/db";
import { BrandingValidationError, normalizeIban, validateBrandColor } from "@/lib/org-branding";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";
import { rejectCrossSiteMutation } from "@/lib/security";

const fields = [
  "legalName", "taxOffice", "taxNumber", "mersisNumber", "tradeRegistryNumber", "sector",
  "phone", "email", "website", "address", "about",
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

  const body = (await request.json()) as Record<string, unknown>;
  const values = fields.map((field) => clean(body[field], field === "about" || field === "address" ? 1000 : 180));
  const email = values[7];
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "Geçerli bir e-posta adresi girin." }, { status: 400 });

  let brandColor: string | null = null;
  let iban: string | null = null;
  try {
    brandColor = validateBrandColor(body.brandColor);
    iban = normalizeIban(body.iban);
  } catch (error) {
    if (error instanceof BrandingValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "Geçersiz kurumsal profil bilgisi." }, { status: 400 });
  }
  const signatoryName = clean(body.signatoryName, 140);
  const signatoryTitle = clean(body.signatoryTitle, 140);
  const bankName = clean(body.bankName, 140);
  const ibanConfirmationNote = clean(body.ibanConfirmationNote, 300);

  await ensureSchema();
  const db = getDb();
  const existingProfile = await db
    .prepare("SELECT iban FROM organization_profiles WHERE organization_id = ?")
    .bind(context.organization.id)
    .first<{ iban: string | null }>();
  const previousIban = existingProfile?.iban ? normalizeIban(existingProfile.iban) : null;
  const ibanChanged = Boolean(iban && iban !== previousIban);
  if (ibanChanged && (!ibanConfirmationNote || ibanConfirmationNote.length < 10)) {
    return NextResponse.json(
      { error: "IBAN değişikliği için en az 10 karakterlik doğrulama notu (ör. yetkili telefon teyidi) zorunludur." },
      { status: 400 },
    );
  }

  const maskIban = (value: string | null) => {
    if (!value) return "yok";
    if (value.length <= 10) return `${value.slice(0, 4)}****`;
    return `${value.slice(0, 4)}****${value.slice(-4)}`;
  };
  const auditDetail = ibanChanged
    ? `Firma profil ve IBAN bilgileri güncellendi (önceki: ${maskIban(previousIban)}, yeni: ${maskIban(iban)}, teyit: ${ibanConfirmationNote}).`
    : "Firma profil bilgileri güncellendi.";

  await db.batch([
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
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
      .bind(context.organization.id, ...values, brandColor, signatoryName, signatoryTitle, bankName, iban, user.id),
    auditStatement(user.id, "update", "organization_profile", context.organization.id, auditDetail, context.organization.id, true),
  ]);
  return NextResponse.json({ ok: true });
}
