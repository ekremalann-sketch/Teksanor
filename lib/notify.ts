import { createId, getDb } from "./db";

export type NotificationInput = {
  organizationId: string; userId: string; title: string; body: string;
  type?: "info" | "success" | "warning"; entityType: string; entityId: string | null;
};

/** Tek alıcıya bildirim. `when` verilirse yalnız koşul doğruysa yazılır (asıl kayıtla aynı işlemde kullanılır). */
export function notificationStatement(input: NotificationInput, when?: { sql: string; values: unknown[] }) {
  return getDb().prepare(`INSERT INTO notifications (id, organization_id, user_id, title, body, type, entity_type, entity_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?${when ? ` WHERE ${when.sql}` : ""}`)
    .bind(createId("notif"), input.organizationId, input.userId, input.title.slice(0, 300), input.body.slice(0, 800), input.type ?? "info", input.entityType, input.entityId, ...(when?.values ?? []));
}

export function notificationStatements(users: Iterable<string>, input: Omit<NotificationInput, "userId">, when?: { sql: string; values: unknown[] }) {
  return [...new Set(users)].map((userId) => notificationStatement({ ...input, userId }, when));
}

/** Firmada verilen yetki profillerinden birine sahip etkin kullanıcılar. */
export async function usersWithProfiles(organizationId: string, profiles: readonly string[], except: readonly (string | null | undefined)[] = []) {
  const rows = await getDb().prepare(`SELECT m.user_id,
      COALESCE(a.access_profile, CASE m.role WHEN 'owner' THEN 'owner' WHEN 'admin' THEN 'company_admin' ELSE 'employee' END) AS profile
    FROM organization_members m JOIN users u ON u.id = m.user_id AND u.active = 1
    LEFT JOIN organization_member_access a ON a.organization_id = m.organization_id AND a.user_id = m.user_id
    WHERE m.organization_id = ? AND m.active = 1`).bind(organizationId).all<{ user_id: string; profile: string }>();
  return rows.results.filter((row) => profiles.includes(row.profile) && !except.includes(row.user_id)).map((row) => row.user_id);
}
