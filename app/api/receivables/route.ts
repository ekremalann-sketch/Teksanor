import { NextResponse } from "next/server";
import { getDb, createId, auditStatement, ensureSchema } from "@/lib/db";
import { rejectCrossSiteMutation } from "@/lib/security";
import { recordRead } from "@/lib/read-audit";
import { financeContext } from "@/lib/receivables-access";
import { ensureServiceColumns } from "@/lib/service";
import { optionalCalendarDate } from "@/lib/dates";
import { todayTr } from "@/lib/format-tr";

const ALLOWED_METHODS = ["havale", "eft", "nakit", "kart", "cek", "senet", "diger"];
const MAX_CENTS = 10_000_000_000_000;
const noStore = { "Cache-Control": "private, no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
const fail = (error: string, status: number) => reply({ error }, status);

type ReceivableRow = { id: string; debtor_name: string; currency: string; amount_cents: number; paid_cents: number; due_date: string | null };
type PaymentRow = { id: string; receivable_id: string; amount_cents: number; method: string; request_id: string };

export async function GET(request: Request) {
  const context = await financeContext(request);
  if (context instanceof Response) return context;
  const { user, organization, access } = context;
  await ensureSchema();
  await ensureServiceColumns();
  const db = getDb();
  const today = todayTr();

  const [rows, payments, jobs, totals, service, payables, payableTotals, payablePayments] = await Promise.all([
    db.prepare("SELECT * FROM receivables WHERE organization_id = ? ORDER BY (paid_cents >= amount_cents), COALESCE(due_date, '9999-12-31'), created_at DESC LIMIT 300")
      .bind(organization.id).all<ReceivableRow>(),
    // Ters kayıt (iptal) kaynağını istek kimliğinden taşır: "void:<tahsilat no>".
    db.prepare(`SELECT p.*, r.debtor_name, r.description AS receivable_description, r.currency, u.full_name AS actor_name,
        EXISTS (SELECT 1 FROM receivable_payments v WHERE v.organization_id = p.organization_id AND v.request_id = 'void:' || p.id) AS voided
      FROM receivable_payments p JOIN receivables r ON r.id = p.receivable_id AND r.organization_id = p.organization_id
      LEFT JOIN users u ON u.id = p.actor_id
      WHERE p.organization_id = ? ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 200`).bind(organization.id).all<Record<string, unknown>>(),
    // Muhasebe servis işinin yalnız fatura için gereken alanlarını görür; saha notu, maliyet ve belge gösterilmez.
    db.prepare(`SELECT s.id, w.order_number, w.title, w.customer_name, s.stage, s.quote_cents, s.paid_cents, s.updated_at
      FROM service_jobs s JOIN work_orders w ON w.id = s.id AND w.organization_id = s.organization_id
      WHERE s.organization_id = ? AND s.stage IN ('accepted', 'collected')
      ORDER BY (s.paid_cents >= s.quote_cents), s.updated_at DESC LIMIT 200`).bind(organization.id).all<Record<string, unknown>>(),
    // Özet, listelenen ilk 300 kayıttan değil bütün kayıtlardan ve para birimi ayrılarak hesaplanır.
    db.prepare(`SELECT currency, SUM(amount_cents) AS total_cents, SUM(paid_cents) AS paid_cents, SUM(amount_cents - paid_cents) AS remaining_cents,
        SUM(paid_cents < amount_cents) AS open_count, SUM(paid_cents < amount_cents AND due_date IS NOT NULL AND due_date < ?) AS overdue_count
      FROM receivables WHERE organization_id = ? GROUP BY currency ORDER BY currency = 'TRY' DESC, currency`)
      .bind(today, organization.id).all<{ currency: string; total_cents: number; paid_cents: number; remaining_cents: number; open_count: number; overdue_count: number }>(),
    db.prepare("SELECT COALESCE(SUM(quote_cents - paid_cents), 0) AS cents, count(*) AS n FROM service_jobs WHERE organization_id = ? AND stage = 'accepted' AND paid_cents < quote_cents").bind(organization.id).first<{ cents: number; n: number }>(),
    // Alt yüklenici ve tedarikçi borçları ayrı tablodadır; alacak toplamlarına girmez.
    db.prepare("SELECT * FROM hakedis_payables WHERE organization_id = ? ORDER BY (paid_cents >= amount_cents), COALESCE(due_date, '9999-12-31'), created_at DESC LIMIT 300").bind(organization.id).all<ReceivableRow & { creditor_name: string }>(),
    db.prepare(`SELECT currency, SUM(amount_cents - paid_cents) AS remaining_cents, SUM(paid_cents < amount_cents) AS open_count, SUM(paid_cents < amount_cents AND due_date IS NOT NULL AND due_date < ?) AS overdue_count
      FROM hakedis_payables WHERE organization_id = ? GROUP BY currency ORDER BY currency = 'TRY' DESC, currency`).bind(today, organization.id).all<{ currency: string; remaining_cents: number; open_count: number; overdue_count: number }>(),
    db.prepare(`SELECT p.id, p.amount_cents, p.method, p.paid_on, p.note, k.creditor_name, k.currency, u.full_name AS actor_name, EXISTS (SELECT 1 FROM hakedis_payable_payments v WHERE v.organization_id = p.organization_id AND v.request_id = 'void:' || p.id) AS voided
      FROM hakedis_payable_payments p JOIN hakedis_payables k ON k.id = p.payable_id AND k.organization_id = p.organization_id LEFT JOIN users u ON u.id = p.actor_id WHERE p.organization_id = ? ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 200`).bind(organization.id).all<Record<string, unknown>>(),
  ]);

  const withStatus = <T extends ReceivableRow>(r: T) => {
    const remaining_cents = Math.max(0, r.amount_cents - r.paid_cents);
    return {
      ...r, remaining_cents,
      status: remaining_cents === 0 ? "odendi" : r.paid_cents > 0 ? "kismi" : "acik",
      overdue: remaining_cents > 0 && Boolean(r.due_date) && String(r.due_date) < today,
    };
  };
  const receivables = rows.results.map(withStatus);
  const main = totals.results.find((t) => t.currency === "TRY") ?? { total_cents: 0, paid_cents: 0, remaining_cents: 0 };
  const summary = {
    total_cents: main.total_cents, paid_cents: main.paid_cents, remaining_cents: main.remaining_cents,
    open_count: totals.results.reduce((n, t) => n + t.open_count, 0),
    overdue_count: totals.results.reduce((n, t) => n + t.overdue_count, 0),
    other_currencies: totals.results.filter((t) => t.currency !== "TRY"),
    service_remaining_cents: service?.cents ?? 0, service_open_count: service?.n ?? 0,
    today,
  };
  await recordRead(user.id, organization.id, "receivables:list");
  return reply({ payables: payables.results.map(withStatus), payableTotals: payableTotals.results, payablePayments: payablePayments.results, receivables, payments: payments.results, serviceInvoices: jobs.results, summary, profile: access.profile, canEdit: access.editModules.includes("payments"), organization: { id: organization.id, name: organization.name } });
}

export async function POST(request: Request) {
  const csrf = rejectCrossSiteMutation(request);
  if (csrf) return csrf;
  const context = await financeContext(request);
  if (context instanceof Response) return context;
  const { user, organization } = context;
  await ensureSchema();
  const db = getDb();

  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; } catch { return fail("Geçersiz JSON gövdesi.", 400); }
  if (!body || typeof body !== "object") return fail("Geçersiz JSON gövdesi.", 400);

  if (body.action === "void") return voidPayment(db, user.id, organization.id, body);
  if (body.action !== undefined && body.action !== "add") return fail("Geçersiz işlem.", 400);

  const receivableId = String(body.receivable_id ?? "").trim().slice(0, 100);
  const amountCents = typeof body.amount_cents === "number" ? body.amount_cents : Number.NaN;
  const method = String(body.method ?? "havale").trim().toLowerCase();
  const note = String(body.note ?? "").trim().slice(0, 300);
  const requestId = String(body.request_id ?? "").trim();
  if (!receivableId) return fail("Alacak kaydı seçin.", 422);
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(requestId)) return fail("İstek kimliği eksik. Sayfayı yenileyip tekrar deneyin.", 422);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_CENTS) return fail("Tahsilat tutarı sıfırdan büyük ve geçerli olmalıdır.", 422);
  if (!ALLOWED_METHODS.includes(method)) return fail("Geçersiz tahsilat yöntemi.", 422);
  let paidOn: string;
  try { paidOn = optionalCalendarDate(body.paid_on) ?? todayTr(); } catch (error) { return fail((error as Error).message, 422); }
  if (paidOn > todayTr()) return fail("İleri tarihli tahsilat kaydedilemez.", 422);

  // Aynı istek ikinci kez gelirse yeni hareket yazılmaz; aynı kimlikle farklı içerik ise hatadır, başarı sayılmaz.
  const seen = async () => {
    const row = await db.prepare("SELECT id, receivable_id, amount_cents, method, request_id FROM receivable_payments WHERE organization_id = ? AND request_id = ?").bind(organization.id, requestId).first<PaymentRow>();
    if (!row) return null;
    return row.receivable_id === receivableId && row.amount_cents === amountCents ? reply({ ok: true, id: row.id, duplicate: true }) : fail("Bu istek kimliği başka bir tahsilat için kullanılmış. Sayfayı yenileyin.", 409);
  };
  const earlier = await seen();
  if (earlier) return earlier;

  const receivable = await db.prepare("SELECT id, debtor_name, currency, amount_cents, paid_cents, due_date FROM receivables WHERE id = ? AND organization_id = ?").bind(receivableId, organization.id).first<ReceivableRow>();
  if (!receivable) return fail("Alacak kaydı bulunamadı.", 404);

  const paymentId = createId("rcp");
  let results;
  try {
    results = await db.batch([
      db.prepare(`UPDATE receivables SET paid_cents = paid_cents + ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND organization_id = ? AND paid_cents + ? <= amount_cents RETURNING paid_cents, amount_cents`).bind(amountCents, receivableId, organization.id, amountCents),
      // Hareket yalnız üstteki bakiye güncellemesi gerçekleştiyse yazılır.
      db.prepare(`INSERT INTO receivable_payments (id, organization_id, receivable_id, amount_cents, method, paid_on, note, request_id, actor_id)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`).bind(paymentId, organization.id, receivableId, amountCents, method, paidOn, note, requestId, user.id),
      auditStatement(user.id, "create", "receivable_payment", paymentId, `${receivable.debtor_name} alacağına ${(amountCents / 100).toFixed(2)} ${receivable.currency} tahsilat (${method}).`, organization.id, true),
    ]);
  } catch (error) {
    if (/UNIQUE/i.test(String(error))) return (await seen()) ?? fail("Tahsilat kaydedilemedi.", 409);
    console.error("receivables", error);
    return fail("Tahsilat kaydedilemedi.", 500);
  }
  const updated = results[0].results?.[0] as { paid_cents: number; amount_cents: number } | undefined;
  if (!updated) return (await seen()) ?? fail("Tahsilat tutarı kalan alacağı aşamaz. Güncel kalanı görmek için sayfayı yenileyin.", 409);
  return reply({ ok: true, id: paymentId, paid_cents: updated.paid_cents, remaining_cents: updated.amount_cents - updated.paid_cents });
}

