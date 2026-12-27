import { NextResponse } from "next/server";
import { getMemberAccess } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { homeHref } from "@/lib/navigation";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";

const headers = { "Cache-Control": "private, no-store" };

/** Ortak kabuğun ihtiyacı: kişi, firma, rol ve menü süzgeci. İş verisi taşımaz. */
export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401, headers });
  try {
    const { organization, organizations } = await requireOrganization(request, user);
    const access = await getMemberAccess(user, organization);
    const profile = await getDb().prepare("SELECT sector FROM organization_profiles WHERE organization_id = ?").bind(organization.id).first<{ sector: string | null }>();
    return NextResponse.json({
      user: { fullName: user.full_name, username: user.username, platformAdmin: user.role === "admin" },
      organization: { id: organization.id, name: organization.name, kind: organization.kind, viewAs: Boolean(organization.view_as) },
      organizations: organizations.map((entry) => ({ id: entry.id, name: entry.name })),
      access: { profile: access.profile, label: access.label, department: access.department, viewModules: access.viewModules },
      sector: profile?.sector ?? null,
      canManage: !organization.view_as && canManageOrganization(user, organization),
      home: homeHref(access),
    }, { headers });
  } catch (error) {
    const mfa = error instanceof Error && error.message.includes("İki aşamalı");
    return NextResponse.json({ error: mfa ? "İki aşamalı doğrulama kurulumu gerekli." : "Çalışma alanına erişim reddedildi." }, { status: mfa ? 428 : 403, headers });
  }
}
