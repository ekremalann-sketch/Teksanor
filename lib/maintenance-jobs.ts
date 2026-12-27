import { auditStatement, createId, getDb } from "./db";
import { formatDateTr, todayTr } from "./format-tr";
import { notificationStatement } from "./notify";
import { nextNumberStatement, ORDER_NUMBER_SQL, orderYear } from "./service-number";

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

/** Sonraki bakım günü. Ay sonu taşmaz: 31 Ocak + 1 ay = 28/29 Şubat. */
export function nextMaintenanceDate(source: string, type: string, value: number): string {
  const [year, month, day] = source.split("-").map(Number);
  const step = Math.max(1, Math.floor(value) || 1);
  if (type === "day" || type === "week") return new Date(Date.UTC(year, month - 1, day + step * (type === "week" ? 7 : 1))).toISOString().slice(0, 10);
  const months = type === "year" ? step * 12 : step;
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  target.setUTCDate(Math.min(day, daysIn(target.getUTCFullYear(), target.getUTCMonth())));
  return target.toISOString().slice(0, 10);
}

type DuePlan = {
  id: string; title: string; next_due_date: string; checklist_text: string | null; assigned_user_id: string | null; created_by: string | null;
  asset_id: string; asset_name: string; asset_location: string | null; customer_id: string | null; customer_name: string | null; customer_address: string | null;
};

/**
 * Vadesi yaklaşan bakım planlarından servis işi açar. Her plan her vade için yalnız bir iş açar: maintenance_jobs
 * kaydı iş ile aynı işlemde yazılır; eşzamanlı ikinci çalışma benzersiz anahtara takılır ve hiçbir şey yazmaz.
 */
export async function openDueMaintenanceJobs(organizationId: string, limit = 5): Promise<number> {
  const db = getDb();
  const today = todayTr();
  const plans = await db.prepare(`SELECT mp.id, mp.title, mp.next_due_date, mp.checklist_text, mp.created_by,
      (SELECT m.user_id FROM organization_members m WHERE m.organization_id = mp.organization_id AND m.user_id = mp.assigned_user_id AND m.active = 1) AS assigned_user_id,
      a.id AS asset_id, a.name AS asset_name, a.location AS asset_location, c.id AS customer_id, c.name AS customer_name, c.address AS customer_address
    FROM maintenance_plans mp JOIN assets a ON a.id = mp.asset_id AND a.organization_id = mp.organization_id
    LEFT JOIN customers c ON c.id = a.customer_id AND c.organization_id = mp.organization_id
    WHERE mp.organization_id = ? AND mp.status = 'active' AND mp.frequency_type <> 'usage' AND a.status <> 'retired'
      AND mp.next_due_date IS NOT NULL AND date(mp.next_due_date, '-' || mp.lead_days || ' days') <= ?
      AND NOT EXISTS (SELECT 1 FROM maintenance_jobs j WHERE j.plan_id = mp.id AND j.due_date = mp.next_due_date)
    ORDER BY mp.next_due_date LIMIT ?`).bind(organizationId, today, limit).all<DuePlan>();
  let opened = 0;
  for (const plan of plans.results) {
    const id = createId("wo"), year = orderYear();
    const written = { sql: "EXISTS (SELECT 1 FROM service_jobs WHERE id = ? AND organization_id = ?)", values: [id, organizationId] };
    const statements = [
      db.prepare("INSERT INTO maintenance_jobs (plan_id, due_date, organization_id, job_id) VALUES (?, ?, ?, ?)").bind(plan.id, plan.next_due_date, organizationId, id),
      nextNumberStatement(db, organizationId, year),
      db.prepare(`INSERT INTO work_orders (id, organization_id, order_number, title, description, customer_name, location, order_type, scheduled_date, created_by)
        VALUES (?, ?, ${ORDER_NUMBER_SQL}, ?, ?, ?, ?, 'maintenance', ?, ?)`)
        .bind(id, organizationId, year, organizationId, year, `${plan.title} · ${plan.asset_name}`.slice(0, 240), plan.checklist_text ?? "", plan.customer_name ?? "", plan.asset_location || plan.customer_address || "", plan.next_due_date, plan.created_by),
      db.prepare("INSERT INTO service_jobs (id, organization_id, asset_id, assigned_user_id, customer_id, maintenance_plan_id, maintenance_due, channel) VALUES (?, ?, ?, ?, ?, ?, ?, 'bakim')")
        .bind(id, organizationId, plan.asset_id, plan.assigned_user_id, plan.customer_id, plan.id, plan.next_due_date),
      auditStatement(null, "create", "service_job", id, `Bakım planından servis işi açıldı: ${plan.title} (${plan.next_due_date}).`, organizationId),
      ...[...new Set([plan.assigned_user_id, plan.created_by])].filter((user): user is string => Boolean(user)).map((userId) => notificationStatement({
        organizationId, userId, entityType: "service_job", entityId: id, type: "info",
        title: userId === plan.assigned_user_id ? `Bakım işi size atandı: ${plan.title}` : `Bakım işi açıldı: ${plan.title}`,
        body: `${plan.asset_name} · Bakım tarihi ${formatDateTr(plan.next_due_date)}${plan.customer_name ? ` · ${plan.customer_name}` : ""}`,
      }, written)),
    ];
    try { await db.batch(statements); opened += 1; } catch (error) { if (!/UNIQUE|PRIMARY KEY/i.test(String(error))) throw error; }
  }
  return opened;
}

