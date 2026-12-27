/** Bildirimin açacağı ekran. Panel ve ortak kabuk aynı eşlemeyi kullanır. */
export function notificationHref(entityType: string | null | undefined, entityId: string | null | undefined): string {
  const id = entityId ? encodeURIComponent(entityId) : "";
  switch (entityType) {
    case "maintenance_plan": return "/panel#panel=maintenance";
    case "hakedis_report": return id ? `/hakedis?report=${id}` : "/hakedis";
    case "receivable": return "/muhasebe";
    case "iban_change": return "/panel#panel=company";
    case "service_part": return "/servis/stok";
    default: return id ? `/servis?job=${id}` : "/servis";
  }
}
