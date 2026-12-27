import { ensureSchema } from "@/lib/db";
import { financeContext } from "@/lib/receivables-access";
import { ensureServiceColumns } from "@/lib/service";
import { serviceInvoiceDraft } from "@/lib/service-invoice";

export async function GET(request: Request) {
  const context = await financeContext(request);
  if (context instanceof Response) return context;
  await ensureSchema();
  await ensureServiceColumns();
  return serviceInvoiceDraft(request, context.organization, context.user.id);
}
