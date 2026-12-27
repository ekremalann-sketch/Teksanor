import type { AccessProfile } from "./access-rules";

type Member = { profile: AccessProfile | string; department?: string | null; field_staff?: number | null };
const fold = (value: string) => value.toLocaleLowerCase("tr-TR");

/** Saha ekibi: yönetici elle seçtiyse o geçerlidir; seçmediyse ofis ve depo birimi dışındaki çalışanlar. */
export function isFieldStaff(member: Member): boolean {
  if (member.field_staff !== null && member.field_staff !== undefined) return Boolean(member.field_staff);
  return member.profile === "employee" && !/satın ?alma|depo|ambar|stok|muhasebe|finans|insan|bilgi|satış|pazarlama|yönetim|ofis/.test(fold(member.department ?? ""));
}

/** Satın alma veya depo birimindeki kullanıcı stok ekranında yönetici gibi çalışır (tanım, giriş, düzenleme). */
export function isStockKeeper(member: Member): boolean {
  return ["employee", "manager", "it"].includes(String(member.profile)) && /satın ?alma|depo|ambar|stok/.test(fold(member.department ?? ""));
}
