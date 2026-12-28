import ExcelJS from "exceljs";
import { formatDateTr } from "./format-tr";
import {
  documentSigners,
  formatPercentTr,
  formatRateMpct,
  hakedisStatusLabel,
  tevkifatLabel,
  type HakedisDetailBundle,
} from "./hakedis";
import { CONTRACT_STATUS_LABELS, type ContractSummary } from "./hakedis-filter";
import { counterparty, isPayer, typeInfo } from "./hakedis-types";
import { FIELD_LABELS, IMPORT_KINDS, KIND_FIELDS, type ImportKind } from "./hakedis-import";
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

/** Formüllü hücre: Excel açılınca yeniden hesaplar, önizleme programları kayıtlı sonucu gösterir. */
const calc = (formula: string, cents: number): ExcelJS.CellFormulaValue => ({ formula, result: cents === 0 ? 0 : cents / 100, date1904: false });

export async function buildHakedisWorkbook(bundle: HakedisDetailBundle): Promise<Uint8Array> {
  const { report, contract, measurements, totals, branding } = bundle;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = sanitizeExcelCell(branding.legal_name || "Teksanor");
  workbook.created = new Date();
  workbook.modified = new Date();

  const brandArgb = parseBrandArgb(branding.brand_color);
  const netLabel = totals.netPayableCents < 0 ? "NET TUTAR (EKSİ: İADE EDİLECEK)" : "NET ÖDENECEK HAK EDİŞ TUTARI";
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
  const titleRow = kapak.addRow([`${typeInfo(contract).document} — NO: ${report.hakedis_no}`]);
  kapak.mergeCells(`A${titleRow.number}:D${titleRow.number}`);
  titleRow.height = 30;
  titleRow.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: brandArgb } };
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: "FFFFFFFF" }, name: "Calibri" };
  titleRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };

  kapak.addRow([]);
  const metaRows: Array<[string, string, string, string]> = [
    ["İşveren / İdare", sanitizeExcelCell(contract.employer_name), "İşveren VKN", sanitizeExcelCell(contract.employer_tax_no || "—")],
    ["Yüklenici Firma", sanitizeExcelCell(contract.contractor_name || branding.legal_name || "—"), "Sözleşme No", sanitizeExcelCell(contract.contract_no)],
    ["İşin Adı", sanitizeExcelCell(contract.title), "Sözleşme Tarihi", contract.contract_date ? formatDateTr(contract.contract_date) : "Belirtilmedi"],
    ["Hak Ediş Dönemi", `${formatDateTr(report.period_start)} - ${formatDateTr(report.period_end)}`, "Durum", hakedisStatusLabel(report.status)],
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

  // Tutarlar İcmal sayfasından formülle gelir; bir miktar değişirse kapak da güncellenir.
  const kapakMoneyRows: Array<[string, ExcelJS.CellValue, boolean]> = [
    ["Sözleşme Bedeli", calc("İcmal!D5", contract.contract_amount_cents), false],
    ["Kümülatif Yapılan İş Tutarı", calc("İcmal!D8", totals.cumulativeGrossCents), false],
    ["Bu Dönem Hak Ediş Tutarı (KDV Hariç)", calc("İcmal!D10", totals.subtotalWithPriceDiffCents), false],
    [`Tahakkuk Eden KDV (%${totals.vatRate}, Tevkifat ${tevkifatLabel(totals.tevkifatNum)} sonrası)`, calc("İcmal!D13", totals.payableVatCents), false],
    ["Toplam Kesintiler", calc("-İcmal!D19", totals.totalDeductionsCents), false],
    [netLabel, calc("İcmal!D20", totals.netPayableCents), true],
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
  const extras = bundle.deductions ?? [], extraCents = totals.extraDeductionsCents ?? 0, priceRows = bundle.priceDiff?.rows.length ?? 0;
  const count = measurements.length, yesilTotalRow = 3 + count, metrajTotalRow = 3 + count;
  // İcmal satırı n, sayfada 4 + n numaralı satırdır. Oranlar C sütununda sayı olarak durur; değiştirilirse tutarlar yeniden hesaplanır.
  const icmalLines: Array<[string, string, ExcelJS.CellValue, ExcelJS.CellValue, boolean, string?]> = [
    ["1", "Sözleşme Tutarı", "", contract.contract_amount_cents / 100, false],
    ["2", "Önceki Hak Edişler Kümülatif Tutarı", "", calc(`'Yeşil Defter'!I${yesilTotalRow}`, totals.prevCumulativeCents), false],
    ["3", "Bu Dönem Yapılan İş Tutarı", "", calc(`Metraj!F${metrajTotalRow}`, totals.currentGrossCents), false],
    ["4", "Toplam Kümülatif Yapılan İş Tutarı", { formula: "IF(D5=0,0,D8/D5)", result: totals.contractCompletionPct / 100, date1904: false }, calc("D6+D7", totals.cumulativeGrossCents), true, "0.00%"],
    ["5", "Fiyat Farkı", "", priceRows ? calc(`'Fiyat Farkı'!D${priceRows + 7}`, totals.priceDiffCents) : totals.priceDiffCents / 100, false],
    ["6", "Bu Dönem Hak Ediş Toplamı (KDV Matrahı)", "", calc("D7+D9", totals.subtotalWithPriceDiffCents), true],
    ["7", "Hesaplanan KDV", totals.vatRate / 100, calc("ROUND(D10*C11,2)", totals.vatCents), false, "0%"],
    ["8", "KDV Tevkifatı (İdarece Kesilen)", totals.tevkifatNum / 10, calc("-ROUND(D11*C12,2)", -totals.tevkifatCents), false, "?/10"],
    ["9", "Ödenecek KDV (Yükleniciye)", "", calc("D11+D12", totals.payableVatCents), false],
    ["10", "Teminat Kesintisi", totals.retentionBps / 10000, calc("-ROUND(D10*C14,2)", -totals.retentionCents), false, "0.00%"],
    ["11", "Avans Mahsubu", "", neg(totals.advanceDeductionCents), false],
    ["12", "Damga Vergisi", totals.stampRateMpct / 100_000, calc("-ROUND(MAX(0,D10)*C16,2)", -totals.stampTaxCents), false, "0.000%"],
    ["13", "Stopaj (Gelir / Kurumlar Vergisi)", totals.withholdingRateMpct / 100_000, calc("-ROUND(MAX(0,D10)*C17,2)", -totals.withholdingCents), false, "0.000%"],
    ["14", "Ceza / SGK / Diğer Kesintiler", "", extras.length ? calc(`-(${totals.penaltyDeductionCents / 100}+'Diğer Kesintiler'!D${extras.length + 3})`, -(totals.penaltyDeductionCents + extraCents)) : neg(totals.penaltyDeductionCents), false],
    ["15", "Toplam Kesintiler", "", calc("SUM(D14:D18)", -totals.totalDeductionsCents), true],
    ["16", netLabel, contract.currency, calc("D10+D13+D19", totals.netPayableCents), true],
  ];

  for (const [no, name, info, amount, bold, infoFmt] of icmalLines) {
    const r = icmal.addRow([no, name, info, amount]);
    r.height = no === "16" ? 26 : 20;
    r.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    r.getCell(3).alignment = { horizontal: "center", vertical: "middle" };
    if (infoFmt) r.getCell(3).numFmt = infoFmt;
    r.getCell(4).numFmt = moneyFmt;
    r.getCell(4).alignment = { horizontal: "right", vertical: "middle" };
    r.eachCell((cell) => {
      cell.border = no === "16" ? TOTAL_BORDER : THIN_BORDER;
      cell.font = { bold, size: no === "16" ? 11 : 10, color: { argb: "FF102035" }, name: "Calibri" };
      if (no === "16") {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
      } else if (bold) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4F7FB" } };
      }
    });
  }

  if (report.tax_source) {
    icmal.addRow([]);
    const sourceRow = icmal.addRow(["", `Vergi oranlarının dayanağı: ${sanitizeExcelCell(report.tax_source)}`]);
    icmal.mergeCells(`B${sourceRow.number}:D${sourceRow.number}`);
    sourceRow.height = 32;
    sourceRow.getCell(2).alignment = { wrapText: true, vertical: "top" };
    sourceRow.getCell(2).font = { size: 9, color: { argb: "FF4F6178" }, name: "Calibri" };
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
    { width: 18 },
    { width: 14 },
  ];

  const yesilTitle = yesil.addRow([`YEŞİL DEFTER — ${sanitizeExcelCell(contract.contract_no)} / HAK EDİŞ NO: ${report.hakedis_no}`]);
  yesil.mergeCells(`A${yesilTitle.number}:K${yesilTitle.number}`);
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
    "Önceki Tutar",
    "Kümülatif Tutar",
    "Gerçekleşme %",
  ]);
  styleHeaderRow(yesilHead, brandArgb);

  for (const [index, m] of measurements.entries()) {
    const row = 3 + index;
    const pct = m.contract_qty_milli > 0 ? m.cumulative_qty_milli / m.contract_qty_milli : 0;
    const r = yesil.addRow([
      sanitizeExcelCell(m.poz_no),
      sanitizeExcelCell(m.description),
      sanitizeExcelCell(m.unit),
      m.contract_qty_milli / 1000,
      m.prev_qty_milli / 1000,
      m.current_qty_milli / 1000,
      { formula: `E${row}+F${row}`, result: m.cumulative_qty_milli / 1000, date1904: false },
      m.unit_price_cents / 100,
      m.prev_amount_cents / 100,
      calc(`I${row}+Metraj!F${row}`, m.cumulative_amount_cents),
      { formula: `IF(D${row}=0,0,G${row}/D${row})`, result: pct, date1904: false },
    ]);
    r.height = 20;
    r.getCell(3).alignment = { horizontal: "center" };
    for (const colIdx of [4, 5, 6, 7]) {
      r.getCell(colIdx).numFmt = "#,##0.000";
      r.getCell(colIdx).alignment = { horizontal: "right" };
    }
    r.getCell(8).numFmt = moneyFmt;
    r.getCell(9).numFmt = moneyFmt;
    r.getCell(10).numFmt = moneyFmt;
    r.getCell(11).numFmt = "0.00%";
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
    count ? calc(`SUM(I3:I${yesilTotalRow - 1})`, totals.prevCumulativeCents) : 0,
    count ? calc(`SUM(J3:J${yesilTotalRow - 1})`, totals.cumulativeGrossCents) : 0,
    { formula: `IF(İcmal!D5=0,0,J${yesilTotalRow}/İcmal!D5)`, result: totals.contractCompletionPct / 100, date1904: false },
  ]);
  yesilTotal.height = 24;
  yesilTotal.getCell(9).numFmt = moneyFmt;
  yesilTotal.getCell(10).numFmt = moneyFmt;
  yesilTotal.getCell(11).numFmt = "0.00%";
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

  const metrajTitle = metraj.addRow([`BU DÖNEM METRAJ CETVELİ — ${formatDateTr(report.period_start)} / ${formatDateTr(report.period_end)}`]);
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

  for (const [index, m] of measurements.entries()) {
    const r = metraj.addRow([
      sanitizeExcelCell(m.poz_no),
      sanitizeExcelCell(m.description),
      sanitizeExcelCell(m.unit),
      { formula: `'Yeşil Defter'!F${3 + index}`, result: m.current_qty_milli / 1000, date1904: false },
      { formula: `'Yeşil Defter'!H${3 + index}`, result: m.unit_price_cents / 100, date1904: false },
      // Götürü satırda tutar toplam ilerleme yüzdesinden bulunur, önceki tutar düşülür.
      m.line_kind === "goturu"
        ? calc(`IF(D${3 + index}=0,0,ROUND('Yeşil Defter'!G${3 + index}*E${3 + index}/100,2)-'Yeşil Defter'!I${3 + index})`, m.current_amount_cents)
        : calc(`ROUND(D${3 + index}*E${3 + index},2)`, m.current_amount_cents),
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

  const metrajTotal = metraj.addRow(["", "BU DÖNEM METRAJ TOPLAMI", "", "", "", count ? calc(`SUM(F3:F${metrajTotalRow - 1})`, totals.currentGrossCents) : 0, ""]);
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

  const dedRows: Array<[string, string, ExcelJS.CellValue, boolean]> = [
    ["KDV Tevkifatı", tevkifatLabel(totals.tevkifatNum), calc("-İcmal!D12", totals.tevkifatCents), false],
    ["Teminat Kesintisi", formatPercentTr(totals.retentionBps / 100), calc("-İcmal!D14", totals.retentionCents), false],
    ["Avans Mahsubu", "Sözleşme avansından düşülen", calc("-İcmal!D15", totals.advanceDeductionCents), false],
    ["Damga Vergisi", formatRateMpct(totals.stampRateMpct), calc("-İcmal!D16", totals.stampTaxCents), false],
    ["Stopaj", formatRateMpct(totals.withholdingRateMpct), calc("-İcmal!D17", totals.withholdingCents), false],
    ["Ceza / SGK / Diğer Kesintiler", extras.length ? "Diğer Kesintiler sayfasına bakınız" : totals.penaltyDeductionCents ? "Dönem notuna bakınız" : "Yok", calc("-İcmal!D18", totals.penaltyDeductionCents + extraCents), false],
    ["TOPLAM KESİNTİ (Tevkifat Hariç)", "Net ödemeden düşülen", calc("SUM(C4:C8)", totals.totalDeductionsCents), true],
    [totals.netPayableCents < 0 ? netLabel : "NET ÖDENECEK TUTAR", sanitizeExcelCell(formatIban(branding.iban) || "IBAN belirtilmedi"), calc("İcmal!D20", totals.netPayableCents), true],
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

  if (report.notes) {
    const noteRow = imza.addRow([`Dönem notu: ${sanitizeExcelCell(report.notes)}`]);
    imza.mergeCells(`A${noteRow.number}:C${noteRow.number}`);
    noteRow.getCell(1).alignment = { wrapText: true, vertical: "top" };
    noteRow.height = 32;
  }
  imza.addRow([]);
  imza.addRow([]);
  const signers = documentSigners(report, branding);
  const sigHeader = imza.addRow(["HAZIRLAYAN", "KONTROL EDEN", "ONAYLAYAN"]);
  styleHeaderRow(sigHeader, brandArgb);

  const sigNames = imza.addRow([
    sanitizeExcelCell(signers.prepared),
    sanitizeExcelCell(signers.checked),
    sanitizeExcelCell(signers.approved),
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

  addDetailSheets(workbook, bundle, brandArgb, moneyFmt);
  return finish(workbook);
}

async function finish(workbook: ExcelJS.Workbook) {
  return new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

type Column = { title: string; width: number; format?: string };
/** Başlık, sütun adları ve satırlardan düzenli bir sayfa kurar; veri 3. satırdan başlar. */
function addTable(workbook: ExcelJS.Workbook, name: string, title: string, columns: Column[], rows: ExcelJS.CellValue[][], brandArgb: string, total?: ExcelJS.CellValue[]) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 2 }] });
  applyPrintSetup(sheet, columns.length > 5);
  sheet.columns = columns.map((column) => ({ width: column.width }));
  const heading = sheet.addRow([sanitizeExcelCell(title)]);
  sheet.mergeCells(1, 1, 1, columns.length);
  heading.height = 24; heading.getCell(1).font = { bold: true, size: 12, color: { argb: brandArgb }, name: "Calibri" };
  styleHeaderRow(sheet.addRow(columns.map((column) => column.title)), brandArgb);
  for (const [index, values] of [...rows, ...(total ? [total] : [])].entries()) {
    const row = sheet.addRow(values.map((value) => (typeof value === "string" ? sanitizeExcelCell(value) : value))), bold = Boolean(total) && index === rows.length;
    columns.forEach((column, at) => {
      const cell = row.getCell(at + 1);
      cell.border = bold ? TOTAL_BORDER : THIN_BORDER; cell.font = { bold, size: 10, name: "Calibri", color: { argb: "FF102035" } }; cell.alignment = { vertical: "middle", wrapText: !column.format };
      if (column.format) cell.numFmt = column.format;
      if (bold) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF1FA" } };
    });
  }
  return sheet;
}

/** Yalnız içeriği olan belgeler eklenir; eski hak edişlerin dosyası aynı beş sayfayla kalır. */
function addDetailSheets(workbook: ExcelJS.Workbook, bundle: HakedisDetailBundle, brandArgb: string, moneyFmt: string) {
  const { contract, report, measurements, totals } = bundle, info = typeInfo(contract), qty = "#,##0.###", poz = new Map(measurements.map((row) => [row.boq_item_id, row])), value = (milli: number | null) => (milli === null ? null : milli / 1000);
  const lumps = measurements.filter((row) => row.line_kind === "goturu");
  if (lumps.length) {
    const last = lumps.length + 2, sum = lumps.reduce((total, row) => total + row.unit_price_cents, 0);
    addTable(workbook, "Pursantaj", `PURSANTAJ TABLOSU — ${contract.contract_no}`, [{ title: "Poz", width: 14 }, { title: "İş grubu", width: 40 }, { title: "Bedel", width: 20, format: moneyFmt }, { title: "Pursantaj %", width: 14, format: "0.000%" }, { title: "Toplam ilerleme %", width: 16, format: qty }, { title: "Toplam tutar", width: 20, format: moneyFmt }],
      lumps.map((row, index) => [row.poz_no, row.description, row.unit_price_cents / 100, { formula: `IF(C$${last + 1}=0,0,C${index + 3}/C$${last + 1})`, result: sum ? row.unit_price_cents / sum : 0, date1904: false }, row.cumulative_qty_milli / 1000, calc(`ROUND(C${index + 3}*E${index + 3}/100,2)`, row.cumulative_amount_cents)]), brandArgb,
      ["", "TOPLAM", calc(`SUM(C3:C${last})`, sum), { formula: `SUM(D3:D${last})`, result: 1, date1904: false }, null, calc(`SUM(F3:F${last})`, lumps.reduce((total, row) => total + row.cumulative_amount_cents, 0))]);
  }
  const takeoffs = bundle.takeoffs ?? [];
  if (takeoffs.length) {
    addTable(workbook, "Metraj Cetveli", `${info.takeoff.title.toLocaleUpperCase("tr-TR")} — ${formatDateTr(report.period_start)} / ${formatDateTr(report.period_end)}`,
      [{ title: "Poz", width: 14 }, { title: "İş kalemi", width: 30 }, { title: info.takeoff.doc, width: 14 }, { title: info.takeoff.place, width: 28 }, { title: "Tarih", width: 12 }, ...info.takeoff.dims.map((title) => ({ title, width: 12, format: qty })), { title: "Çarpan (minha -1)", width: 12, format: "0" }, { title: "Miktar", width: 14, format: qty }, { title: "Birim", width: 10 }],
      takeoffs.map((row, index) => [poz.get(row.boq_item_id)?.poz_no ?? "", poz.get(row.boq_item_id)?.description ?? "", row.doc_no, row.place, row.measured_on ? formatDateTr(row.measured_on) : "", value(row.count_milli), value(row.width_milli), value(row.length_milli), value(row.height_milli), row.is_minus ? -1 : 1, { formula: `ROUND(PRODUCT(F${index + 3}:I${index + 3}),3)*J${index + 3}`, result: row.qty_milli / 1000, date1904: false }, poz.get(row.boq_item_id)?.unit ?? ""]), brandArgb);
  }
  const price = bundle.priceDiff;
  if (price?.rows.length) {
    const end = price.rows.length + 2;
    const factor = price.rows.reduce((sum, row) => sum + (row.weightMilli / 100_000) * (row.currentMilli / row.baseMilli), 0);
    const sheet = addTable(workbook, "Fiyat Farkı", `FİYAT FARKI HESABI${price.method ? ` — ${price.method}` : ""}`, [{ title: "Girdi", width: 40 }, { title: "Ağırlık", width: 14, format: "0.000%" }, { title: "Temel endeks", width: 16, format: "#,##0.000" }, { title: "Güncel endeks / sonuç", width: 22, format: "#,##0.000" }],
      price.rows.map((row) => [row.name, row.weightMilli / 100_000, row.baseMilli / 1000, row.currentMilli / 1000]), brandArgb);
    const lines: Array<[string, ExcelJS.CellValue, string]> = [
      ["Σ ağırlık × güncel ÷ temel", { formula: `SUMPRODUCT(B3:B${end},D3:D${end}/C3:C${end})`, result: factor, date1904: false }, "0.000000"], ["Esas tutar", price.basisCents === null ? calc("İcmal!D7", totals.currentGrossCents) : price.basisCents / 100, moneyFmt], ["Çarpan", price.factorMilli / 1000, "0.000"],
    ];
    sheet.addRow([]);
    for (const [label, content, format] of [...lines, ["FİYAT FARKI", calc(`ROUND(D${end + 3}*D${end + 4}*(D${end + 2}-1),2)`, totals.priceDiffCents), moneyFmt] as const]) { const row = sheet.addRow([label, null, null, content]); row.getCell(4).numFmt = format; row.font = { bold: label === "FİYAT FARKI", size: 10, name: "Calibri" }; }
  }
  const extras = bundle.deductions ?? [];
  if (extras.length) addTable(workbook, "Diğer Kesintiler", `DİĞER KESİNTİLER — HAK EDİŞ NO: ${report.hakedis_no}`, [{ title: "Kesinti", width: 34 }, { title: "Açıklama", width: 36 }, { title: "Oran", width: 12, format: "0.000%" }, { title: "Tutar", width: 20, format: moneyFmt }],
    extras.map((row, index) => [row.name, row.note, row.rate_mpct === null ? null : row.rate_mpct / 100_000, row.rate_mpct === null ? row.amount_cents / 100 : calc(`ROUND(MAX(0,İcmal!D10)*C${index + 3},2)`, row.amount_cents)]), brandArgb, ["TOPLAM", "", null, calc(`SUM(D3:D${extras.length + 2})`, totals.extraDeductionsCents)]);
  const changes = (bundle.changes ?? []).filter((row) => row.status === "onaylandi");
  if (changes.length) addTable(workbook, "İş Artışı", `İŞ ARTIŞI VE EKSİLİŞİ — ${contract.contract_no}`, [{ title: "Tarih", width: 14 }, { title: "Gerekçe", width: 50 }, { title: "Belge", width: 24 }, { title: "Ek süre (gün)", width: 14, format: "0" }, { title: "Tutar", width: 20, format: moneyFmt }],
    changes.map((row) => [formatDateTr(row.change_date), row.reason, row.document_ref, row.extra_days, row.amount_cents / 100]), brandArgb, ["", "TOPLAM", "", null, calc(`SUM(E3:E${changes.length + 2})`, changes.reduce((sum, row) => sum + row.amount_cents, 0))]);
}

export async function buildListWorkbook(rows: ContractSummary[], brandColor: string | null | undefined) {
  const workbook = new ExcelJS.Workbook(), brand = parseBrandArgb(brandColor), money = "#,##0.00";
  addTable(workbook, "Sözleşmeler", "HAK EDİŞ SÖZLEŞMELERİ", [{ title: "Sözleşme no", width: 18 }, { title: "İş", width: 36 }, { title: "Karşı taraf", width: 30 }, { title: "Taraf", width: 14 }, { title: "Tür", width: 28 }, { title: "Kamu / özel", width: 12 }, { title: "Durum", width: 16 }, { title: "Para birimi", width: 10 }, { title: "Sözleşme bedeli", width: 18, format: money }, { title: "Onaylı iş", width: 18, format: money }, { title: "İlerleme", width: 11, format: "0.00%" }, { title: "Kalan iş", width: 18, format: money }, { title: "Açık bakiye", width: 18, format: money }, { title: "Geciken", width: 18, format: money }, { title: "Son hak ediş", width: 13 }, { title: "Son durum", width: 16 }],
    rows.map(({ contract, last, doneCents, pct, leftCents, openCents, lateCents }) => [contract.contract_no, contract.title, counterparty(contract), isPayer(contract) ? "Ödeyen" : "Alacaklı", typeInfo(contract).label, contract.employer_type === "kamu" ? "Kamu" : "Özel", CONTRACT_STATUS_LABELS[contract.status], contract.currency, contract.contract_amount_cents / 100, doneCents / 100, pct / 100, leftCents / 100, openCents / 100, lateCents / 100, last ? `No ${last.hakedis_no}` : "Yok", last ? hakedisStatusLabel(last.status) : ""]), brand);
  const reports = rows.flatMap(({ contract, reports: own }) => own.map((report) => [contract.contract_no, counterparty(contract), report.hakedis_no, formatDateTr(report.period_start), formatDateTr(report.period_end), hakedisStatusLabel(report.status), contract.currency, report.totals.currentGrossCents / 100, report.totals.netPayableCents / 100]));
  addTable(workbook, "Hak edişler", "HAK EDİŞ DÖNEMLERİ", [{ title: "Sözleşme no", width: 18 }, { title: "Karşı taraf", width: 30 }, { title: "Hak ediş no", width: 12, format: "0" }, { title: "Başlangıç", width: 13 }, { title: "Bitiş", width: 13 }, { title: "Durum", width: 16 }, { title: "Para birimi", width: 10 }, { title: "Dönem işi", width: 18, format: money }, { title: "Net tutar", width: 18, format: money }], reports, brand);
  return finish(workbook);
}

/** Yükleme sihirbazının tanıdığı başlıklarla boş şablon; metrajda sözleşmenin pozları hazır gelir. */
export async function buildTemplateWorkbook(kind: ImportKind, items: HakedisDetailBundle["boqItems"]) {
  const workbook = new ExcelJS.Workbook(), fields = KIND_FIELDS[kind].filter((field) => !(kind === "metraj" && ["cumQty", "prevQty"].includes(field)));
  const width = (field: string) => (field === "description" ? 48 : field === "section" ? 26 : 18), text = ["pozNo", "description", "unit", "section", "note"];
  const sheet = workbook.addWorksheet("Liste", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = fields.map((field) => ({ width: width(field), style: { numFmt: text.includes(field) ? "@" : "#,##0.00" } }));
  styleHeaderRow(sheet.addRow(fields.map((field) => FIELD_LABELS[field])), "FF0A172A");
  if (kind === "metraj") for (const item of items) sheet.addRow([sanitizeExcelCell(item.poz_no), sanitizeExcelCell(item.description), null, ""]);
  workbook.title = IMPORT_KINDS[kind];
  return finish(workbook);
}
