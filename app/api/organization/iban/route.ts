import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getMemberAccess } from "@/lib/access";
import { auditStatement, ensureSchema, getDb } from "@/lib/db";
import { maskIban } from "@/lib/notes";
import { notificationStatement } from "@/lib/notify";
import { BANK_VIEW_PROFILES } from "@/lib/org-branding";
import { rejectCrossSiteMutation } from "@/lib/security";
import { canManageOrganization, requireOrganization } from "@/lib/tenancy";

// Bekleyen IBAN değişikliği: isteyen kişi onaylayamaz; kararı başka bir firma yöneticisi verir.
const headers = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
type Pending = {
  id: string; previous_iban: string | null; new_iban: string | null; previous_bank_name: string | null; new_bank_name: string | null;
  note: string; requested_by: string; requested_by_name: string | null; created_at: string;
};

const pendingRequest = (organizationId: string) => getDb().prepare(`SELECT r.*, u.full_name AS requested_by_name
  FROM iban_change_requests r LEFT JOIN users u ON u.id = r.requested_by
  WHERE r.organization_id = ? AND r.status = 'bekliyor'`).bind(organizationId).first<Pending>();

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return fail("Oturum gerekli.", 401);
  let organization;
  try { ({ organization } = await requireOrganization(request, user)); } catch { return fail("Erişim reddedildi.", 403); }
  const access = await getMemberAccess(user, organization);
  if (!BANK_VIEW_PROFILES.includes(access.profile)) return fail("Banka bilgisini yalnız yetkili kişiler görür.", 403);
  await ensureSchema();
  const pending = await pendingRequest(organization.id);
  const others = await getDb().prepare("SELECT COUNT(*) AS n FROM organization_members m JOIN users u ON u.id = m.user_id AND u.active = 1 WHERE m.organization_id = ? AND m.active = 1 AND m.role IN ('owner','admin') AND m.user_id <> ?")
    .bind(organization.id, pending?.requested_by ?? user.id).first<{ n: number }>();
  return NextResponse.json({
    pending: pending && {
      id: pending.id, previousIban: maskIban(pending.previous_iban), newIban: pending.new_iban, removing: !pending.new_iban,
      previousBankName: pending.previous_bank_name, newBankName: pending.new_bank_name, note: pending.note,
      requestedBy: pending.requested_by_name, createdAt: pending.created_at,
      mine: pending.requested_by === user.id,
      canDecide: canManageOrganization(user, organization) && !organization.view_as && pending.requested_by !== user.id,
    },
    otherManagers: Number(others?.n ?? 0),
  }, { headers });
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return fail("Oturum gerekli.", 401);
  let organization;
  try { ({ organization } = await requireOrganization(request, user)); } catch { return fail("Erişim reddedildi.", 403); }
  if (!canManageOrganization(user, organization)) return fail("IBAN değişikliğine yalnız firma yöneticisi karar verir.", 403);
  await ensureSchema();
  const body = await request.json().catch(() => ({})) as { id?: string; action?: string };
  const pending = await pendingRequest(organization.id);
  if (!pending || pending.id !== body.id) return fail("Bekleyen IBAN değişikliği bulunamadı.", 404);
  const mine = pending.requested_by === user.id;
  if (body.action === "cancel" ? !mine : !["approve", "reject"].includes(String(body.action))) return fail("Geçersiz işlem.", 400);
  if (body.action === "approve" && mine) return fail("Değişikliği isteyen kişi onaylayamaz. Başka bir firma yöneticisi onaylamalı.", 403);
  if (body.action === "reject" && mine) return fail("Kendi isteğinizi geri çekmek için iptal edin.", 400);

  const db = getDb();
  const status = body.action === "approve" ? "onaylandi" : body.action === "reject" ? "reddedildi" : "iptal";
  const decided = { sql: "EXISTS (SELECT 1 FROM iban_change_requests WHERE id = ? AND status = ? AND decided_by = ?)", values: [pending.id, status, user.id] };
  const change = `${maskIban(pending.previous_iban)} → ${maskIban(pending.new_iban)}`;
  const label = { onaylandi: "onaylandı", reddedildi: "reddedildi", iptal: "geri çekildi" }[status];
  const results = await db.batch([
    // Onayda hesap, istek açıldığından beri değişmemiş olmalı.
    db.prepare(`UPDATE iban_change_requests SET status = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'bekliyor' AND (? <> 'onaylandi' OR EXISTS (
        SELECT 1 FROM organization_profiles p WHERE p.organization_id = ? AND REPLACE(COALESCE(p.iban, ''), ' ', '') = COALESCE(?, '')
      )) RETURNING id`).bind(status, user.id, pending.id, status, organization.id, pending.previous_iban),
    auditStatement(user.id, body.action!, "iban_change", pending.id, `IBAN değişikliği ${label} (${change}).`, organization.id, true),
    ...(status === "onaylandi" ? [db.prepare(`UPDATE organization_profiles SET iban = ?, bank_name = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ? AND ${decided.sql}`).bind(pending.new_iban, pending.new_bank_name, user.id, organization.id, ...decided.values)] : []),
    ...(mine ? [] : [notificationStatement({
      organizationId: organization.id, userId: pending.requested_by, type: status === "onaylandi" ? "success" : "warning",
      entityType: "iban_change", entityId: pending.id, title: `IBAN değişikliği ${label}`, body: `${user.full_name}: ${change}.`,
    }, decided)]),
  ]);
  if (!results[0].results?.length) return fail("İstek başka bir işlemle sonuçlandı veya banka bilgisi değişti. Sayfayı yenileyin.", 409);
  return NextResponse.json({ ok: true, decision: status }, { headers });
}
