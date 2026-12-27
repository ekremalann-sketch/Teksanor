import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { requireOrganization } from "@/lib/tenancy";
import { getMemberAccess } from "@/lib/access";
import { getDb, createId, auditStatement, ensureSchema } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";
import { recordRead } from "@/lib/read-audit";

const FINANCE_ROLES = ["owner", "company_admin", "ceo", "manager", "finance"];
const ALLOWED_METHODS = ["havale", "eft", "nakit", "kart", "cek", "senet", "diger"];

type ReceivableRow = {
  id: string;
  organization_id: string;
  source_type: string;
  source_id: string;
  contract_id: string | null;
  debtor_name: string;
  description: string;
  currency: string;
  amount_cents: number;
  paid_cents: number;
  due_date: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export async function GET(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  let organization;
  try {
    ({ organization } = await requireOrganization(request, user));
  } catch {
    return NextResponse.json({ error: "Erişim reddedildi." }, { status: 403 });
  }
  const access = await getMemberAccess(user, organization);
  if (!FINANCE_ROLES.includes(access.profile)) {
    return NextResponse.json({ error: "Alacak ve muhasebe kayıtları için finans veya yönetici yetkisi gerekir." }, { status: 403 });
  }
  await ensureSchema();
  const db = getDb();
  const todayTr = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" });

  const [recRows, payRows, billableJobs] = await Promise.all([
    db.prepare("SELECT * FROM receivables WHERE organization_id = ? ORDER BY COALESCE(due_date, '9999-12-31') ASC, created_at DESC LIMIT 300")
      .bind(organization.id).all<ReceivableRow>(),
    db.prepare("SELECT p.*, r.debtor_name, r.description AS receivable_description, r.currency FROM receivable_payments p JOIN receivables r ON r.id = p.receivable_id WHERE p.organization_id = ? ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 200")
      .bind(organization.id).all<Record<string, unknown>>(),
    db.prepare(`SELECT s.id, w.order_number, w.title, w.customer_name, s.stage, s.quote_cents, s.paid_cents, s.updated_at
      FROM service_jobs s JOIN work_orders w ON w.id = s.id AND w.organization_id = s.organization_id
      WHERE s.organization_id = ? AND s.stage IN ('accepted', 'collected')
      ORDER BY s.updated_at DESC LIMIT 100`).bind(organization.id).all<Record<string, unknown>>().catch(() => ({ results: [] })),
  ]);

  const receivables = recRows.results.map((r) => {
    const remaining_cents = Math.max(0, Number(r.amount_cents) - Number(r.paid_cents));
    const status = remaining_cents === 0 ? "odendi" : Number(r.paid_cents) > 0 ? "kismi" : "acik";
    const overdue = remaining_cents > 0 && Boolean(r.due_date) && String(r.due_date) < todayTr;
    return { ...r, remaining_cents, status, overdue };
  });

  const summary = {
    total_cents: receivables.reduce((s, r) => s + Number(r.amount_cents), 0),
    paid_cents: receivables.reduce((s, r) => s + Number(r.paid_cents), 0),
    remaining_cents: receivables.reduce((s, r) => s + r.remaining_cents, 0),
    open_count: receivables.filter((r) => r.remaining_cents > 0).length,
    overdue_count: receivables.filter((r) => r.overdue).length,
    today: todayTr,
  };

  await recordRead(user.id, organization.id, "receivables:list");
  return NextResponse.json(
    { receivables, payments: payRows.results, serviceInvoices: billableJobs.results, summary, profile: access.profile },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request: Request) {
  const csrf = rejectCrossSiteMutation(request);
  if (csrf) return csrf;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: "Oturum gerekli." }, { status: 401 });
  let organization;
  try {
    ({ organization } = await requireOrganization(request, user));
  } catch {
    return NextResponse.json({ error: "Erişim reddedildi." }, { status: 403 });
  }
  const access = await getMemberAccess(user, organization);
  if (!FINANCE_ROLES.includes(access.profile)) {
    return NextResponse.json({ error: "Tahsilat kaydı için finans veya yönetici yetkisi gerekir." }, { status: 403 });
  }
  await ensureSchema();
  const db = getDb();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Geçersiz JSON gövdesi." }, { status: 400 });
  }

  const receivableId = String(body.receivable_id || "").trim();
  const amountCents = Math.round(Number(body.amount_cents ?? 0));
  const method = String(body.method || "havale").trim().toLowerCase();
  const paidOn = String(body.paid_on || new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" })).trim();
  const note = String(body.note || "").trim().slice(0, 300);
  const requestId = String(body.request_id || createId("req")).trim().slice(0, 120);

  if (!receivableId) return NextResponse.json({ error: "Alacak kaydı seçin." }, { status: 422 });
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return NextResponse.json({ error: "Tahsilat tutarı sıfırdan büyük olmalıdır." }, { status: 422 });
  }
  if (!ALLOWED_METHODS.includes(method)) {
    return NextResponse.json({ error: "Geçersiz tahsilat yöntemi." }, { status: 422 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
    return NextResponse.json({ error: "Tahsilat tarihi YYYY-AA-GG biçiminde olmalıdır." }, { status: 422 });
  }

  const existing = await db.prepare("SELECT id, receivable_id, amount_cents FROM receivable_payments WHERE organization_id = ? AND request_id = ?")
    .bind(organization.id, requestId).first<{ id: string; receivable_id: string; amount_cents: number }>();
  if (existing) {
    return NextResponse.json({ ok: true, id: existing.id, duplicate: true }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const rec = await db.prepare("SELECT * FROM receivables WHERE id = ? AND organization_id = ?")
    .bind(receivableId, organization.id).first<ReceivableRow>();
  if (!rec) return NextResponse.json({ error: "Alacak kaydı bulunamadı." }, { status: 404 });
  if (Number(rec.paid_cents) + amountCents > Number(rec.amount_cents)) {
    return NextResponse.json({ error: "Tahsilat tutarı kalan alacağı aşamaz." }, { status: 409 });
  }

  const paymentId = createId("rcp");
  try {
    const res = await db.batch([
      db.prepare(`UPDATE receivables SET paid_cents = paid_cents + ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND organization_id = ? AND paid_cents + ? <= amount_cents RETURNING id, paid_cents, amount_cents`)
        .bind(amountCents, receivableId, organization.id, amountCents),
      db.prepare(`INSERT INTO receivable_payments (id, organization_id, receivable_id, amount_cents, method, paid_on, note, request_id, actor_id)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM receivables WHERE id = ? AND organization_id = ? AND paid_cents <= amount_cents)`)
        .bind(paymentId, organization.id, receivableId, amountCents, method, paidOn, note, requestId, user.id, receivableId, organization.id),
      auditStatement(user.id, "create", "receivable_payment", paymentId, `${rec.debtor_name} alacağına ${(amountCents / 100).toFixed(2)} ${rec.currency} tahsilat (${method}).`, organization.id, true),
    ]);
    const updated = (res[0] as { results?: Array<{ id: string; paid_cents: number; amount_cents: number }> })?.results?.[0];
    if (!updated) {
      return NextResponse.json({ error: "Tahsilat tutarı kalan alacağı aşıyor veya eşzamanlı işlemle değişti." }, { status: 409 });
    }
    return NextResponse.json({ ok: true, id: paymentId, paid_cents: updated.paid_cents, remaining_cents: updated.amount_cents - updated.paid_cents }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const msg = String(err);
    if (/UNIQUE.*request_id/i.test(msg)) {
      return NextResponse.json({ ok: true, duplicate: true }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ error: "Tahsilat kaydedilemedi." }, { status: 409 });
  }
}
