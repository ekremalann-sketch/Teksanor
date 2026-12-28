"use client";
import type { ClipboardEvent, KeyboardEvent } from "react";
import type { calculateHakedis, ContractChange, DeductionCategory, HakedisBoqItem, HakedisContract, HakedisReport, OrganizationBrandingInfo } from "@/lib/hakedis-calc";
import { quantityToMilli, signedMoneyToCents } from "@/lib/money-input";
import type { TaxSetting } from "@/lib/tax-reference";

export type ContractRow = HakedisContract & { pending_changes: number; boq_count: number };
export type BoqRow = HakedisBoqItem & { approved_qty_milli?: number };
export type ReportRow = HakedisReport & { prepared_by_name?: string | null; submitted_by_name?: string | null; decided_by_name?: string | null; totals: ReturnType<typeof calculateHakedis> };
export type Balance = { side: "alacak" | "borc"; contract_id: string; source_id: string; currency: string; amount_cents: number; paid_cents: number; due_date: string | null };
export type LedgerRow = { id: string; source_type: string; source_id: string; description: string; currency: string; amount_cents: number; paid_cents: number; due_date: string | null; created_at: string };
export type ImportLog = { id: string; kind: string; file_name: string; added_count: number; changed_count: number; created_at: string; undone_at: string | null; report_id: string | null; actor: string | null };
export type Activity = {
  imports: ImportLog[]; receivables: LedgerRow[]; payables: LedgerRow[];
  payments: Array<{ id: string; payable_id: string; amount_cents: number; method: string; paid_on: string; note: string; actor: string | null; voided: number }>;
  history: Array<{ action: string; details: string | null; created_at: string; actor: string | null }>;
};
export type DeductionType = { id: string; name: string; category: DeductionCategory; rate_mpct: number | null };
export type ImportTemplate = { id: string; name: string; kind: string; mapping_json: string };
export type ListData = {
  organization: { id: string; name: string }; user: { id: string; fullName: string; canDecide: boolean }; branding: OrganizationBrandingInfo;
  contracts: ContractRow[]; boqItems: BoqRow[]; reports: ReportRow[]; taxSettings: TaxSetting[]; canEdit: boolean; today: string;
  templates: ImportTemplate[]; views: Array<{ id: string; name: string; filter_json: string }>; deductionTypes: DeductionType[]; balances: Balance[];
  deductionTotals: Array<{ name: string; category: DeductionCategory; currency: string; party_role: string; cents: number }>;
  pozOverruns: Array<{ id: string; contract_id: string; poz_no: string; description: string; unit: string; contract_qty_milli: number; done_milli: number }>;
  activity: Activity | null; changes: ContractChange[];
};
/** Tek istek, sonra güncel liste. Başarıda true döner. */
export type RunAction = (body: Record<string, unknown>, done: string) => Promise<boolean>;

export type NumberKind = "money" | "qty" | "rate";
const HINT: Record<NumberKind, string> = { money: "Anlaşılmadı. 10.000,50 biçiminde yazın.", qty: "Anlaşılmadı. 1.250,5 biçiminde yazın.", rate: "Anlaşılmadı. 0,948 biçiminde yazın." };
/** Kutudaki metni tam sayıya çevirir (kuruş, binde bir). Anlaşılmayan metin null'dır ve kaydı durdurur; 0 sayılmaz. */
export function parseNumber(text: string, kind: NumberKind): number | null {
  if (kind === "money") return signedMoneyToCents(text);
  const value = text.trim(), negative = value.startsWith("-"), parsed = kind === "rate" ? rateToMpct(value.replace(/^-\s*/, "")) : quantityToMilli(value.replace(/^-\s*/, ""));
  return parsed === null ? null : negative && parsed ? -parsed : parsed;
}
/** Yüzde kutusunda nokta da virgül de ondalıktır: 0.948 ve 0,948 aynıdır. */
function rateToMpct(text: string): number | null {
  if (!text) return 0;
  return /^\d{1,3}([.,]\d{1,3})?$/.test(text) ? Math.round(Number(text.replace(",", ".")) * 1000) : null;
}

type NumberFieldProps = { value: string; onChange: (value: string) => void; kind: NumberKind; label: string; disabled?: boolean; cell?: boolean; placeholder?: string; grid?: GridCell };
/** Tutar, miktar ve oran kutusu: anlaşılmayan yazım kutunun altında kırmızı uyarı verir. */
export function NumberField({ value, onChange, kind, label, disabled, cell, placeholder, grid }: NumberFieldProps) {
  const bad = parseNumber(value, kind) === null;
  const input = <input className={cell ? "cell-input" : undefined} type="text" inputMode="decimal" disabled={disabled} value={value} placeholder={placeholder} aria-label={cell ? label : undefined} aria-invalid={bad || undefined} title={bad ? HINT[kind] : undefined} onChange={(event) => onChange(event.target.value)} {...(grid ? gridProps(grid) : {})} />;
  if (cell) return <>{input}{bad && <small className="hk-bad" role="alert">{HINT[kind]}</small>}</>;
  return <label className="hk-field"><span>{label}</span>{input}{bad && <small className="hk-bad" role="alert">{HINT[kind]}</small>}</label>;
}

/** Excel'e yakın gezinme: Enter ve oklar aynı sütunda satır değiştirir; Excel'den kopyalanan hücreler buradan başlayarak yapışır. */
export type GridCell = { grid: string; row: number; column: number; onPaste?: (row: number, column: number, cells: string[][]) => void };
export function gridProps({ grid, row, column, onPaste }: GridCell) {
  return {
    "data-cell": `${grid}:${row}:${column}`,
    onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLSelectElement>) {
      const step = event.key === "Enter" ? (event.shiftKey ? -1 : 1) : event.currentTarget.tagName === "SELECT" ? 0 : event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = document.querySelector<HTMLInputElement>(`[data-cell="${grid}:${row + step}:${column}"]`);
      next?.focus(); if (next?.tagName === "INPUT") next.select();
    },
    onPaste(event: ClipboardEvent<HTMLInputElement | HTMLSelectElement>) {
      const text = event.clipboardData.getData("text/plain");
      if (!onPaste || !/[\t\n]/.test(text.replace(/\r?\n$/, ""))) return;
      event.preventDefault();
      onPaste(row, column, text.replace(/\r/g, "").replace(/\n$/, "").split("\n").slice(0, 2000).map((line) => line.split("\t").map((cell) => cell.trim())));
    },
  };
}

export async function saveResponse(response: Response, name: string) {
  saveBlob(await response.blob(), name);
}
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const isOpen = (balance: Balance) => balance.paid_cents < balance.amount_cents;
export const isLate = (balance: Balance, today: string) => isOpen(balance) && Boolean(balance.due_date) && String(balance.due_date) < today;
export function Empty({ children }: { children: React.ReactNode }) { return <p className="hk-empty">{children}</p>; }
