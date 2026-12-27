// E-fatura TASLAĞI: UBL 2.1 biçiminde muhasebe ön taslağı; EN 16931 uyumu doğrulanmadı.
// Bu dosya bir entegratöre (GİB e-Fatura, Peppol erişim noktası) GÖNDERİLMEZ; muhasebeciye
// veya entegratör paneline yüklemek için taslaktır. Eksik zorunlu bilgiler <cbc:Note> ile yazılır.
// Tutarlar kuruş (tamsayı) ile hesaplanır; kayan nokta yuvarlama hatası olmaz.

export const VAT_RATES = [0, 1, 10, 20] as const;
export type VatMode = "inclusive" | "exclusive";
export type InvoiceInput = {
  number: string; issueDate: string; currency: "TRY" | "EUR";
  seller: { name: string; legalName?: string | null; taxNumber?: string | null; taxOffice?: string | null; address?: string | null; email?: string | null };
  buyer: { name: string; address?: string | null; taxNumber?: string | null; taxOffice?: string | null };
  lineDescription: string; netCents: number; vatRate: number; paidCents: number; orderReference?: string; vatMode?: VatMode;
  /** Teklif kalemleri; verilmezse tek satır yazılır. Satır netleri toplam nete kuruşu kuruşuna eşitlenir. */
  lines?: { label: string; quantity: number; cents: number; mode: VatMode }[];
  vatNote?: string;
};

const esc = (v: unknown) => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const amount = (cents: number) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

export function invoiceTotals(amountCents: number, vatRate: number, paidCents: number, vatMode: VatMode = "inclusive") {
  if (!Number.isInteger(amountCents) || amountCents < 0) throw new Error("Fatura tutarı geçersiz.");
  if (!(VAT_RATES as readonly number[]).includes(vatRate)) throw new Error("KDV oranı 0, 1, 10 veya 20 olmalı.");
  let netCents: number;
  let vatCents: number;
  let grossCents: number;
  if (vatMode === "exclusive") {
    netCents = amountCents;
    vatCents = Math.round((netCents * vatRate) / 100);
    grossCents = netCents + vatCents;
  } else {
    grossCents = amountCents;
    netCents = Math.round((grossCents * 100) / (100 + vatRate));
    vatCents = grossCents - netCents;
  }
  const prepaid = Math.min(Math.max(0, paidCents), grossCents);
  return { netCents, vatCents, grossCents, prepaidCents: prepaid, payableCents: Math.max(0, grossCents - prepaid) };
}

/** Fatura satırları. Kalem yuvarlamasından doğan kuruş farkı en büyük satıra yazılır; satır toplamı matraha eşit kalır. */
export function invoiceLines(input: InvoiceInput, netCents: number): { label: string; quantity: number; netCents: number }[] {
  if (!input.lines?.length) return [{ label: input.lineDescription, quantity: 1, netCents }];
  const rows = input.lines.map((line) => ({ label: line.label, quantity: line.quantity, netCents: line.mode === "exclusive" ? line.cents : Math.round((line.cents * 100) / (100 + input.vatRate)) }));
  const largest = rows.reduce((best, row, index) => (row.netCents > rows[best].netCents ? index : best), 0);
  rows[largest].netCents += netCents - rows.reduce((sum, row) => sum + row.netCents, 0);
  return rows;
}

export function missingForCompliance(input: InvoiceInput) {
  const missing: string[] = [];
  if (!input.seller.taxNumber) missing.push("satıcı vergi numarası");
  if (!input.seller.address) missing.push("satıcı adresi");
  if (input.lines && !input.buyer.taxNumber) missing.push("alıcı vergi veya T.C. kimlik numarası");
  if (!input.buyer.address) missing.push("alıcı adresi");
  return missing;
}

