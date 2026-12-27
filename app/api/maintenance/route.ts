import { NextResponse } from "next/server";
import { errorStatus } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, createId, getDb } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";
import { requireOrganization } from "@/lib/tenancy";
import { optionalCalendarDate } from "@/lib/dates";

const text = (value: unknown, max = 500) => String(value ?? "").trim().slice(0, max);
const frequencies = new Set(["day", "week", "month", "year", "usage"]);

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const result = await getDb().prepare(`SELECT mp.*, a.asset_code, a.name AS asset_name, a.location AS asset_location,
      c.name AS customer_name, u.full_name AS assigned_user_name, w.id AS open_job_id, w.order_number AS open_job_number
      FROM maintenance_plans mp JOIN assets a ON a.id=mp.asset_id AND a.organization_id=mp.organization_id
      LEFT JOIN customers c ON c.id=a.customer_id AND c.organization_id=mp.organization_id
      LEFT JOIN users u ON u.id=mp.assigned_user_id
      LEFT JOIN maintenance_jobs mj ON mj.plan_id=mp.id AND mj.due_date=mp.next_due_date AND mj.organization_id=mp.organization_id
      LEFT JOIN work_orders w ON w.id=mj.job_id AND w.organization_id=mp.organization_id
      WHERE mp.organization_id=? ORDER BY CASE WHEN mp.status='active' THEN 0 ELSE 1 END,
      COALESCE(mp.next_due_date,'9999-12-31'), mp.created_at DESC`).bind(organization.id).all();
    return NextResponse.json({ maintenancePlans: result.results });
  } catch (error) {
    return NextResponse.json({ error: "Bakım planları alınamadı." }, { status: 403 });
  }
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const body = await request.json() as Record<string, unknown>;
    const assetId = text(body.assetId, 100), title = text(body.title, 240);
    if (!assetId || !title) return NextResponse.json({ error: "Varlık ve bakım başlığı gereklidir." }, { status: 400 });
    const asset = await getDb().prepare("SELECT id FROM assets WHERE id=? AND organization_id=?").bind(assetId, organization.id).first();
    if (!asset) return NextResponse.json({ error: "Seçilen varlık bu firmaya ait değil." }, { status: 404 });
    const frequencyType = frequencies.has(text(body.frequencyType, 20)) ? text(body.frequencyType, 20) : "month";
    let nextDue: string | null;
    try { nextDue = optionalCalendarDate(body.nextDueDate); } catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); }
    const assignedUser = text(body.assignedUserId, 100) || null;
    const member = assignedUser ? await getDb().prepare("SELECT u.full_name FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.organization_id=? AND m.user_id=? AND m.active=1 AND u.active=1").bind(organization.id, assignedUser).first<{ full_name: string }>() : null;
    if (assignedUser && !member) return NextResponse.json({ error: "Seçilen sorumlu bu firmada etkin değil." }, { status: 404 });
    const leadDays = body.leadDays === undefined || body.leadDays === "" ? 7 : Number(body.leadDays);
    if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 90) return NextResponse.json({ error: "İş açma süresi 0-90 gün arasında olmalıdır." }, { status: 400 });
    const id = createId("maint");
    await getDb().batch([
      getDb().prepare(`INSERT INTO maintenance_plans
      (id,organization_id,asset_id,title,frequency_type,frequency_value,next_due_date,assigned_to,checklist_text,status,created_by,assigned_user_id,lead_days)
      VALUES (?,?,?,?,?,?,?,?,?,'active',?,?,?)`).bind(id, organization.id, assetId, title, frequencyType,
        Math.max(1, Math.floor(Number(body.frequencyValue || 1))), nextDue,
        member?.full_name ?? (text(body.assignedTo, 240) || null), text(body.checklistText, 3000) || null, user.id, assignedUser, leadDays),
      auditStatement(user.id, "create", "maintenance_plan", id, `${title} bakım planı oluşturuldu.`, organization.id, true),
    ]);
    return NextResponse.json({ ok: true, id });
  } catch (error) {
    return NextResponse.json({ error: "Bakım planı oluşturulamadı." }, { status: errorStatus(error) });
  }
}
