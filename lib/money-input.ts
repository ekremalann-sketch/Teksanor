/**
 * Türkçe yazılmış tutarı kuruşa çevirir: "10.000", "10.000,50", "10000,5", "1234.56".
 * Tek noktanın ardından tam üç hane varsa nokta binlik ayırıcıdır; "10.000" on bin liradır, on lira değil.
 */
export function moneyToCents(value: string): number | null {
  const text = value.replace(/[\s₺]|TL$/gi, "");
  let normal: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text) || /^\d+(,\d{1,2})?$/.test(text)) normal = text.replace(/\./g, "").replace(",", ".");
  else if (/^\d+\.\d{1,2}$/.test(text)) normal = text;
  else return null;
  const cents = Math.round(Number(normal) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Kuruşu giriş kutusuna Türkçe biçimde yazar: 1234567 → "12.345,67". */
export function centsToInput(cents: number): string {
  return (cents / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
