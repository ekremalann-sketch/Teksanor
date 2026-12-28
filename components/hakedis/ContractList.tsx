"use client";
import { useState } from "react";
import { Download, Search, SlidersHorizontal } from "lucide-react";
import { formatCents, hakedisStatusLabel, REPORT_STATUSES } from "@/lib/hakedis-calc";
import { cleanFilter, CONTRACT_STATUS_LABELS, EMPTY_FILTER, type ContractSummary, type HakedisFilter } from "@/lib/hakedis-filter";
import { CONTRACT_TYPES, counterparty, isPayer, TYPE_INFO, typeInfo } from "@/lib/hakedis-types";
import { MoneyInput } from "./HakedisTerms";
import { Empty, type ContractRow, type ListData, type ReportRow, type RunAction } from "./shared";

type Props = { data: ListData; rows: Array<ContractSummary<ContractRow, ReportRow>>; filter: HakedisFilter; setFilter: (filter: HakedisFilter) => void; busy: boolean; run: RunAction; onOpen: (id: string) => void; onExport: () => void };

export function ContractList({ data, rows, filter, setFilter, busy, run, onOpen, onExport }: Props) {
  const [more, setMore] = useState(false), [viewName, setViewName] = useState(""), set = (patch: Partial<HakedisFilter>) => setFilter({ ...filter, ...patch });
  const active = (Object.keys(EMPTY_FILTER) as Array<keyof HakedisFilter>).filter((key) => key !== "sort" && filter[key] !== EMPTY_FILTER[key]).length, matched = data.views.find((view) => JSON.stringify(cleanFilter(JSON.parse(view.filter_json))) === JSON.stringify(filter));
  const select = (key: keyof HakedisFilter, label: string, all: string, options: Array<[string, string]>) => <label className="hk-field"><span>{label}</span><select value={String(filter[key])} onChange={(event) => set({ [key]: event.target.value })}><option value="">{all}</option>{options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>;
  return <section className="hk-card">
    <div className="hk-card-head"><h2>Sözleşmeler <span className="hk-muted">{rows.length} / {data.contracts.length}</span></h2><button type="button" className="hk-btn" disabled={!rows.length} onClick={onExport}><Download size={16} aria-hidden="true" /> Süzülen listeyi Excel&apos;e aktar</button></div>
    <div className="hk-filterbar">
      <label className="hk-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Sözleşmelerde ara" placeholder="Sözleşme no, iş, işveren veya taşeron" value={filter.q} onChange={(event) => set({ q: event.target.value })} /></label>
      <select aria-label="Taraf" value={filter.role} onChange={(event) => set({ role: event.target.value })}><option value="">Bütün taraflar</option><option value="alacakli">İşverenden alacak</option><option value="odeyen">Taşerona / tedarikçiye ödeme</option></select>
      <button type="button" className="hk-btn" aria-expanded={more} onClick={() => setMore(!more)}><SlidersHorizontal size={16} aria-hidden="true" /> Süzgeç{active ? ` (${active})` : ""}</button>
      {data.views.length > 0 && <select aria-label="Kayıtlı görünüm" value={matched?.id ?? ""} onChange={(event) => { const view = data.views.find((item) => item.id === event.target.value); setFilter(view ? cleanFilter(JSON.parse(view.filter_json)) : EMPTY_FILTER); }}><option value="">Kayıtlı görünümler</option>{data.views.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}</select>}
      {active > 0 && <button type="button" className="hk-btn" onClick={() => setFilter({ ...EMPTY_FILTER, sort: filter.sort })}>Temizle</button>}
    </div>
    {more && <div className="hk-form-grid four hk-filters">
      {select("type", "Sözleşme türü", "Bütün türler", CONTRACT_TYPES.map((type) => [type, TYPE_INFO[type].label]))}
      {select("employer", "Kamu / özel", "Hepsi", [["kamu", "Kamu"], ["ozel", "Özel"]])}
      {select("status", "Sözleşme durumu", "Hepsi", Object.entries(CONTRACT_STATUS_LABELS))}
      {select("report", "Hak ediş durumu", "Hepsi", REPORT_STATUSES.map((status) => [status, hakedisStatusLabel(status)]))}
      <label className="hk-field"><span>Dönem başı</span><input type="date" value={filter.from} onChange={(event) => set({ from: event.target.value })} /></label><label className="hk-field"><span>Dönem sonu</span><input type="date" value={filter.to} onChange={(event) => set({ to: event.target.value })} /></label>
      <div onInput={(event) => set({ min: (event.target as HTMLInputElement).value })}><MoneyInput key={`min${matched?.id ?? ""}${active === 0}`} name="min" label="En az bedel" initial={filter.min} /></div><div onInput={(event) => set({ max: (event.target as HTMLInputElement).value })}><MoneyInput key={`max${matched?.id ?? ""}${active === 0}`} name="max" label="En çok bedel" initial={filter.max} /></div>
      <label className="hk-field"><span>Sıralama</span><select value={filter.sort} onChange={(event) => set({ sort: event.target.value })}><option value="yeni">En yeni</option><option value="tutar">Bedel</option><option value="ilerleme">İlerleme</option><option value="taraf">Karşı taraf</option><option value="geciken">Geciken tutar</option></select></label>
      <label className="hk-field hk-check"><input type="checkbox" checked={filter.late} onChange={(event) => set({ late: event.target.checked })} /><span>Yalnız vadesi geçenler</span></label>
      <div className="hk-field hk-row-actions wide"><input aria-label="Görünüm adı" placeholder="Görünüm adı" value={viewName} onChange={(event) => setViewName(event.target.value)} /><button type="button" className="hk-btn" disabled={busy || viewName.trim().length < 2} onClick={async () => { if (await run({ action: "save_view", name: viewName, filter }, "Görünüm kaydedildi.")) setViewName(""); }}>Görünümü kaydet</button>{matched && <button type="button" className="hk-btn" disabled={busy} onClick={() => void run({ action: "delete_view", id: matched.id }, "Görünüm silindi.")}>“{matched.name}” sil</button>}</div>
    </div>}
    {!rows.length ? <Empty>{data.contracts.length ? "Bu süzgece uyan sözleşme yok." : "Henüz sözleşme yok. “Yeni sözleşme” ile türünü seçerek başlayın."}</Empty>
      : <div className="hk-table-wrap hk-cards" role="region" aria-label="Sözleşme listesi" tabIndex={0}><table className="hk-table hk-list-table"><thead><tr><th>Sözleşme</th><th>Karşı taraf</th><th>Tür</th><th className="num">Bedel</th><th className="num">İlerleme</th><th>Son hak ediş</th><th className="num">Açık bakiye</th></tr></thead><tbody>
        {rows.map(({ contract, last, pct, openCents, lateCents, refundCents }) => <tr key={contract.id}><td data-label="Sözleşme"><button type="button" className="hk-open" onClick={() => onOpen(contract.id)}>{contract.contract_no}</button><small className="hk-why">{contract.title}{contract.status !== "aktif" ? ` · ${CONTRACT_STATUS_LABELS[contract.status]}` : ""}</small></td>
          <td data-label="Karşı taraf">{counterparty(contract)}<small className="hk-why">{isPayer(contract) ? "Ödüyoruz" : "Alıyoruz"} · {contract.employer_type === "kamu" ? "Kamu" : "Özel"}</small></td><td data-label="Tür">{typeInfo(contract).label}</td><td className="num" data-label="Bedel">{formatCents(contract.contract_amount_cents, contract.currency)}</td>
          <td className="num" data-label="İlerleme"><span className="hk-mini"><i><u className={pct > 100 ? "over" : ""} style={{ width: `${Math.min(100, pct)}%` }} /></i>%{pct.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}</span></td>
          <td data-label="Son hak ediş">{last ? <>No {last.hakedis_no} <span className={`hk-badge ${last.status}`}>{hakedisStatusLabel(last.status)}</span></> : "Yok"}{contract.pending_changes > 0 && <small className="hk-why">İş artışı onay bekliyor</small>}</td><td className="num" data-label="Açık bakiye">{openCents ? formatCents(openCents, contract.currency) : "—"}{refundCents > 0 && <small className="hk-why">İade {formatCents(refundCents, contract.currency)} düşüldü</small>}{lateCents > 0 && <small className="hk-why bad">Geciken {formatCents(lateCents, contract.currency)}</small>}</td></tr>)}</tbody></table></div>}
  </section>;
}
