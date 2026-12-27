// Sunucu zamanları UTC'dir ("YYYY-AA-GG SS:DD:SS"). Ekran, müşteri sayfası ve çıktılar hep Türkiye saatini gösterir.
const ZONE = "Europe/Istanbul";

export function parseUtc(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value) ? `${value.replace(" ", "T")}Z` : value;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTimeTr(value: string | null | undefined): string {
  const date = parseUtc(value);
  return date ? date.toLocaleString("tr-TR", { timeZone: ZONE, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}

/** Yalnız gün taşıyan değer (YYYY-AA-GG) saat dilimine göre kaydırılmaz. */
export function formatDateTr(value: string | null | undefined): string {
  if (!value) return "";
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) return `${day[3]}.${day[2]}.${day[1]}`;
  const date = parseUtc(value);
  return date ? date.toLocaleDateString("tr-TR", { timeZone: ZONE, day: "2-digit", month: "2-digit", year: "numeric" }) : value;
}

/** Türkiye'de bugünün tarihi (YYYY-AA-GG). */
export function todayTr(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: ZONE });
}

/** Tarayıcının İngilizce ağ hatasını ("Failed to fetch" vb.) anlaşılır iletiye çevirir. */
export function errorText(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  if (error.name === "TypeError" || /failed to fetch|networkerror|load failed|network request failed/i.test(error.message)) return "Bağlantı kurulamadı. İnternetinizi kontrol edip yeniden deneyin.";
  return error.message;
}
