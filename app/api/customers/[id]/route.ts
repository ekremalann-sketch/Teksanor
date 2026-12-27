import {recordRead} from "@/lib/read-audit";
import { NextResponse } from "next/server";
import { canView, errorStatus, getMemberAccess } from "@/lib/access";
import { loadFlow } from "@/lib/flow-store";
import { getCurrentUser } from "@/lib/auth";
import { auditStatement, getDb } from "@/lib/db";
import { requireOrganization } from "@/lib/tenancy";
import { rejectCrossSiteMutation } from "@/lib/security";

function text(value: unknown, max = 200) { return String(value ?? "").trim().slice(0, max); }
const STATUS = ["lead", "prospect", "active", "inactive"];

export async function GET(request: Request, routeContext: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const context = await requireOrganization(request, user);
    const { id } = await routeContext.params;
    const customer = await getDb().prepare("SELECT * FROM customers WHERE id = ? AND organization_id = ?")
      .bind(id, context.organization.id).first();
    if (!customer) return NextResponse.json({ error: "Müşteri bulunamadı." }, { status: 404 });
    const interactions = await getDb().prepare(
      "SELECT * FROM customer_interactions WHERE customer_id = ? AND organization_id = ? ORDER BY interaction_date DESC, created_at DESC")
      .bind(id, context.organization.id).all();
    await recordRead(user.id,context.organization.id,`customers:${id}`);
    // Müşteri kartında servis geçmişi ve cihaz parkı; servis işleri yalnız iş emri görebilen role döner.
    const access = await getMemberAccess(user, context.organization);
    const seesJobs = ["owner", "company_admin", "ceo", "manager"].includes(access.profile);
    const jobs = seesJobs ? (await getDb().prepare(`SELECT s.id, w.order_number, w.title, s.stage, w.scheduled_date FROM service_jobs s JOIN work_orders w ON w.id = s.id
      WHERE s.customer_id = ? AND s.organization_id = ? ORDER BY w.created_at DESC LIMIT 50`).bind(id, context.organization.id).all<{ stage: string }>()).results : [];
    const labels = seesJobs && jobs.length ? Object.fromEntries((await loadFlow(getDb(), context.organization.id)).stages.map((stage) => [stage.key, stage.label])) : {};
    const assets = canView(access, "assets") ? (await getDb().prepare("SELECT id, asset_code, name, location FROM assets WHERE customer_id = ? AND organization_id = ? ORDER BY name LIMIT 100").bind(id, context.organization.id).all()).results : [];
    return NextResponse.json({ customer, interactions: interactions.results, jobs: jobs.map((job) => ({ ...job, stage_label: labels[job.stage] ?? job.stage })), assets });
  } catch (error) {
    return NextResponse.json({ error: "Müşteri alınamadı." }, { status: 403 });
  }
}

export async function PUT(request: Request, routeContext: { params: Promise<{ id: string }> }) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const context = await requireOrganization(request, user);
    const { id } = await routeContext.params;
    const body = await request.json() as Record<string, unknown>;
    const existing = await getDb().prepare("SELECT * FROM customers WHERE id = ? AND organization_id = ?")
      .bind(id, context.organization.id).first<Record<string, unknown>>();
    if (!existing) return NextResponse.json({ error: "Müşteri bulunamadı." }, { status: 404 });
    const taxNumber = text(body.taxNumber, 20).replace(/\s/g, "");
    if (taxNumber && !/^\d{10,11}$/.test(taxNumber)) return NextResponse.json({ error: "Vergi numarası 10, T.C. kimlik numarası 11 haneli olmalıdır." }, { status: 400 });
    const status = STATUS.includes(text(body.status)) ? text(body.status) : String(existing.status);
    await getDb().batch([
      getDb().prepare(`UPDATE customers SET name = ?, company_name = ?, email = ?, phone = ?, address = ?, sector = ?,
      status = ?, total_value = ?, notes = ?, tax_number = ?, tax_office = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ?`)
      .bind(text(body.name) || String(existing.name),
        body.companyName !== undefined ? text(body.companyName) || null : existing.company_name,
        body.email !== undefined ? text(body.email) || null : existing.email,
        body.phone !== undefined ? text(body.phone) || null : existing.phone,
        body.address !== undefined ? text(body.address, 400) || null : existing.address,
        body.sector !== undefined ? text(body.sector) || null : existing.sector,
        status, Number(body.totalValue ?? existing.total_value ?? 0),
        body.notes !== undefined ? text(body.notes, 1200) || null : existing.notes,
        body.taxNumber !== undefined ? taxNumber || null : existing.tax_number, body.taxOffice !== undefined ? text(body.taxOffice) || null : existing.tax_office, id, context.organization.id),
      auditStatement(user.id, "update", "customer", id, `${existing.name} müşterisi güncellendi.`, context.organization.id),
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: "Müşteri güncellenemedi." }, { status: errorStatus(error) });
  }
}

export async function DELETE(request: Request, routeContext: { params: Promise<{ id: string }> }) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const context = await requireOrganization(request, user);
    const { id } = await routeContext.params;
    const results = await getDb().batch([
      getDb().prepare("DELETE FROM customers WHERE id = ? AND organization_id = ?").bind(id, context.organization.id),
      auditStatement(user.id, "delete", "customer", id, undefined, context.organization.id, true),
    ]);
    const removed = results[0] as { meta?: { changes?: number } };
    if (!removed.meta?.changes) return NextResponse.json({ error: "Kayıt bulunamadı." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: "Müşteri silinemedi." }, { status: errorStatus(error) });
  }
}