export function buildUblInvoice(input: InvoiceInput) {
  const t = invoiceTotals(input.netCents, input.vatRate, input.paidCents, input.vatMode ?? "inclusive");
  const c = esc(input.currency);
  const missing = missingForCompliance(input);
  const sellerName = input.seller.legalName || input.seller.name;
  const party = (name: string, extra = "") => `<cac:Party><cac:PartyName><cbc:Name>${esc(name)}</cbc:Name></cac:PartyName>${extra}</cac:Party>`;
  const address = (a?: string | null) => a ? `<cac:PostalAddress><cbc:StreetName>${esc(a)}</cbc:StreetName><cac:Country><cbc:IdentificationCode>TR</cbc:IdentificationCode></cac:Country></cac:PostalAddress>` : "";
  const sellerTax = input.seller.taxNumber ? `<cac:PartyTaxScheme><cbc:CompanyID>${esc(input.seller.taxNumber)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID>${input.seller.taxOffice ? `<cbc:Name>${esc(input.seller.taxOffice)}</cbc:Name>` : ""}</cac:TaxScheme></cac:PartyTaxScheme>` : "";
  const buyerTax = input.buyer.taxNumber ? `<cac:PartyTaxScheme><cbc:CompanyID>${esc(input.buyer.taxNumber)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID>${input.buyer.taxOffice ? `<cbc:Name>${esc(input.buyer.taxOffice)}</cbc:Name>` : ""}</cac:TaxScheme></cac:PartyTaxScheme>` : "";
  const category = input.vatRate === 0 ? "Z" : "S";
  const lineXml = invoiceLines(input, t.netCents).map((line, index) => `  <cac:InvoiceLine>
    <cbc:ID>${index + 1}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="C62">${line.quantity}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${c}">${amount(line.netCents)}</cbc:LineExtensionAmount>
    <cac:Item><cbc:Name>${esc(line.label)}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${input.vatRate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="${c}">${(line.netCents / line.quantity / 100).toFixed(line.netCents % line.quantity ? 6 : 2)}</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:teksanor:accounting-draft:1</cbc:CustomizationID>
  <cbc:ID>${esc(input.number)}</cbc:ID>
  <cbc:IssueDate>${esc(input.issueDate)}</cbc:IssueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:Note>TASLAK: Teksanor servis kaydından üretilmiştir; resmî e-fatura değildir. Entegratör veya muhasebe kontrolünden sonra düzenlenmelidir.</cbc:Note>
  ${missing.length ? `<cbc:Note>Eksik bilgi: ${esc(missing.join(", "))}.</cbc:Note>` : ""}
  ${input.vatNote ? `<cbc:Note>${esc(input.vatNote)}</cbc:Note>` : ""}
  <cbc:DocumentCurrencyCode>${c}</cbc:DocumentCurrencyCode>
  ${input.orderReference ? `<cac:OrderReference><cbc:ID>${esc(input.orderReference)}</cbc:ID></cac:OrderReference>` : ""}
  <cac:AccountingSupplierParty>${party(input.seller.name, `${address(input.seller.address)}${sellerTax}<cac:PartyLegalEntity><cbc:RegistrationName>${esc(sellerName)}</cbc:RegistrationName></cac:PartyLegalEntity>${input.seller.email ? `<cac:Contact><cbc:ElectronicMail>${esc(input.seller.email)}</cbc:ElectronicMail></cac:Contact>` : ""}`)}</cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>${party(input.buyer.name, `${address(input.buyer.address)}${buyerTax}<cac:PartyLegalEntity><cbc:RegistrationName>${esc(input.buyer.name)}</cbc:RegistrationName></cac:PartyLegalEntity>`)}</cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${c}">${amount(t.vatCents)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${c}">${amount(t.netCents)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${c}">${amount(t.vatCents)}</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${input.vatRate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${c}">${amount(t.netCents)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${c}">${amount(t.netCents)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${c}">${amount(t.grossCents)}</cbc:TaxInclusiveAmount>
    <cbc:PrepaidAmount currencyID="${c}">${amount(t.prepaidCents)}</cbc:PrepaidAmount>
    <cbc:PayableAmount currencyID="${c}">${amount(t.payableCents)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${lineXml}</Invoice>
`;
}
