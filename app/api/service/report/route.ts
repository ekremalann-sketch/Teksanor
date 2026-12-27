import { NextResponse } from "next/server";
import { getMemberAccess } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { ensureSchema, getDb } from "@/lib/db";
import { todayTr } from "@/lib/format-tr";
import { recordRead } from "@/lib/read-audit";
import { ensureServiceColumns } from "@/lib/service";
import { cashRange } from "@/lib/service-cash";
import { requireOrganization } from "@/lib/tenancy";

const VIEWERS = ["owner", "company_admin", "ceo", "manager", "finance"];
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
// Sunucu zamanı UTC, rapor günü Türkiye takvimidir.
const day = (column: string) => `date(${column}, '+3 hours')`;
const AGING = `CASE WHEN days <= 0 THEN 'guncel' WHEN days <= 30 THEN 'g30' WHEN days <= 60 THEN 'g60' WHEN days <= 90 THEN 'g90' ELSE 'g90ustu' END`;

/** Servis firması göstergeleri. Hepsi var olan iş, teklif, onay, tahsilat ve gider kayıtlarından hesaplanır. */
export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return fail("Oturum gerekli.", 401);
  let organization;
  try { ({ organization } = await requireOrganization(request, user)); } catch { return fail("Erişim reddedildi.", 403); }
  const access = await getMemberAccess(user, organization);
  if (!VIEWERS.includes(access.profile)) return fail("Raporları yönetici veya finans ekibi görüntüler.", 403);
  await ensureSchema();
  await ensureServiceColumns();
  const params = new URL(request.url).searchParams, today = todayTr();
  const range = cashRange(params.get("donem") ?? "ay", params.get("baslangic"), params.get("bitis"), today);
  if (!range) return fail("Geçerli bir tarih aralığı seçin (en fazla 1 yıl).", 400);
  const db = getDb(), org = organization.id, { from, to } = range;
  const [jobs, quotes, money, months, people, aging, open] = await Promise.all([
    db.prepare(`SELECT
        (SELECT count(*) FROM work_orders w JOIN service_jobs s ON s.id = w.id WHERE w.organization_id = ?1 AND ${day("w.created_at")} BETWEEN ?2 AND ?3) AS opened,
        count(*) AS completed,
        SUM(NOT EXISTS (SELECT 1 FROM service_jobs n WHERE n.previous_job_id = s.id AND n.organization_id = s.organization_id AND n.stage <> 'cancelled')
          AND (SELECT count(*) FROM service_visits v WHERE v.job_id = s.id AND v.status IN ('done', 'parts_waiting', 'customer_absent')) <= 1) AS first_time,
        AVG(julianday(s.completed_at) - julianday(s.created_at)) AS avg_days
      FROM service_jobs s WHERE s.organization_id = ?1 AND s.stage IN ('completed', 'accepted', 'collected') AND s.completed_at IS NOT NULL AND ${day("s.completed_at")} BETWEEN ?2 AND ?3`)
      .bind(org, from, to).first<{ opened: number; completed: number; first_time: number | null; avg_days: number | null }>(),
    // Dönüşüm: bu dönemde ilk teklifi verilen işlerin kaçı müşteri tarafından onaylandı.
    db.prepare(`SELECT count(*) AS sent, SUM(EXISTS (SELECT 1 FROM service_approvals a WHERE a.job_id = q.job_id AND a.purpose = 'quote' AND a.approved_at IS NOT NULL)) AS accepted, SUM(total) AS total_cents
      FROM (SELECT v.job_id, MIN(v.created_at) AS first_at, (SELECT total_cents FROM service_quote_versions l WHERE l.job_id = v.job_id ORDER BY l.revision DESC LIMIT 1) AS total
        FROM service_quote_versions v WHERE v.organization_id = ?1 GROUP BY v.job_id) q WHERE ${day("q.first_at")} BETWEEN ?2 AND ?3`)
      .bind(org, from, to).first<{ sent: number; accepted: number | null; total_cents: number | null }>(),
    db.prepare(`SELECT
        COALESCE((SELECT SUM(CASE kind WHEN 'payment' THEN amount_cents ELSE -amount_cents END) FROM service_payments WHERE organization_id = ?1 AND ${day("created_at")} BETWEEN ?2 AND ?3), 0) AS service_cents,
        COALESCE((SELECT SUM(p.amount_cents) FROM receivable_payments p JOIN receivables r ON r.id = p.receivable_id WHERE p.organization_id = ?1 AND r.currency = 'TRY' AND p.paid_on BETWEEN ?2 AND ?3), 0) AS progress_cents,
        COALESCE((SELECT SUM(amount_cents) FROM service_expenses WHERE organization_id = ?1 AND spent_on BETWEEN ?2 AND ?3), 0) AS expense_cents`)
      .bind(org, from, to).first<{ service_cents: number; progress_cents: number; expense_cents: number }>(),
    db.prepare(`SELECT month, SUM(collected) AS collected_cents, SUM(spent) AS expense_cents FROM (
        SELECT substr(${day("created_at")}, 1, 7) AS month, CASE kind WHEN 'payment' THEN amount_cents ELSE -amount_cents END AS collected, 0 AS spent FROM service_payments WHERE organization_id = ?1
        UNION ALL SELECT substr(p.paid_on, 1, 7), p.amount_cents, 0 FROM receivable_payments p JOIN receivables r ON r.id = p.receivable_id WHERE p.organization_id = ?1 AND r.currency = 'TRY'
        UNION ALL SELECT substr(spent_on, 1, 7), 0, amount_cents FROM service_expenses WHERE organization_id = ?1)
      WHERE month >= substr(date(?2, 'start of month', '-5 months'), 1, 7) AND month <= substr(?2, 1, 7) GROUP BY month ORDER BY month DESC`)
      .bind(org, today).all<{ month: string; collected_cents: number; expense_cents: number }>(),
    db.prepare(`SELECT u.full_name AS name, count(*) AS completed, SUM(CASE WHEN w.scheduled_date IS NOT NULL AND ${day("s.completed_at")} > w.scheduled_date THEN 1 ELSE 0 END) AS late
      FROM service_jobs s JOIN work_orders w ON w.id = s.id JOIN users u ON u.id = s.assigned_user_id
      WHERE s.organization_id = ?1 AND s.stage IN ('completed', 'accepted', 'collected') AND s.completed_at IS NOT NULL AND ${day("s.completed_at")} BETWEEN ?2 AND ?3
      GROUP BY s.assigned_user_id ORDER BY completed DESC, u.full_name LIMIT 50`).bind(org, from, to).all<{ name: string; completed: number; late: number }>(),
    // Yaşlandırma: hak edişte vade, servis işinde müşterinin işi onayladığı gün esas alınır.
    db.prepare(`SELECT ${AGING} AS bucket, SUM(remaining) AS cents, count(*) AS n FROM (
        SELECT amount_cents - paid_cents AS remaining, julianday(?2) - julianday(COALESCE(due_date, ${day("created_at")})) AS days FROM receivables WHERE organization_id = ?1 AND currency = 'TRY' AND paid_cents < amount_cents
        UNION ALL SELECT quote_cents - paid_cents, julianday(?2) - julianday(${day("COALESCE((SELECT MAX(a.approved_at) FROM service_approvals a WHERE a.job_id = service_jobs.id AND a.purpose = 'completion'), completed_at, updated_at)")})
          FROM service_jobs WHERE organization_id = ?1 AND stage = 'accepted' AND paid_cents < quote_cents) GROUP BY bucket`)
      .bind(org, today).all<{ bucket: string; cents: number; n: number }>(),
    db.prepare(`SELECT count(*) AS n, SUM(w.scheduled_date IS NOT NULL AND w.scheduled_date < ?2) AS late FROM service_jobs s JOIN work_orders w ON w.id = s.id
      WHERE s.organization_id = ?1 AND s.stage NOT IN ('completed', 'accepted', 'collected', 'cancelled')`).bind(org, today).first<{ n: number; late: number | null }>(),
  ]);
  await recordRead(user.id, org, "service-report");
  const completed = jobs?.completed ?? 0, sent = quotes?.sent ?? 0, collected = (money?.service_cents ?? 0) + (money?.progress_cents ?? 0), expense = money?.expense_cents ?? 0;
  return NextResponse.json({
    range,
    jobs: { opened: jobs?.opened ?? 0, completed, firstTime: jobs?.first_time ?? 0, averageDays: jobs?.avg_days == null ? null : Math.max(0, Math.round(jobs.avg_days * 10) / 10), open: open?.n ?? 0, late: open?.late ?? 0 },
    quotes: { sent, accepted: quotes?.accepted ?? 0, totalCents: quotes?.total_cents ?? 0 },
    money: { serviceCents: money?.service_cents ?? 0, progressCents: money?.progress_cents ?? 0, collectedCents: collected, expenseCents: expense, netCents: collected - expense },
    months: months.results, people: people.results, aging: aging.results,
  }, { headers });
}