/** Hatalı girilen tahsilat silinmez; gerekçeli ters kayıtla iptal edilir. Bir kayıt yalnız bir kez iptal olur. */
async function voidPayment(db: ReturnType<typeof getDb>, userId: string, organizationId: string, body: Record<string, unknown>) {
  const reason = String(body.reason ?? "").trim().slice(0, 250);
  if (reason.length < 5) return fail("İptal gerekçesi en az 5 karakter olmalıdır.", 422);
  const original = await db.prepare("SELECT id, receivable_id, amount_cents, method, request_id FROM receivable_payments WHERE id = ? AND organization_id = ? AND amount_cents > 0")
    .bind(String(body.payment_id ?? "").slice(0, 100), organizationId).first<PaymentRow>();
  if (!original) return fail("İptal edilecek tahsilat bulunamadı.", 404);
  try {
    const results = await db.batch([
      db.prepare("UPDATE receivables SET paid_cents = paid_cents - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ? AND paid_cents >= ? RETURNING id")
        .bind(original.amount_cents, original.receivable_id, organizationId, original.amount_cents),
      db.prepare(`INSERT INTO receivable_payments (id, organization_id, receivable_id, amount_cents, method, paid_on, note, request_id, actor_id)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
        .bind(createId("rcp"), organizationId, original.receivable_id, -original.amount_cents, original.method, todayTr(), `İptal: ${reason}`, `void:${original.id}`, userId),
      auditStatement(userId, "void", "receivable_payment", original.id, `Tahsilat iptal edildi (${(original.amount_cents / 100).toFixed(2)}). Gerekçe: ${reason}`, organizationId, true),
    ]);
    if (!results[0].results?.length) return fail("Tahsilat iptal edilemedi; alacak kaydı değişmiş.", 409);
    return reply({ ok: true });
  } catch (error) {
    if (/UNIQUE/i.test(String(error))) return fail("Bu tahsilat zaten iptal edilmiş.", 409);
    console.error("receivables-void", error);
    return fail("Tahsilat iptal edilemedi.", 500);
  }
}
