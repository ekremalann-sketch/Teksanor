import ExcelJS from "exceljs";
import {
  formatPercentTr,
  hakedisStatusLabel,
  tevkifatLabel,
  type HakedisDetailBundle,
} from "./hakedis";
import { formatIban } from "./org-branding";

const FORMULA_LEAD = /^[=+\-@\t\r]/;

/**
 * Excel formül enjeksiyonuna karşı kullanıcı metinlerini etkisizleştirir.
 */
export function sanitizeExcelCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value).replace(/\0/g, "");
  if (!text) return "";
  if (FORMULA_LEAD.test(text) || FORMULA_LEAD.test(text.trimStart())) {
    return `'${text}`;
  }
  return text;
}

function currencyFormat(currency: string): string {
  if (currency === "USD") return '"$"#,##0.00';
  if (currency === "EUR") return '"€"#,##0.00';
  return '#,##0.00" ₺"';
}

function parseBrandArgb(brandColor: string | null | undefined): string {
  if (brandColor && /^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
    return `FF${brandColor.slice(1).toUpperCase()}`;
  }
  return "FF0A172A";
}

function extractExcelLogo(dataUrl: string | null | undefined): { base64: string; extension: "png" | "jpeg" } | null {
  if (!dataUrl) return null;
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  return {
    extension: match[1].toLowerCase() as "png" | "jpeg",
    base64: match[2],
  };
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD5DFEA" } },
  left: { style: "thin", color: { argb: "FFD5DFEA" } },
  bottom: { style: "thin", color: { argb: "FFD5DFEA" } },
  right: { style: "thin", color: { argb: "FFD5DFEA" } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF0A172A" } },
  left: { style: "thin", color: { argb: "FFD5DFEA" } },
  bottom: { style: "double", color: { argb: "FF0A172A" } },
  right: { style: "thin", color: { argb: "FFD5DFEA" } },
};

function styleHeaderRow(row: ExcelJS.Row, brandArgb: string) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: brandArgb } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10, name: "Calibri" };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = THIN_BORDER;
  });
}

function applyPrintSetup(sheet: ExcelJS.Worksheet, landscape = false) {
  sheet.pageSetup = {
    paperSize: 9, // A4
    orientation: landscape ? "landscape" : "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
  };
}

