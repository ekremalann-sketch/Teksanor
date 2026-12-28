// Sözleşme listesinin süzgeci ve özet sayıları. Ekran ile Excel dışa aktarımı aynı kuralı kullanır.
import type { HakedisContract, HakedisReport } from "./hakedis-calc";
import { contractTypeOf, counterparty, isPayer } from "./hakedis-types";
import { moneyToCents } from "./money-input";

export type FilterReport = Pick<HakedisReport, "id" | "contract_id" | "hakedis_no" | "status" | "period_start" | "period_end"> & { totals: { cumulativeGrossCents: number; currentGrossCents: number; contractCompletionPct: number; netPayableCents: number } };
export type FilterBalance = { side: string; contract_id: string; amount_cents: number; paid_cents: number; due_date: string | null };
export type HakedisFilter = { q: string; role: string; type: string; employer: string; status: string; report: string; from: string; to: string; min: string; max: string; late: boolean; sort: string };
export const EMPTY_FILTER: HakedisFilter = { q: "", role: "", type: "", employer: "", status: "", report: "", from: "", to: "", min: "", max: "", late: false, sort: "yeni" };
export const CONTRACT_STATUS_LABELS = { aktif: "Devam ediyor", tamamlandi: "Tamamlandı", iptal: "İptal" } as const;

export function summarizeContract<C extends HakedisContract, R extends FilterReport>(contract: C, reports: R[], balances: FilterBalance[], today: string) {
  const own = reports.filter((report) => report.contract_id === contract.id).sort((a, b) => b.hakedis_no - a.hakedis_no), approved = own.filter((report) => report.status === "onaylandi"), ledger = balances.filter((row) => row.contract_id === contract.id), side = isPayer(contract) ? "borc" : "alacak";
  // Ters yöndeki kayıt (eksi hak ediş iadesi) bakiyeden düşülür; iki yön toplanmaz.
  const debts = ledger.filter((row) => row.side === side), refunds = ledger.filter((row) => row.side !== side);
  const doneCents = approved.reduce((sum, report) => sum + report.totals.currentGrossCents, 0), amount = Number(contract.contract_amount_cents);
  const open = debts.filter((row) => row.paid_cents < row.amount_cents), late = open.filter((row) => row.due_date && row.due_date < today);
  const left = (rows: FilterBalance[]) => rows.reduce((sum, row) => sum + row.amount_cents - row.paid_cents, 0);
  return { contract, reports: own, last: own[0] ?? null, doneCents, leftCents: Math.max(0, amount - doneCents), pct: amount > 0 ? Math.round((doneCents * 10_000) / amount) / 100 : 0, waiting: own.filter((report) => report.status === "onay_bekliyor").length, openCents: left(open) - left(refunds), refundCents: left(refunds), lateCents: left(late), paidCents: [...debts.map((row) => row.paid_cents), ...refunds.map((row) => -row.paid_cents)].reduce((sum, cents) => sum + cents, 0) };
}
export type ContractSummary<C extends HakedisContract = HakedisContract, R extends FilterReport = FilterReport> = Omit<ReturnType<typeof summarizeContract<C, R>>, never>;

export function cleanFilter(value: unknown): HakedisFilter {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(EMPTY_FILTER).map(([key, fallback]) => [key, typeof fallback === "boolean" ? raw[key] === true : typeof raw[key] === "string" ? String(raw[key]).slice(0, 120) : fallback])) as HakedisFilter;
}

export function filterContracts<C extends HakedisContract, R extends FilterReport>(list: Array<ContractSummary<C, R>>, filter: HakedisFilter): Array<ContractSummary<C, R>> {
  const wanted = filter.q.trim().toLocaleLowerCase("tr-TR"), min = filter.min.trim() ? moneyToCents(filter.min) : null, max = filter.max.trim() ? moneyToCents(filter.max) : null;
  const rows = list.filter(({ contract, reports, lateCents }) =>
    (!wanted || `${contract.contract_no} ${contract.title} ${contract.employer_name} ${contract.contractor_name ?? ""}`.toLocaleLowerCase("tr-TR").includes(wanted))
    && (!filter.role || (contract.party_role ?? "alacakli") === filter.role) && (!filter.type || contractTypeOf(contract) === filter.type) && (!filter.employer || (contract.employer_type ?? "ozel") === filter.employer) && (!filter.status || contract.status === filter.status)
    && (min === null || contract.contract_amount_cents >= min) && (max === null || contract.contract_amount_cents <= max) && (!filter.late || lateCents > 0)
    // Dönem ve hak ediş durumu aynı kayıtta birlikte aranır.
    && ((!filter.report && !filter.from && !filter.to) || reports.some((report) => (!filter.report || report.status === filter.report) && (!filter.from || report.period_end >= filter.from) && (!filter.to || report.period_start <= filter.to))));
  const order: Record<string, (a: ContractSummary<C, R>, b: ContractSummary<C, R>) => number> = {
    tutar: (a, b) => b.contract.contract_amount_cents - a.contract.contract_amount_cents, ilerleme: (a, b) => b.pct - a.pct, taraf: (a, b) => counterparty(a.contract).localeCompare(counterparty(b.contract), "tr"), geciken: (a, b) => b.lateCents - a.lateCents,
  };
  return order[filter.sort] ? [...rows].sort(order[filter.sort]) : rows;
}
