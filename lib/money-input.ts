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

/** Eksi olabilen tutar (fiyat farkı, iş eksilişi). Boş metin 0'dır; anlaşılmayan metin null döner. */
export function signedMoneyToCents(value: string): number | null {
  const text = value.trim();
  if (!text) return 0;
  const parsed = moneyToCents(text.replace(/^-\s*/, ""));
  return parsed === null ? null : text.startsWith("-") && parsed ? -parsed : parsed;
}

/**
 * Türkçe miktarı binde bire çevirir: "1.250,5", "12,125", "0.5". Üç haneli nokta grubu binliktir; "0.125" ondalıktır.
 * Boş metin 0'dır. Anlaşılmayan, eksi veya üçten çok ondalıklı metin null döner; sessizce 0 sayılmaz.
 */
export function quantityToMilli(value: string): number | null {
  const text = value.replace(/\s/g, "");
  if (!text) return 0;
  let normal: string;
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d{1,3})?$/.test(text) || /^\d+(,\d{1,3})?$/.test(text)) normal = text.replace(/\./g, "").replace(",", ".");
  else if (/^(0\.\d{1,3}|\d+\.\d{1,2})$/.test(text)) normal = text;
  else return null;
  const milli = Math.round(Number(normal) * 1000);
  return Number.isSafeInteger(milli) ? milli : null;
}

export function milliToInput(milli: number | null | undefined): string {
  return milli === null || milli === undefined ? "" : (milli / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 3 });
}
