import { NextResponse } from "next/server";
import { getCurrentUser, type AppUser } from "./auth";
import { getMemberAccess, type MemberAccess } from "./access";
import { requireOrganization, type Organization } from "./tenancy";

// Alacak, tahsilat ve fatura taslağı: firma sahibi, yönetici, üst yönetim ve finans ekibi.
const FINANCE_ROLES = ["owner", "company_admin", "ceo", "finance"];
export type FinanceContext = { user: AppUser; organization: Organization; access: MemberAccess };

/** Muhasebe uçlarının ortak kapısı: oturum, firma üyeliği ve finans yetkisi. Ret hâlinde hazır yanıt döner. */
export async function financeContext(request: Request): Promise<FinanceContext | Response> {
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
  const user = await getCurrentUser(request);
  if (!user) return fail("Oturum gerekli.", 401);
  let organization: Organization;
  try { ({ organization } = await requireOrganization(request, user)); } catch { return fail("Erişim reddedildi.", 403); }
  const access = await getMemberAccess(user, organization);
  if (!FINANCE_ROLES.includes(access.profile)) return fail("Alacak ve muhasebe kayıtları için finans veya yönetici yetkisi gerekir.", 403);
  return { user, organization, access };
}
