import { NextResponse } from "next/server";
import { errorStatus } from "@/lib/access";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, getDb } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";
import { requireOrganization } from "@/lib/tenancy";
import { nextMaintenanceDate } from "@/lib/maintenance-jobs";
import { optionalCalendarDate } from "@/lib/dates";
import { todayTr } from "@/lib/format-tr";

export async function PUT(request: Request, routeContext: { params: Promise<{ id: string }> }) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const { id } = await routeContext.params;
    const current = await getDb().prepare("SELECT * FROM maintenance_plans WHERE id=? AND organization_id=?").bind(id, organization.id).first<Record<string, unknown>>();
    if (!current) return NextResponse.json({ error: "Bakım planı bulunamadı." }, { status: 404 });
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action || "");
    if (action === "complete") {
      // Bakım servis işine dönüştüyse plan o iş tamamlanınca ilerler; elle kapatmak kaydı ikiye bölerdi.
      const open = await getDb().prepare("SELECT w.order_number FROM maintenance_jobs mj JOIN service_jobs s ON s.id=mj.job_id JOIN work_orders w ON w.id=s.id WHERE mj.plan_id=? AND mj.due_date=? AND mj.organization_id=? AND s.stage NOT IN ('completed','accepted','collected','cancelled')")
        .bind(id, current.next_due_date, organization.id).first<{ order_number: string }>();
      if (open) return NextResponse.json({ error: `Bu bakım için ${open.order_number} numaralı iş açık. İşi tamamladığınızda plan kendiliğinden ilerler.` }, { status: 409 });
      const completed = todayTr();
      const next = current.frequency_type === "usage" ? current.next_due_date : nextMaintenanceDate(completed, String(current.frequency_type), Number(current.frequency_value || 1));
      await getDb().batch([
      getDb().prepare("UPDATE maintenance_plans SET last_completed_at=?, next_due_date=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND organization_id=?")
        .bind(completed, next, id, organization.id),
      auditStatement(user.id, "complete", "maintenance_plan", id, "Bakım tamamlandı ve sonraki tarih hesaplandı.", organization.id, true),
    ]);
    } else {
      let nextDue: unknown = current.next_due_date;
      if (body.nextDueDate !== undefined) { try { nextDue = optionalCalendarDate(body.nextDueDate); } catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); } }
      const status = ["active", "paused", "completed"].includes(String(body.status)) ? String(body.status) : String(current.status);
      await getDb().batch([
      getDb().prepare("UPDATE maintenance_plans SET status=?, next_due_date=?, assigned_to=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND organization_id=?")
        .bind(status, nextDue, body.assignedTo ?? current.assigned_to, id, organization.id),
      auditStatement(user.id, "update", "maintenance_plan", id, "Bakım planı güncellendi.", organization.id, true),
    ]);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: "Bakım planı güncellenemedi." }, { status: errorStatus(error) });
  }
}

export async function DELETE(request: Request, routeContext: { params: Promise<{ id: string }> }) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const { id } = await routeContext.params;
    const [removed] = await getDb().batch([
      getDb().prepare("DELETE FROM maintenance_plans WHERE id=? AND organization_id=?").bind(id, organization.id),
      auditStatement(user.id, "delete", "maintenance_plan", id, undefined, organization.id, true),
    ]);
    // Başka firmanın veya olmayan bir kaydın silinmesi başarı ve denetim kaydı üretmez.
    if (!removed.meta?.changes) return NextResponse.json({ error: "Kayıt bulunamadı." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: "Bakım planı silinemedi." }, { status: errorStatus(error) });
  }
}