type PlanRow = { id: string; next_due_date: string | null; frequency_type: string; frequency_value: number };

/**
 * İş tamamlanınca (veya iptal edilince) bağlı plan sonraki vadeye geçer. Yalnız plan hâlâ bu işin vadesindeyse ilerler;
 * iş yeniden açılıp ikinci kez tamamlanırsa plan ikinci kez ilerlemez.
 */
export async function planAdvanceStatements(organizationId: string, job: { id: unknown; maintenance_plan_id?: unknown; maintenance_due?: unknown }, stage: "completed" | "cancelled", nextVersion: number, userId: string) {
  if (!job.maintenance_plan_id || !job.maintenance_due) return [];
  const db = getDb();
  const plan = await db.prepare("SELECT id, next_due_date, frequency_type, frequency_value FROM maintenance_plans WHERE id = ? AND organization_id = ? AND next_due_date = ?")
    .bind(job.maintenance_plan_id, organizationId, job.maintenance_due).first<PlanRow>();
  if (!plan) return [];
  const today = todayTr();
  const done = stage === "completed";
  let next = nextMaintenanceDate(done ? today : String(job.maintenance_due), plan.frequency_type, plan.frequency_value);
  // İptalde geçmişte kalan dönemler toplu iş üretmesin: ilk ileri tarihli vadeye geçilir.
  for (let guard = 0; !done && next <= today && guard < 4000; guard += 1) next = nextMaintenanceDate(next, plan.frequency_type, plan.frequency_value);
  return [
    db.prepare(`UPDATE maintenance_plans SET last_completed_at = CASE WHEN ? = 1 THEN ? ELSE last_completed_at END, next_due_date = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND organization_id = ? AND next_due_date = ? AND EXISTS (SELECT 1 FROM service_jobs WHERE id = ? AND organization_id = ? AND version = ? AND stage = ?)`)
      .bind(done ? 1 : 0, today, next, plan.id, organizationId, job.maintenance_due, job.id, organizationId, nextVersion, stage),
    auditStatement(userId, done ? "complete" : "skip", "maintenance_plan", plan.id, done ? `Servis işi tamamlandı; sonraki bakım ${next}.` : `Servis işi iptal edildi; bu dönem atlandı, sonraki bakım ${next}.`, organizationId, true),
  ];
}
