import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireOrganization } from "@/lib/tenancy";
import { BANK_VIEW_PROFILES, withoutBankDetails } from "@/lib/org-branding";
import { canView, getMemberAccess } from "@/lib/access";

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  let context;
  try { context = await requireOrganization(request, user); }
  catch (error) { return NextResponse.json({ error: "Çalışma alanına erişim reddedildi." }, { status: error instanceof Error && error.message.includes("İki aşamalı") ? 428 : 403 }); }
  const organizationId = context.organization.id;
  const access = await getMemberAccess(user, context.organization);
  const database = getDb();
  const [summaries, payments, expenses, pending, activity, profile] = await Promise.all([
    database.prepare("SELECT * FROM organization_period_summaries WHERE organization_id = ? ORDER BY sort_order").bind(organizationId).all(),
    database.prepare("SELECT * FROM payment_records WHERE organization_id = ? ORDER BY owner_name, total_debt DESC").bind(organizationId).all(),
    database.prepare("SELECT * FROM expenses WHERE organization_id = ? ORDER BY created_at DESC LIMIT 30").bind(organizationId).all(),
    database.prepare("SELECT COUNT(*) AS count FROM payment_records WHERE organization_id = ? AND important_note IS NOT NULL AND important_note <> ''").bind(organizationId).first<{ count: number }>(),
    database.prepare(`SELECT a.*, u.full_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.organization_id = ? ORDER BY a.created_at DESC LIMIT 8`).bind(organizationId).all(),
    database.prepare("SELECT * FROM organization_profiles WHERE organization_id = ?").bind(organizationId).first<Record<string, unknown>>(),
  ]);
  return NextResponse.json({
    user: { id: user.id, username: user.username, fullName: user.full_name, role: user.role },
    summaries: canView(access, "financial") ? summaries.results : [],
    payments: canView(access, "payments") ? payments.results : [],
    expenses: canView(access, "expenses") ? expenses.results : [],
    attentionCount: canView(access, "payments") ? pending?.count ?? 0 : 0,
    activity: ["owner", "company_admin"].includes(access.profile) ? activity.results : [],
    organization: context.organization,
    organizations: context.organizations,
    profile: profile && !BANK_VIEW_PROFILES.includes(access.profile) ? withoutBankDetails(profile) : profile,
    access,
  });
}
