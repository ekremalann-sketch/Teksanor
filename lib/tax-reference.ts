// Vergi ayarlarının türleri ve kaynaklı hatırlatmaları. Buradaki rakamlar hesaplamaya kendiliğinden girmez;
// firma ayarı kaydetmeden hiçbir kesinti uygulanmaz.
export const TAX_KINDS = ["damga", "stopaj", "tevkifat_alt_sinir"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];
export type TaxSetting = { kind: TaxKind; effective_from: string; value: number; source: string; updated_at: string; updated_by_name?: string | null };

export const TAX_LABELS: Record<TaxKind, string> = {
  damga: "Damga vergisi oranı (%)",
  stopaj: "Gelir/kurumlar vergisi stopaj oranı (%)",
  tevkifat_alt_sinir: "KDV tevkifatı alt sınırı (KDV dahil, TL)",
};

/** Kaynaklarda geçen değerler; kullanıcı kontrol edip isterse ayara alır. */
export const TAX_REFERENCES: Record<TaxKind, { text: string; value: number | null; effectiveFrom: string; source: string }[]> = {
  damga: [{ text: "Sözleşme ve hak edişlerde binde 9,48 (%0,948) olarak anılır.", value: 948, effectiveFrom: "2026-01-01", source: "PwC Türkiye damga vergisi tablosu; hakedis.org (ikincil kaynak)" }],
  stopaj: [{ text: "Yıllara yaygın inşaat ve onarım işlerinde genel oran %5; bazı raylı sistem ve gemi işlerinde %1 olarak anılır.", value: 5000, effectiveFrom: "2025-03-30", source: "Cumhurbaşkanı Kararı 9707, RG 30.03.2025; PwC ve KPMG bültenleri (ikincil kaynak)" }],
  tevkifat_alt_sinir: [
    { text: "2026 için KDV dahil 12.000 TL.", value: 1_200_000, effectiveFrom: "2026-01-01", source: "VUK Genel Tebliği 588, RG 31.12.2025/33124 (5. mükerrer)" },
    { text: "2027 rakamı için tebliğ bekleniyor. Resmî tebliğ yayımlanınca buradan girin.", value: null, effectiveFrom: "2027-01-01", source: "Tebliğ bekleniyor" },
  ],
};