export async function buildHakedisWorkbook(bundle: HakedisDetailBundle): Promise<Uint8Array> {
  const { report, contract, measurements, totals, branding } = bundle;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = sanitizeExcelCell(branding.legal_name || "Teksanor");
  workbook.created = new Date();
  workbook.modified = new Date();

  const brandArgb = parseBrandArgb(branding.brand_color);
  const moneyFmt = currencyFormat(contract.currency);
  const logoSpec = extractExcelLogo(branding.logo_data_url);
  const logoImageId = logoSpec ? workbook.addImage({ base64: logoSpec.base64, extension: logoSpec.extension }) : null;

  // ---------------------------------------------------------------------------
  // 1. KAPAK
  // ---------------------------------------------------------------------------
  const kapak = workbook.addWorksheet("Kapak");
  applyPrintSetup(kapak, false);
  kapak.columns = [
    { width: 28 },
    { width: 34 },
    { width: 24 },
    { width: 24 },
  ];

  if (logoImageId !== null) {
    kapak.addImage(logoImageId, {
      tl: { col: 0, row: 0 },
      ext: { width: 140, height: 52 },
    });
    kapak.getRow(1).height = 22;
    kapak.getRow(2).height = 22;
    kapak.getRow(3).height = 22;
  }

  kapak.mergeCells("B1:D1");
  kapak.getCell("B1").value = sanitizeExcelCell(branding.legal_name || contract.contractor_name || "Yüklenici Firma");
  kapak.getCell("B1").font = { bold: true, size: 15, color: { argb: brandArgb }, name: "Calibri" };
  kapak.getCell("B1").alignment = { horizontal: "right", vertical: "middle" };

  kapak.mergeCells("B2:D2");
  kapak.getCell("B2").value = sanitizeExcelCell(
    [branding.tax_office ? `V.D.: ${branding.tax_office}` : "", branding.tax_number ? `VKN: ${branding.tax_number}` : ""]
      .filter(Boolean)
      .join(" · "),
  );
  kapak.getCell("B2").font = { size: 9, color: { argb: "FF4F6178" }, name: "Calibri" };
  kapak.getCell("B2").alignment = { horizontal: "right", vertical: "middle" };

  kapak.mergeCells("B3:D3");
  kapak.getCell("B3").value = sanitizeExcelCell(
    [branding.bank_name, formatIban(branding.iban)].filter(Boolean).join(" · "),
  );
  kapak.getCell("B3").font = { size: 9, color: { argb: "FF4F6178" }, name: "Calibri" };
  kapak.getCell("B3").alignment = { horizontal: "right", vertical: "middle" };

  kapak.addRow([]);
  const titleRow = kapak.addRow([`RESMİ HAK EDİŞ RAPORU — HAK EDİŞ NO: ${report.hakedis_no}`]);
  kapak.mergeCells(`A${titleRow.number}:D${titleRow.number}`);
  titleRow.height = 30;
  titleRow.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: brandArgb } };
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: "FFFFFFFF" }, name: "Calibri" };
  titleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };

  kapak.addRow([]);
  const metaRows: Array<[string, string, string, string]> = [
    ["İşveren / İdare", sanitizeExcelCell(contract.employer_name), "İşveren VKN", sanitizeExcelCell(contract.employer_tax_no || "—")],
    ["Yüklenici Firma", sanitizeExcelCell(contract.contractor_name || branding.legal_name || "—"), "Sözleşme No", sanitizeExcelCell(contract.contract_no)],
    ["İşin Adı", sanitizeExcelCell(contract.title), "Sözleşme Tarihi", sanitizeExcelCell(contract.contract_date || "—")],
    ["Hak Ediş Dönemi", `${sanitizeExcelCell(report.period_start)} – ${sanitizeExcelCell(report.period_end)}`, "Durum", hakedisStatusLabel(report.status)],
    ["Para Birimi", contract.currency, "Gerçekleşme Oranı", formatPercentTr(totals.contractCompletionPct)],
    ["Adres", sanitizeExcelCell(branding.address || "—"), "IBAN", sanitizeExcelCell(formatIban(branding.iban) || "—")],
  ];

  for (const [k1, v1, k2, v2] of metaRows) {
    const r = kapak.addRow([k1, v1, k2, v2]);
    r.height = 22;
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true };
      if (col === 1 || col === 3) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4F7FB" } };
        cell.font = { bold: true, size: 10, color: { argb: "FF102035" }, name: "Calibri" };
      } else {
        cell.font = { size: 10, color: { argb: "FF102035" }, name: "Calibri" };
      }
    });
  }

  kapak.addRow([]);
  const highlightHeader = kapak.addRow(["ÖZET MALİ GÖSTERGE", "TUTAR"]);
  kapak.mergeCells(`B${highlightHeader.number}:D${highlightHeader.number}`);
  styleHeaderRow(highlightHeader, brandArgb);

  const kapakMoneyRows: Array<[string, number, boolean]> = [
    ["Sözleşme Bedeli", contract.contract_amount_cents / 100, false],
    ["Kümülatif Yapılan İş Tutarı", totals.cumulativeGrossCents / 100, false],
    ["Bu Dönem Hak Ediş Tutarı (KDV Hariç)", totals.subtotalWithPriceDiffCents / 100, false],
    [`Tahakkuk Eden KDV (%${totals.vatRate}, Tevkifat ${tevkifatLabel(totals.tevkifatNum)} sonrası)`, totals.payableVatCents / 100, false],
    ["Toplam Kesintiler (Teminat + Avans + Diğer)", totals.totalDeductionsCents / 100, false],
    ["NET ÖDENECEK HAK EDİŞ TUTARI", totals.netPayableCents / 100, true],
  ];
  for (const [label, amount, isTotal] of kapakMoneyRows) {
    const r = kapak.addRow([label, amount]);
    kapak.mergeCells(`B${r.number}:D${r.number}`);
    r.height = isTotal ? 26 : 21;
    r.getCell(1).font = { bold: isTotal, size: isTotal ? 11 : 10, color: { argb: "FF102035" }, name: "Calibri" };
    r.getCell(2).numFmt = moneyFmt;
    r.getCell(2).font = { bold: isTotal, size: isTotal ? 12 : 10, color: { argb: isTotal ? brandArgb : "FF102035" }, name: "Calibri" };
    r.getCell(2).alignment = { horizontal: "right", vertical: "middle" };
    r.eachCell((cell) => {
      cell.border = isTotal ? TOTAL_BORDER : THIN_BORDER;
      if (isTotal) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
    });
  }

  // ---------------------------------------------------------------------------
  // 2. İCMAL
  // ---------------------------------------------------------------------------
  const icmal = workbook.addWorksheet("İcmal");
  applyPrintSetup(icmal, false);
  icmal.columns = [
    { width: 8 },
    { width: 48 },
    { width: 18 },
    { width: 22 },
  ];

  if (logoImageId !== null) {
    icmal.addImage(logoImageId, { tl: { col: 0, row: 0 }, ext: { width: 120, height: 44 } });
    icmal.getRow(1).height = 24;
    icmal.getRow(2).height = 22;
  }
  icmal.mergeCells("B1:D1");
  icmal.getCell("B1").value = `HAK EDİŞ İCMALİ — NO: ${report.hakedis_no}`;
  icmal.getCell("B1").font = { bold: true, size: 14, color: { argb: brandArgb }, name: "Calibri" };
  icmal.getCell("B1").alignment = { horizontal: "right", vertical: "middle" };

  icmal.mergeCells("B2:D2");
  icmal.getCell("B2").value = sanitizeExcelCell(`${contract.contract_no} · ${contract.title}`);
  icmal.getCell("B2").font = { size: 10, color: { argb: "FF4F6178" }, name: "Calibri" };
  icmal.getCell("B2").alignment = { horizontal: "right", vertical: "middle" };

  icmal.addRow([]);
  const icmalHead = icmal.addRow(["Sıra", "İcmal Kalemi", "Oran / Bilgi", `Tutar (${contract.currency})`]);
  styleHeaderRow(icmalHead, brandArgb);

  const neg = (cents: number) => (cents === 0 ? 0 : -cents / 100);
  const icmalLines: Array<[string, string, string, number, boolean]> = [
    ["1", "Sözleşme Tutarı", "%100,00", contract.contract_amount_cents / 100, false],
    ["2", "Önceki Hak Edişler Kümülatif Tutarı", "—", totals.prevCumulativeCents / 100, false],
    ["3", "Bu Dönem Yapılan İş Tutarı", "—", totals.currentGrossCents / 100, false],
    ["4", "Toplam Kümülatif Yapılan İş Tutarı", formatPercentTr(totals.contractCompletionPct), totals.cumulativeGrossCents / 100, true],
    ["5", "Fiyat Farkı", "—", totals.priceDiffCents / 100, false],
    ["6", "Bu Dönem Hak Ediş Toplamı (KDV Matrahı)", "—", totals.subtotalWithPriceDiffCents / 100, true],
    ["7", "Hesaplanan KDV", `%${totals.vatRate}`, totals.vatCents / 100, false],
    ["8", "KDV Tevkifatı (İdarece Kesilen)", tevkifatLabel(totals.tevkifatNum), neg(totals.tevkifatCents), false],
    ["9", "Ödenecek KDV (Yükleniciye)", "—", totals.payableVatCents / 100, false],
    ["10", "Kesin Teminat / Nakit Kesinti", formatPercentTr(totals.retentionBps / 100), neg(totals.retentionCents), false],
    ["11", "Avans Mahsubu", "—", neg(totals.advanceDeductionCents), false],
    ["12", "Ceza / SGK / Diğer Kesintiler", "—", neg(totals.penaltyDeductionCents), false],
    ["13", "Toplam Kesintiler", "—", neg(totals.totalDeductionsCents), true],
    ["14", "NET ÖDENECEK HAK EDİŞ TUTARI", contract.currency, totals.netPayableCents / 100, true],
  ];

  for (const [no, name, info, amount, bold] of icmalLines) {
    const r = icmal.addRow([no, name, info, amount]);
    r.height = no === "14" ? 26 : 20;
    r.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    r.getCell(3).alignment = { horizontal: "center", vertical: "middle" };
    r.getCell(4).numFmt = moneyFmt;
    r.getCell(4).alignment = { horizontal: "right", vertical: "middle" };
    r.eachCell((cell) => {
      cell.border = no === "14" ? TOTAL_BORDER : THIN_BORDER;
      cell.font = { bold, size: no === "14" ? 11 : 10, color: { argb: "FF102035" }, name: "Calibri" };
      if (no === "14") {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
      } else if (bold) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4F7FB" } };
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 3. YEŞİL DEFTER
  // ---------------------------------------------------------------------------
  const yesil = workbook.addWorksheet("Yeşil Defter");
  applyPrintSetup(yesil, true);
  yesil.columns = [
    { width: 14 },
    { width: 34 },
    { width: 10 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 16 },
    { width: 18 },
    { width: 14 },
  ];

  const yesilTitle = yesil.addRow([`YEŞİL DEFTER — ${sanitizeExcelCell(contract.contract_no)} / HAK EDİŞ NO: ${report.hakedis_no}`]);
  yesil.mergeCells(`A${yesilTitle.number}:J${yesilTitle.number}`);
  yesilTitle.height = 24;
  yesilTitle.getCell(1).font = { bold: true, size: 12, color: { argb: brandArgb }, name: "Calibri" };

  const yesilHead = yesil.addRow([
    "Poz No",
    "İş Kalemi Tanımı",
    "Birim",
    "Sözleşme Miktarı",
    "Önceki Miktar",
    "Bu Dönem Miktarı",
    "Kümülatif Miktar",
    "Birim Fiyat",
    "Kümülatif Tutar",
    "Gerçekleşme %",
  ]);
  styleHeaderRow(yesilHead, brandArgb);

  for (const m of measurements) {
    const pct = m.contract_qty_milli > 0 ? m.cumulative_qty_milli / m.contract_qty_milli : 0;
    const r = yesil.addRow([
      sanitizeExcelCell(m.poz_no),
      sanitizeExcelCell(m.description),
      sanitizeExcelCell(m.unit),
      m.contract_qty_milli / 1000,
      m.prev_qty_milli / 1000,
      m.current_qty_milli / 1000,
      m.cumulative_qty_milli / 1000,
      m.unit_price_cents / 100,
      m.cumulative_amount_cents / 100,
      pct,
    ]);
    r.height = 20;
    r.getCell(3).alignment = { horizontal: "center" };
    for (const colIdx of [4, 5, 6, 7]) {
      r.getCell(colIdx).numFmt = "#,##0.000";
      r.getCell(colIdx).alignment = { horizontal: "right" };
    }
    r.getCell(8).numFmt = moneyFmt;
    r.getCell(9).numFmt = moneyFmt;
    r.getCell(10).numFmt = "0.00%";
    r.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.font = { size: 10, name: "Calibri", color: { argb: "FF102035" } };
    });
  }

  const yesilTotal = yesil.addRow([
    "",
    "TOPLAM KÜMÜLATİF TUTAR",
    "",
    "",
    "",
    "",
    "",
    "",
    totals.cumulativeGrossCents / 100,
    totals.contractCompletionPct / 100,
  ]);
  yesilTotal.height = 24;
  yesilTotal.getCell(9).numFmt = moneyFmt;
  yesilTotal.getCell(10).numFmt = "0.00%";
  yesilTotal.eachCell((cell) => {
    cell.border = TOTAL_BORDER;
    cell.font = { bold: true, size: 10, name: "Calibri", color: { argb: "FF102035" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
  });

  // ---------------------------------------------------------------------------
  // 4. METRAJ
  // ---------------------------------------------------------------------------
  const metraj = workbook.addWorksheet("Metraj");
  applyPrintSetup(metraj, true);
  metraj.columns = [
    { width: 14 },
    { width: 36 },
    { width: 10 },
    { width: 16 },
    { width: 16 },
    { width: 18 },
    { width: 32 },
  ];

  const metrajTitle = metraj.addRow([`BU DÖNEM METRAJ CETVELİ — ${sanitizeExcelCell(report.period_start)} / ${sanitizeExcelCell(report.period_end)}`]);
  metraj.mergeCells(`A${metrajTitle.number}:G${metrajTitle.number}`);
  metrajTitle.height = 24;
  metrajTitle.getCell(1).font = { bold: true, size: 12, color: { argb: brandArgb }, name: "Calibri" };

  const metrajHead = metraj.addRow([
    "Poz No",
    "İş Kalemi",
    "Birim",
    "Bu Dönem Miktarı",
    "Birim Fiyat",
    "Bu Dönem Tutarı",
    "Metraj Notu / Mahal",
  ]);
  styleHeaderRow(metrajHead, brandArgb);

  for (const m of measurements) {
    const r = metraj.addRow([
      sanitizeExcelCell(m.poz_no),
      sanitizeExcelCell(m.description),
      sanitizeExcelCell(m.unit),
      m.current_qty_milli / 1000,
      m.unit_price_cents / 100,
      m.current_amount_cents / 100,
      sanitizeExcelCell(m.note || ""),
    ]);
    r.height = 20;
    r.getCell(3).alignment = { horizontal: "center" };
    r.getCell(4).numFmt = "#,##0.000";
    r.getCell(5).numFmt = moneyFmt;
    r.getCell(6).numFmt = moneyFmt;
    r.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.font = { size: 10, name: "Calibri", color: { argb: "FF102035" } };
    });
  }

  const metrajTotal = metraj.addRow(["", "BU DÖNEM METRAJ TOPLAMI", "", "", "", totals.currentGrossCents / 100, ""]);
  metrajTotal.height = 24;
  metrajTotal.getCell(6).numFmt = moneyFmt;
  metrajTotal.eachCell((cell) => {
    cell.border = TOTAL_BORDER;
    cell.font = { bold: true, size: 10, name: "Calibri", color: { argb: "FF102035" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
  });

  // ---------------------------------------------------------------------------
  // 5. KESİNTİ VE İMZA
  // ---------------------------------------------------------------------------
  const imza = workbook.addWorksheet("Kesinti ve İmza");
  applyPrintSetup(imza, false);
  imza.columns = [
    { width: 30 },
    { width: 30 },
    { width: 30 },
  ];

  const imzaTitle = imza.addRow([`KESİNTİ DÖKÜMÜ VE RESMİ İMZA TUTANAĞI — HAK EDİŞ NO: ${report.hakedis_no}`]);
  imza.mergeCells(`A${imzaTitle.number}:C${imzaTitle.number}`);
  imzaTitle.height = 24;
  imzaTitle.getCell(1).font = { bold: true, size: 12, color: { argb: brandArgb }, name: "Calibri" };

  const dedHead = imza.addRow(["Kesinti Kalemi", "Oran / Açıklama", `Tutar (${contract.currency})`]);
  styleHeaderRow(dedHead, brandArgb);

  const dedRows: Array<[string, string, number, boolean]> = [
    ["KDV Tevkifatı", tevkifatLabel(totals.tevkifatNum), totals.tevkifatCents / 100, false],
    ["Teminat Kesintisi", formatPercentTr(totals.retentionBps / 100), totals.retentionCents / 100, false],
    ["Avans Mahsubu", "Sözleşme avans düşümü", totals.advanceDeductionCents / 100, false],
    ["Ceza / SGK / Diğer Kesintiler", sanitizeExcelCell(report.notes || "—"), totals.penaltyDeductionCents / 100, false],
    ["TOPLAM KESİNTİ (Tevkifat Hariç)", "Net ödemeden düşülen", totals.totalDeductionsCents / 100, true],
    ["NET ÖDENECEK TUTAR", sanitizeExcelCell(formatIban(branding.iban) || "IBAN belirtilmedi"), totals.netPayableCents / 100, true],
  ];

  for (const [k, desc, amount, bold] of dedRows) {
    const r = imza.addRow([k, desc, amount]);
    r.height = bold ? 24 : 20;
    r.getCell(3).numFmt = moneyFmt;
    r.getCell(3).alignment = { horizontal: "right" };
    r.eachCell((cell) => {
      cell.border = bold ? TOTAL_BORDER : THIN_BORDER;
      cell.font = { bold, size: 10, name: "Calibri", color: { argb: "FF102035" } };
      if (bold) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
    });
  }

  imza.addRow([]);
  imza.addRow([]);
  const sigHeader = imza.addRow(["HAZIRLAYAN", "KONTROL EDEN", "ONAYLAYAN"]);
  styleHeaderRow(sigHeader, brandArgb);

  const sigNames = imza.addRow([
    sanitizeExcelCell(report.prepared_by_name || "—"),
    sanitizeExcelCell(report.submitted_by_name || "—"),
    sanitizeExcelCell(report.decided_by_name || branding.signatory_name || "—"),
  ]);
  sigNames.height = 22;
  sigNames.eachCell((c) => {
    c.alignment = { horizontal: "center", vertical: "middle" };
    c.font = { bold: true, size: 10, name: "Calibri" };
    c.border = THIN_BORDER;
  });

  const sigTitles = imza.addRow([
    "Hak Ediş Hazırlama",
    "Teknik / Mali Kontrol",
    sanitizeExcelCell(branding.signatory_title || "Yetkili Onay"),
  ]);
  sigTitles.height = 20;
  sigTitles.eachCell((c) => {
    c.alignment = { horizontal: "center", vertical: "middle" };
    c.font = { size: 9, color: { argb: "FF4F6178" }, name: "Calibri" };
    c.border = THIN_BORDER;
  });

  const sigBox = imza.addRow(["İmza / Kaşe", "İmza / Kaşe", "İmza / Kaşe"]);
  sigBox.height = 54;
  sigBox.eachCell((c) => {
    c.alignment = { horizontal: "center", vertical: "bottom" };
    c.font = { italic: true, size: 9, color: { argb: "FF6B7C93" }, name: "Calibri" };
    c.border = THIN_BORDER;
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}
