import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, ensureSchema, getDb } from "@/lib/db";
import { getMemberAccess } from "@/lib/access";
import {
  BANK_VIEW_PROFILES,
  BrandingValidationError,
  MAX_LOGO_BYTES,
  base64ToBytes,
  getOrganizationBranding,
  parseDataUrlLogo,
  validateLogoUpload,
  withoutBankDetails,
} from "@/lib/org-branding";
import { rejectCrossSiteMutation } from "@/lib/security";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers: noStore });
  let context;
  try {
    context = await requireOrganization(request, user);
  } catch {
    return NextResponse.json({ error: "Çalışma alanına erişim reddedildi." }, { status: 403, headers: noStore });
  }
  const branding = await getOrganizationBranding(context.organization.id, context.organization.name);
  const access = await getMemberAccess(user, context.organization);
  return NextResponse.json({ branding: BANK_VIEW_PROFILES.includes(access.profile) ? branding : withoutBankDetails(branding) }, { headers: noStore });
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request);
  if (rejected) return rejected;

  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers: noStore });
  let context;
  try {
    context = await requireOrganization(request, user);
  } catch {
    return NextResponse.json({ error: "Çalışma alanına erişim reddedildi." }, { status: 403, headers: noStore });
  }
  if (!canManageOrganization(user, context.organization)) {
    return NextResponse.json({ error: "Kurumsal logoyu yalnızca firma yetkilisi güncelleyebilir." }, { status: 403, headers: noStore });
  }

  try {
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    let bytes: Uint8Array;
    let declaredMime: string | null = null;
    let fileName: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file") ?? form.get("logo");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Logo dosyası seçilmedi." }, { status: 400, headers: noStore });
      }
      if (file.size > MAX_LOGO_BYTES) {
        return NextResponse.json({ error: "Logo boyutu en fazla 512 KB olabilir." }, { status: 413, headers: noStore });
      }
      bytes = new Uint8Array(await file.arrayBuffer());
      declaredMime = file.type || null;
      fileName = file.name || null;
    } else {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return NextResponse.json({ error: "Geçersiz JSON gövdesi." }, { status: 400, headers: noStore });
      }
      if (typeof body.dataUrl === "string" && body.dataUrl.trim()) {
        const parsed = parseDataUrlLogo(body.dataUrl);
        bytes = parsed.bytes;
        declaredMime = parsed.declaredMime;
        fileName = typeof body.fileName === "string" ? body.fileName : null;
      } else if (typeof body.base64 === "string" && body.base64.trim()) {
        const cleaned = body.base64.replace(/\s+/g, "");
        if (Math.floor((cleaned.length * 3) / 4) > MAX_LOGO_BYTES + 4) {
          return NextResponse.json({ error: "Logo boyutu en fazla 512 KB olabilir." }, { status: 413, headers: noStore });
        }
        bytes = base64ToBytes(cleaned);
        declaredMime = typeof body.mimeType === "string" ? body.mimeType : typeof body.mime === "string" ? body.mime : null;
        fileName = typeof body.fileName === "string" ? body.fileName : null;
      } else {
        return NextResponse.json({ error: "Logo görsel verisi eksik." }, { status: 400, headers: noStore });
      }
    }

    const validated = validateLogoUpload(bytes, declaredMime, fileName);
    await ensureSchema();
    const db = getDb();
    await db.batch([
      db
        .prepare(
          `INSERT INTO organization_profiles (organization_id, legal_name, logo_data_url, logo_mime, updated_by)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(organization_id) DO UPDATE SET
             logo_data_url = excluded.logo_data_url,
             logo_mime = excluded.logo_mime,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
        )
        .bind(context.organization.id, context.organization.name, validated.dataUrl, validated.mime, user.id),
      auditStatement(
        user.id,
        "upload_logo",
        "organization_profile",
        context.organization.id,
        `Kurumsal logo güncellendi (${validated.mime}, ${validated.sizeBytes} bayt).`,
        context.organization.id,
        true,
      ),
    ]);

    const branding = await getOrganizationBranding(context.organization.id, context.organization.name);
    return NextResponse.json({ ok: true, branding }, { headers: noStore });
  } catch (error) {
    if (error instanceof BrandingValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: noStore });
    }
    return NextResponse.json({ error: "Logo yüklenemedi." }, { status: 500, headers: noStore });
  }
}

export async function DELETE(request: Request) {
  const rejected = rejectCrossSiteMutation(request);
  if (rejected) return rejected;

  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers: noStore });
  let context;
  try {
    context = await requireOrganization(request, user);
  } catch {
    return NextResponse.json({ error: "Çalışma alanına erişim reddedildi." }, { status: 403, headers: noStore });
  }
  if (!canManageOrganization(user, context.organization)) {
    return NextResponse.json({ error: "Kurumsal logoyu yalnızca firma yetkilisi kaldırabilir." }, { status: 403, headers: noStore });
  }

  await ensureSchema();
  const db = getDb();
  await db.batch([
    db
      .prepare(
        `UPDATE organization_profiles
         SET logo_data_url = NULL, logo_mime = NULL, updated_by = ?, updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = ?`,
      )
      .bind(user.id, context.organization.id),
    auditStatement(
      user.id,
      "delete_logo",
      "organization_profile",
      context.organization.id,
      "Kurumsal logo kaldırıldı.",
      context.organization.id,
    ),
  ]);

  const branding = await getOrganizationBranding(context.organization.id, context.organization.name);
  return NextResponse.json({ ok: true, branding }, { headers: noStore });
}
