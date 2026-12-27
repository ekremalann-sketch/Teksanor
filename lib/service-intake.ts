// Talebin geldiği kanal ve öncelik: form, liste ve raporlar aynı adları kullanır.
export const CHANNELS: Record<string, string> = { telefon: "Telefon", whatsapp: "WhatsApp", eposta: "E-posta", yerinde: "Yerinde / bayi", web: "İnternet sitesi", bakim: "Bakım planı", diger: "Diğer" };
export const PRIORITIES: Record<string, string> = { low: "Düşük", normal: "Normal", high: "Yüksek", critical: "Acil" };

export const cleanChannel = (value: unknown): string | null => (typeof value === "string" && value in CHANNELS ? value : null);
export const cleanPriority = (value: unknown): string => (typeof value === "string" && value in PRIORITIES ? value : "normal");
