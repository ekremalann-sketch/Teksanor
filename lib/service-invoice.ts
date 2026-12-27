import { addAudit, getDb } from "./db";
import { buildUblInvoice } from "./einvoice";
import { todayTr } from "./format-tr";
import { serviceJob } from "./service";

const fail = (error: string, status: number) => Response.json({ error }, { status });

/**
 * Müşterinin onayladığı servis işinden muhasebe XML ön taslağı. Yetki çağıran rotada denetlenir;
 * hiçbir dış servise gönderim yapılmaz. Servis masası ve muhasebe ekranı aynı işlevi kullanır.
 */
export async function serviceInvoiceDraft(request: Request, organization: { id: string; name: string }, userId: string): Promise<Response> {
  const url = new URL(request.url);
  const job = await serviceJob(String(url.searchParams.get("id") || ""), organization.id);
  if (!job) return fail("Servis kaydı bulunamadı.", 404);
  if (!["accepted", "collected"].includes(String(job.stage))) return fail("Fatura taslağı müşteri işi onayladıktan sonra hazırlanır.", 409);
  const vat = Number(url.searchParams.get("vat") ?? 20);
  const vatMode = url.searchParams.get("vatMode") === "exclusive" ? "exclusive" : "inclusive";
  const profile = await getDb().prepare("SELECT legal_name,tax_number,tax_office,address,email FROM organization_profiles WHERE organization_id=?").bind(organization.id).first<Record<string, string | null>>();
  try {
    const xml = buildUblInvoice({
      number: String(job.order_number), issueDate: todayTr(), currency: "TRY",
      seller: { name: organization.name, legalName: profile?.legal_name, taxNumber: profile?.tax_number, taxOffice: profile?.tax_office, address: profile?.address, email: profile?.email },
      buyer: { name: String(job.customer_name || "Müşteri"), address: String(job.location || "") || null },
      lineDescription: `Servis hizmeti: ${job.title}`, netCents: Number(job.quote_cents), vatRate: vat, paidCents: Number(job.paid_cents), orderReference: String(job.order_number), vatMode,
    });
    await addAudit(userId, "export", "einvoice_draft", String(job.id), `E-fatura taslağı indirildi (KDV %${vat}).`, organization.id);
    return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": `attachment; filename="${String(job.order_number).replace(/[^A-Za-z0-9_-]/g, "")}-efatura-taslak.xml"`, "Cache-Control": "private, no-store" } });
  } catch { return fail("Taslak hazırlanamadı.", 400); }
}
