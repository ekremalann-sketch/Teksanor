import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createId, getDb } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";
import { requireOrganization } from "@/lib/tenancy";
import { errorStatus, requireModuleAccess } from "@/lib/access";
import { nextMaintenanceDate } from "@/lib/maintenance-jobs";
import { todayTr } from "@/lib/format-tr";

const text = (value: unknown, max = 240) => String(value ?? "").trim().slice(0, max);
const statuses = new Set(["active", "maintenance", "inactive", "retired"]);

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const result = await getDb().prepare(`SELECT a.*, c.name AS customer_name,
      COUNT(mp.id) AS maintenance_count,
      MIN(CASE WHEN mp.status = 'active' THEN mp.next_due_date END) AS next_maintenance_date
      FROM assets a LEFT JOIN maintenance_plans mp ON mp.asset_id = a.id AND mp.organization_id = a.organization_id
      LEFT JOIN customers c ON c.id = a.customer_id AND c.organization_id = a.organization_id
      WHERE a.organization_id = ? GROUP BY a.id ORDER BY a.name COLLATE NOCASE`)
      .bind(organization.id).all();
    return NextResponse.json({ assets: result.results });
  } catch (error) {
    return NextResponse.json({ error: "Varlıklar alınamadı." }, { status: 403 });
  }
}

export async function POST(request: Request) {
  const rejected = rejectCrossSiteMutation(request); if (rejected) return rejected;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  try {
    const { organization } = await requireOrganization(request, user);
    const body = await request.json() as Record<string, unknown>;
    const name = text(body.name);
    if (!name) return NextResponse.json({ error: "Varlık adı gereklidir." }, { status: 400 });
    const customerId = text(body.customerId, 100) || null;
    if (customerId && !await getDb().prepare("SELECT id FROM customers WHERE id = ? AND organization_id = ?").bind(customerId, organization.id).first()) return NextResponse.json({ error: "Seçilen müşteri bu firmada bulunamadı." }, { status: 404 });
    const count = await getDb().prepare("SELECT COUNT(*) AS c FROM assets WHERE organization_id = ?").bind(organization.id).first<{ c: number }>();
    const assetCode = text(body.assetCode, 40) || `VRL-${String((count?.c ?? 0) + 1).padStart(4, "0")}`;
    const status = statuses.has(text(body.status)) ? text(body.status) : "active";
    const id = createId("asset");
    const statements = [getDb().prepare(`INSERT INTO assets
      (id, organization_id, asset_code, name, category, brand, model, serial_number, location, status,
       responsible_name, purchase_date, warranty_end, notes, created_by, customer_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, organization.id, assetCode, name, text(body.category) || "Ekipman", text(body.brand) || null,
        text(body.model) || null, text(body.serialNumber) || null, text(body.location) || null, status,
        text(body.responsibleName) || null, text(body.purchaseDate, 20) || null, text(body.warrantyEnd, 20) || null,
        text(body.notes, 1500) || null, user.id, customerId)];
    const audit = (entity: string, entityId: string, details: string) => getDb().prepare("INSERT INTO audit_logs (id,user_id,action,entity_type,entity_id,details,organization_id) VALUES (?,?,'create',?,?,?,?)")
      .bind(createId("audit"), user.id, entity, entityId, details, organization.id);
    statements.push(audit("asset", id, `${assetCode} varlığı oluşturuldu.`));
    // Firma tanımlı ekipman türünün varsayılan bakım sıklığı varsa ve kullanıcı isterse bakım planı da açılır.
    let planId: string | null = null;
    if (body.autoPlan === true || body.autoPlan === "on") {
      await requireModuleAccess(user, organization, "maintenance", "edit");
      const type = await getDb().prepare("SELECT name, default_frequency_type AS ft, default_frequency_value AS fv, checklist_text AS cl FROM asset_types WHERE organization_id = ? AND name = ?")
        .bind(organization.id, text(body.category)).first<{ name: string; ft: string | null; fv: number | null; cl: string | null }>();
      if (!type?.ft || !type.fv) return NextResponse.json({ error: "Otomatik bakım için bakım sıklığı tanımlanmış bir ekipman türü seçin." }, { status: 400 });
      if (type.ft && type.fv) {
        planId = createId("maint");
        const due = nextMaintenanceDate(todayTr(), type.ft, type.fv);
        statements.push(getDb().prepare(`INSERT INTO maintenance_plans (id,organization_id,asset_id,title,frequency_type,frequency_value,next_due_date,assigned_to,checklist_text,status,created_by)
          VALUES (?,?,?,?,?,?,?,?,?,'active',?)`).bind(planId, organization.id, id, `${type.name} periyodik bakımı`, type.ft, type.fv, due,
          text(body.responsibleName) || null, type.cl, user.id));
        statements.push(audit("maintenance_plan", planId, `${assetCode} için ${type.name} bakım planı otomatik açıldı.`));
      }
    }
    await getDb().batch(statements);
    return NextResponse.json({ ok: true, id, assetCode, planId });
  } catch (error) {
    return NextResponse.json({ error: /UNIQUE/i.test(String(error)) ? "Bu ekipman kodu zaten kullanılıyor." : "Ekipman oluşturulamadı." }, { status: errorStatus(error) });
  }
}
