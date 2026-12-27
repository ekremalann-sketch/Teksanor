import { ensureSchema, getDb } from "./db";
import { TAX_KINDS, type TaxKind, type TaxSetting } from "./tax-reference";
export * from "./tax-reference";

export async function listTaxSettings(organizationId: string): Promise<TaxSetting[]> {
  await ensureSchema();
  return (await getDb().prepare(`SELECT t.kind, t.effective_from, t.value, t.source, t.updated_at, u.full_name AS updated_by_name
    FROM tax_settings t LEFT JOIN users u ON u.id = t.updated_by WHERE t.organization_id = ? ORDER BY t.kind, t.effective_from DESC`)
    .bind(organizationId).all<TaxSetting>()).results.filter((row) => (TAX_KINDS as readonly string[]).includes(row.kind));
}

/** Verilen günde geçerli ayar: başlangıcı o güne kadar olanların en yenisi. Ayar yoksa null; varsayılan oran uydurulmaz. */
export async function taxSettingOn(organizationId: string, kind: TaxKind, day: string): Promise<TaxSetting | null> {
  const row = await getDb().prepare(`SELECT kind, effective_from, value, source, updated_at FROM tax_settings
    WHERE organization_id = ? AND kind = ? AND effective_from <= ? ORDER BY effective_from DESC LIMIT 1`)
    .bind(organizationId, kind, day).first<TaxSetting>();
  // Tevkifat alt sınırı yıllıktır: geçen yılın rakamı yeni yıla taşınmaz.
  return row && kind === "tevkifat_alt_sinir" && row.effective_from.slice(0, 4) !== day.slice(0, 4) ? null : row;
}

const dateTr = (day: string) => day.split("-").reverse().join(".");
const percent = (value: number) => `%${(value / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 3 })}`;

/** Belgeye yazılacak oran kaynağı: ayardan geldiyse kaynağı ve geçerlilik tarihi, değilse elle girildiği. */
export async function taxSourceText(organizationId: string, day: string, stampRate: number, withholdingRate: number): Promise<string | null> {
  const parts: string[] = [];
  for (const [kind, label, rate] of [["damga", "Damga vergisi", stampRate], ["stopaj", "Stopaj", withholdingRate]] as const) {
    if (!rate) continue;
    const setting = await taxSettingOn(organizationId, kind, day);
    parts.push(setting?.value === rate ? `${label} ${percent(rate)}: ${setting.source} (geçerlilik ${dateTr(setting.effective_from)})` : `${label} ${percent(rate)}: elle girildi`);
  }
  return parts.join(" · ") || null;
}
