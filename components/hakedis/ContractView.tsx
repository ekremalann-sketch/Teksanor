"use client";
import { useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, FileSpreadsheet, Lock, Plus, Printer, RotateCcw, Send, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { formatCents, formatPercentTr, hakedisStatusLabel, overrunLabel, REPORT_KIND_LABELS, REPORT_KINDS, type HakedisDetailBundle } from "@/lib/hakedis-calc";
import { formatDateTr } from "@/lib/format-tr";
import type { ContractSummary } from "@/lib/hakedis-filter";
import type { ImportKind } from "@/lib/hakedis-import";
import { counterparty, isPayer, typeInfo } from "@/lib/hakedis-types";
import { ActivityTab } from "./ActivityTab";
import { BoqEditor } from "./BoqEditor";
import { availableDocuments, DOCUMENTS, HakedisDocument, type DocumentKey } from "./HakedisDocument";
import { HakedisTerms } from "./HakedisTerms";
import { ImportWizard } from "./ImportWizard";
import { DeductionTab, PriceDiffTab, QuantityTab, TakeoffTab } from "./PeriodTabs";
import { Empty, type ContractRow, type ListData, type ReportRow, type RunAction } from "./shared";
import { usePeriodDraft } from "./usePeriodDraft";

const TABS = { ozet: "Özet", pozlar: "Pozlar", donemler: "Dönemler", metraj: "Metraj", kesintiler: "Kesintiler", fiyat: "Fiyat farkı", belgeler: "Belgeler", hareketler: "Hareketler" } as const;
export type TabKey = keyof typeof TABS;
const PERIOD_TABS: TabKey[] = ["donemler", "metraj", "kesintiler", "fiyat", "belgeler"];
export type PatchReport = (id: string, body: Record<string, unknown>, done: string) => Promise<boolean>;

type Props = {
  data: ListData; summary: ContractSummary<ContractRow, ReportRow>; detail: HakedisDetailBundle | null; tab: TabKey; setTab: (tab: TabKey) => void; busy: boolean; run: RunAction; patch: PatchReport;
  onBack: () => void; onReport: (id: string) => void; onOpen: (id: string) => void; onDelete: (id: string) => void; fetcher: (path: string) => Promise<Response>; onDownload: (path: string, name: string) => void;
  onCreatePeriod: (body: Record<string, unknown>) => Promise<boolean>;
};

/** Son dönemin ertesi gününden başlayan bir sonraki ay önerilir. */
function nextPeriod(reports: ReportRow[], today: string) {
  const start = reports[0] ? new Date(Date.parse(`${reports[0].period_end}T00:00:00Z`) + 86_400_000) : new Date(`${today.slice(0, 7)}-01T00:00:00Z`), end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export function ContractView({ data, summary, detail, tab, setTab, busy, run, patch, onBack, onReport, onOpen, onDelete, fetcher, onDownload, onCreatePeriod }: Props) {
  const { contract, reports } = summary, info = typeInfo(contract), payer = isPayer(contract), currency = contract.currency, api = usePeriodDraft(detail);
  const [creating, setCreating] = useState(false), [wizard, setWizard] = useState<ImportKind | null>(null), [approved, setApproved] = useState(false), [reason, setReason] = useState<string | null>(null), [decision, setDecision] = useState(false), [refundOk, setRefundOk] = useState(false), [rejectNote, setRejectNote] = useState(""), [hidden, setHidden] = useState<DocumentKey[]>([]);
  const report = detail?.report, parsed = api.parsed, overruns = parsed?.overruns ?? [], reasonText = reason ?? report?.overrun_reason ?? "", overrunBody = overruns.length ? { overrunApproved: approved, overrunReason: reasonText.trim() } : {};
  const self = Boolean(report && detail && [report.prepared_by, report.submitted_by, ...detail.editorIds].includes(data.user.id)), subs = data.contracts.filter((item) => item.parent_contract_id === contract.id), parent = data.contracts.find((item) => item.id === contract.parent_contract_id);
  const existing = useMemo(() => data.boqItems.map((item) => { const row = detail?.measurements.find((entry) => entry.boq_item_id === item.id); return { ...item, prevQtyMilli: Number(row?.prev_qty_milli ?? 0), currentQtyMilli: Number(row?.current_qty_milli ?? 0), measured: parsed?.measured.has(item.id) }; }), [data.boqItems, detail, parsed?.measured]);
  const closed = reports.some((item) => item.report_kind === "kesin"), documents = detail ? availableDocuments(detail) : [];
  const go = (next: TabKey) => { setTab(next); setWizard(null); };

  async function createPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    // Aylık bedelli satırlarda dönem, kalan süre varsa bir ay olarak hazır gelir; kaydetmeden önce değiştirilebilir.
    const measurements = form.get("monthly") === "on" ? data.boqItems.filter((item) => item.unit === "ay" && (item.approved_qty_milli ?? 0) + 1000 <= item.contract_qty_milli).map((item) => ({ boqItemId: item.id, currentQtyMilli: 1000 })) : [];
    if (await onCreatePeriod({ action: "create_report", contractId: contract.id, periodStart: form.get("from"), periodEnd: form.get("to"), reportKind: form.get("kind"), notes: form.get("notes"), measurements })) { setCreating(false); go("donemler"); }
  }
  const save = () => report && patch(report.id, { ...parsed!.body, ...overrunBody }, "Hak ediş kaydedildi.");
  async function act(action: "submit" | "approve" | "reject" | "reopen") {
    if (!report) return;
    const texts = { submit: "Hak ediş onaya gönderildi.", approve: `Hak ediş onaylandı ve kilitlendi. ${payer !== refund ? "Borç" : "Alacak"} kaydı açıldı.`, reject: "Hak ediş gerekçesiyle reddedildi.", reopen: "Hak ediş düzenleme için taslağa alındı." };
    if (await patch(report.id, { action, ...(action === "submit" ? overrunBody : {}), ...(action === "approve" && overruns.length ? { overrunApproved: decision } : {}), ...(action === "approve" && refund ? { negativeNetApproved: refundOk } : {}), ...(action === "reject" ? { decisionNote: rejectNote.trim() } : {}) }, texts[action])) { setRejectNote(""); setDecision(false); setRefundOk(false); setReason(null); setApproved(false); }
  }
  const guarded = (next: () => void) => { if (!api.dirty || window.confirm("Kaydedilmemiş değişiklikler var. Kaydetmeden devam edilsin mi?")) { api.reset(); next(); } };
  const period = nextPeriod(reports, data.today), totals = parsed?.totals ?? detail?.totals, refund = (totals?.netPayableCents ?? 0) < 0;

  return <>
    <header className="hk-contract hk-no-print"><button type="button" className="hk-btn" onClick={() => guarded(onBack)}><ArrowLeft size={16} aria-hidden="true" /> Sözleşmeler</button>
      <div><h2>{contract.contract_no} · {contract.title}</h2><p>{info.label} · {contract.employer_type === "kamu" ? "Kamu" : "Özel"} · {payer ? "Ödenecek" : "Alınacak"}: <b>{counterparty(contract)}</b>{parent && <> · Ana iş: <button type="button" className="hk-open" onClick={() => guarded(() => onOpen(parent.id))}>{parent.contract_no}</button></>}</p></div>
      <div className="hk-toolbar">{data.canEdit && contract.status === "aktif" && !closed && <button type="button" className="hk-btn hk-btn-primary" onClick={() => setCreating(!creating)}><Plus size={16} aria-hidden="true" /> Yeni dönem</button>}</div></header>
    <nav className="hk-tabs hk-no-print" aria-label="Sözleşme bölümleri">{(Object.keys(TABS) as TabKey[]).map((key) => <button key={key} type="button" className={`hk-tab ${tab === key ? "active" : ""}`} aria-current={tab === key ? "page" : undefined} onClick={() => go(key)}>{key === "metraj" ? info.takeoff.title.replace(" cetveli", "") : TABS[key]}{key === "pozlar" ? ` (${contract.boq_count})` : key === "donemler" ? ` (${reports.length})` : ""}</button>)}</nav>

    {creating && <section className="hk-card hk-no-print"><div className="hk-card-head"><h2>Yeni hak ediş dönemi</h2><button type="button" className="hk-btn" onClick={() => setCreating(false)}>Vazgeç</button></div>
      {data.boqItems.length === 0 ? <Empty>Önce “Pozlar” bölümünden poz veya iş grubu ekleyin.</Empty> : <form className="hk-form-grid four" onSubmit={(event) => void createPeriod(event)}><label className="hk-field"><span>Başlangıç</span><input name="from" type="date" required defaultValue={period.from} /></label><label className="hk-field"><span>Bitiş</span><input name="to" type="date" required defaultValue={period.to} /></label><label className="hk-field"><span>Hak ediş türü</span><select name="kind" defaultValue={reports.some((item) => item.report_kind === "son") ? "kesin" : "ara"}>{REPORT_KINDS.map((kind) => <option key={kind} value={kind}>{REPORT_KIND_LABELS[kind]}</option>)}</select></label><label className="hk-field"><span>Not</span><input name="notes" /></label>
        {data.boqItems.some((item) => item.unit === "ay") && <label className="hk-field hk-check wide"><input type="checkbox" name="monthly" defaultChecked={contract.contract_type === "bakim" || contract.contract_type === "hizmet"} /><span>Aylık bedelli satırlara bu dönem için 1 ay yaz</span></label>}
        <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>Dönemi aç; önceki onaylı miktarları devret</button></div></form>}</section>}

    {wizard && <ImportWizard key={`${wizard}${report?.id ?? ""}`} kinds={wizard === "metraj" ? ["metraj"] : ["poz", "pursantaj"]} initialKind={wizard} contractId={contract.id} reportId={report?.id} periodLabel={report ? `No ${report.hakedis_no}` : ""} existing={existing} library={[]} currency={currency} budgetCents={contract.contract_amount_cents} templates={data.templates} busy={busy} run={run} onClose={() => setWizard(null)} onBlank={(kind) => onDownload(`/api/hakedis?template=${kind}&contractId=${encodeURIComponent(contract.id)}`, `${kind}-sablonu.xlsx`)} />}

    {PERIOD_TABS.includes(tab) && !wizard && <section className="hk-sod-bar hk-no-print">
      {!reports.length ? <p className="hk-muted">Henüz hak ediş dönemi yok. “Yeni dönem” ile açın.</p> : <><div className="hk-period"><select aria-label="Hak ediş dönemi" value={report?.id ?? ""} onChange={(event) => { const id = event.target.value; guarded(() => onReport(id)); }}>{!report && <option value="">Yükleniyor…</option>}{reports.map((item) => <option key={item.id} value={item.id}>No {item.hakedis_no} · {formatDateTr(item.period_start)} – {formatDateTr(item.period_end)}{item.report_kind && item.report_kind !== "ara" ? ` · ${REPORT_KIND_LABELS[item.report_kind]}` : ""}</option>)}</select>
        {report && <span className={`hk-badge ${report.status}`}>{report.status === "onaylandi" && <Lock size={13} aria-hidden="true" />}{hakedisStatusLabel(report.status)}</span>}{report?.decision_note && <span className="hk-muted">Karar notu: <b>{report.decision_note}</b></span>}{totals && <span className="hk-net">{refund ? "İade edilecek" : "Net"} <strong>{formatCents(Math.abs(totals.netPayableCents), currency)}</strong></span>}</div>
      {report && <div className="hk-toolbar">
        {report.status === "taslak" && data.canEdit && <button type="button" className="hk-btn hk-btn-success" disabled={busy || api.dirty} title={api.dirty ? "Önce değişiklikleri kaydedin" : undefined} onClick={() => void act("submit")}><Send size={16} aria-hidden="true" /> Onaya gönder</button>}
        {report.status === "onay_bekliyor" && data.canEdit && (self ? <span className="hk-muted hk-inline"><ShieldAlert size={16} aria-hidden="true" /> Hazırlayan, düzenleyen veya gönderen kişi onaylayamaz.</span> : <><button type="button" className="hk-btn hk-btn-success" disabled={busy || (overruns.length > 0 && !decision) || (refund && !refundOk)} onClick={() => void act("approve")}><CheckCircle2 size={16} aria-hidden="true" /> Onayla ve Kilitle</button><button type="button" className="hk-btn hk-btn-danger" disabled={busy || rejectNote.trim().length < 5} onClick={() => void act("reject")}><XCircle size={16} aria-hidden="true" /> Reddet</button></>)}
        {report.status === "reddedildi" && data.canEdit && <button type="button" className="hk-btn" disabled={busy} onClick={() => void act("reopen")}><RotateCcw size={16} aria-hidden="true" /> Taslağa geri al</button>}
        {["taslak", "reddedildi"].includes(report.status) && data.canEdit && (report.prepared_by === data.user.id || data.user.canDecide) && <button type="button" className="hk-btn" disabled={busy} onClick={() => { if (window.confirm(`No ${report.hakedis_no} silinsin mi? Metraj ve kesintileri de silinir.`)) onDelete(report.id); }}><Trash2 size={16} aria-hidden="true" /> Dönemi sil</button>}
      </div>}
      {report?.status === "onay_bekliyor" && !self && data.canEdit && <div className="hk-reject-box"><input aria-label="Ret gerekçesi" value={rejectNote} onChange={(event) => setRejectNote(event.target.value)} placeholder="Reddetmek için gerekçe yazın (en az 5 karakter)" /></div>}</>}
    </section>}

    {api.locked && report && overruns.length > 0 && PERIOD_TABS.includes(tab) && <section className="hk-overrun-box hk-no-print" role={report.status === "onay_bekliyor" ? "alert" : "note"}><strong><AlertTriangle size={16} aria-hidden="true" /> Bu hak edişte sözleşme aşımı var</strong><ul>{overruns.map((item) => <li key={item.boqItemId}>{overrunLabel(item)} — {item.description}</li>)}</ul><p className="hk-muted">Hazırlayanın gerekçesi: <b>{report.overrun_reason || "Yazılmamış"}</b></p>
      {report.status === "onaylandi" ? <p className="hk-muted">Aşımı onaylayan: <b>{detail?.overrunApprovedByName || "Kayıtlı değil"}</b></p> : !self && <label className="hk-overrun-check"><input type="checkbox" checked={decision} onChange={(event) => setDecision(event.target.checked)} /><span>Aşımı ve gerekçesini inceledim, aşımı onaylıyorum</span></label>}</section>}
    {report && totals && refund && PERIOD_TABS.includes(tab) && <section className="hk-overrun-box hk-no-print" role={report.status === "onaylandi" ? "note" : "alert"}><strong><AlertTriangle size={16} aria-hidden="true" /> Net tutar eksi: {formatCents(-totals.netPayableCents, currency)} iade edilecek</strong>
      <p className="hk-muted">{payer ? `${counterparty(contract)} bize iade eder; ` : `Biz ${counterparty(contract)} tarafına iade ederiz; `}{report.status === "onaylandi" ? `${payer ? "alacak" : "borç"} kaydı açıldı.` : `onaylanınca ${payer ? "alacak" : "borç"} kaydı açılır.`}</p>
      {report.status === "onay_bekliyor" && !self && data.canEdit && <label className="hk-overrun-check"><input type="checkbox" checked={refundOk} onChange={(event) => setRefundOk(event.target.checked)} /><span>İade tutarını inceledim, onaylıyorum</span></label>}</section>}
    {detail?.publicNotice && PERIOD_TABS.includes(tab) && <p className={`hk-hint ${detail.publicNotice.level} hk-no-print`}>{detail.publicNotice.text} Bilgi amaçlıdır, hukuki hüküm değildir.</p>}

    {tab === "ozet" && <div className="hk-stack hk-no-print">
      <section className="hk-stats" aria-label="Sözleşme özeti">
        <div><span>Geçerli bedel</span><strong>{formatCents(contract.contract_amount_cents, currency)}</strong><small>{contract.changes_cents ? `İlk bedel ${formatCents(contract.base_amount_cents ?? 0, currency)}` : "KDV hariç"}</small></div>
        <div><span>Onaylı ilerleme</span><strong>{formatPercentTr(summary.pct)}</strong><i className="hk-meter"><u className={summary.pct > 100 ? "over" : ""} style={{ width: `${Math.min(100, summary.pct)}%` }} /></i></div>
        <div><span>Yapılan iş</span><strong>{formatCents(summary.doneCents, currency)}</strong><small>Kalan {formatCents(summary.leftCents, currency)}</small></div>
        <div><span>{payer !== summary.openCents < 0 ? "Ödenecek" : "Tahsil edilecek"}</span><strong>{formatCents(Math.abs(summary.openCents), currency)}</strong>{summary.refundCents > 0 && <small>İade kaydı {formatCents(summary.refundCents, currency)} düşüldü</small>}<small className={summary.lateCents ? "bad" : ""}>{summary.lateCents ? `Geciken ${formatCents(summary.lateCents, currency)}` : payer ? `Ödenen ${formatCents(summary.paidCents, currency)}` : `Tahsil edilen ${formatCents(summary.paidCents, currency)}`}</small></div>
      </section>
      <section className="hk-card"><div className="hk-card-head"><h2>Hak edişler</h2></div>{reports.length ? <div className="hk-table-wrap"><table className="hk-table"><thead><tr><th>No</th><th>Dönem</th><th>Tür</th><th>Durum</th><th className="num">Dönem işi</th><th className="num">Kesinti</th><th className="num">Net</th></tr></thead><tbody>{reports.map((item) => <tr key={item.id}><td><button type="button" className="hk-open" onClick={() => guarded(() => { onReport(item.id); go("donemler"); })}>No {item.hakedis_no}</button></td><td>{formatDateTr(item.period_start)} – {formatDateTr(item.period_end)}</td><td>{REPORT_KIND_LABELS[item.report_kind ?? "ara"]}</td><td><span className={`hk-badge ${item.status}`}>{hakedisStatusLabel(item.status)}</span></td><td className="num">{formatCents(item.totals.subtotalWithPriceDiffCents, currency)}</td><td className="num">{formatCents(item.totals.totalDeductionsCents, currency)}</td><td className="num"><b>{formatCents(item.totals.netPayableCents, currency)}</b></td></tr>)}</tbody></table></div> : <Empty>{contract.boq_count ? "Henüz dönem yok. “Yeni dönem” ile ilk hak edişi açın." : "Başlamak için “Pozlar” bölümünden Excel dosyanızı yükleyin veya satır ekleyin."}</Empty>}</section>
      {subs.length > 0 && <section className="hk-card"><div className="hk-card-head"><h2>Bu işe bağlı alt sözleşmeler</h2></div>{subs.map((item) => <button type="button" className="hk-line link" key={item.id} onClick={() => onOpen(item.id)}><span><b>{item.contract_no}</b> {item.title}<small>{counterparty(item)}</small></span><strong>{formatCents(item.contract_amount_cents, item.currency)}</strong></button>)}</section>}
      <HakedisTerms key={`${contract.id}${contract.updated_at}`} show="kosullar" amountLocked={reports.some((item) => item.status === "onay_bekliyor" || item.status === "onaylandi")} parents={data.contracts.filter((item) => !isPayer(item))} contract={contract} balances={detail?.contract.id === contract.id ? detail.balances : null} notice={null} settings={data.taxSettings} canEdit={data.canEdit} busy={busy} onAction={run} />
    </div>}
    {tab === "pozlar" && !wizard && <BoqEditor contract={contract} items={data.boqItems} info={info} canEdit={data.canEdit} busy={busy} run={run} fetcher={fetcher} onImport={() => setWizard(info.line === "goturu" ? "pursantaj" : "poz")} />}
    {detail && !wizard && tab === "donemler" && <><section className="hk-stats four hk-no-print" aria-label="Dönem özeti">{totals && <><div><span>Bu dönem iş + fiyat farkı</span><strong>{formatCents(totals.subtotalWithPriceDiffCents, currency)}</strong><small>Önceki toplam {formatCents(totals.prevCumulativeCents, currency)}</small></div><div><span>Ödenecek KDV</span><strong>{formatCents(totals.payableVatCents, currency)}</strong><small>Tevkifat {formatCents(totals.tevkifatCents, currency)}</small></div><div><span>Kesintiler</span><strong>{formatCents(totals.totalDeductionsCents, currency)}</strong></div><div className="main"><span>{refund ? "İade edilecek" : "Net ödenecek"}</span><strong>{formatCents(Math.abs(totals.netPayableCents), currency)}</strong><small>İlerleme {formatPercentTr(totals.contractCompletionPct)}</small></div></>}</section>
      <QuantityTab bundle={detail} api={api} info={info} overrun={{ approved, reason: reasonText, setApproved, setReason }} onImport={() => guarded(() => setWizard("metraj"))} /></>}
    {detail && tab === "metraj" && <TakeoffTab bundle={detail} api={api} info={info} />}
    {tab === "kesintiler" && <>{detail && <DeductionTab bundle={detail} api={api} info={info} types={data.deductionTypes} canEdit={data.canEdit} busy={busy} run={run} />}<div className="hk-no-print"><HakedisTerms key={contract.id} show="vergi" parents={[]} contract={contract} balances={null} notice={null} settings={data.taxSettings} canEdit={data.canEdit} busy={busy} onAction={run} /></div></>}
    {detail && tab === "fiyat" && <PriceDiffTab bundle={detail} api={api} info={info} />}
    {detail && tab === "belgeler" && <section className="hk-card hk-no-print"><div className="hk-card-head"><h2>Belgeler</h2><div className="hk-toolbar"><button type="button" className="hk-btn" disabled={api.dirty} title={api.dirty ? "Önce değişiklikleri kaydedin" : undefined} onClick={() => onDownload(`/api/hakedis/${encodeURIComponent(detail.report.id)}?format=xlsx`, `hakedis-${contract.contract_no}-no-${detail.report.hakedis_no}.xlsx`)}><FileSpreadsheet size={16} aria-hidden="true" /> Excel indir (formüllü)</button><button type="button" className="hk-btn hk-btn-primary" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /> PDF / Yazdır</button></div></div>
      <p className="hk-muted">PDF&apos;e girecek belgeleri seçin. İçeriği olmayan belge listede görünmez.</p><div className="hk-chips" role="group" aria-label="PDF belgeleri">{documents.map((key) => <button type="button" key={key} aria-pressed={!hidden.includes(key)} onClick={() => setHidden((old) => (old.includes(key) ? old.filter((item) => item !== key) : [...old, key]))}>{key === "metraj" ? info.takeoff.title : DOCUMENTS[key]}</button>)}</div></section>}
    {detail && <HakedisDocument bundle={detail} api={api} visible={tab === "belgeler"} selected={documents.filter((key) => !hidden.includes(key))} organizationName={data.organization.name} />}
    {tab === "hareketler" && <ActivityTab data={data} contract={contract} busy={busy} run={run} />}
    {api.dirty && parsed && !api.locked && data.canEdit && <div className="hk-savebar hk-no-print" role="region" aria-label="Kaydedilmemiş değişiklikler"><span>{parsed.problems.length ? <b className="bad">{parsed.problems[0]}{parsed.problems.length > 1 ? ` (+${parsed.problems.length - 1})` : ""}</b> : <><b>Kaydedilmemiş değişiklik</b> · net {formatCents(parsed.totals.netPayableCents, currency)}</>}{overruns.length > 0 && (!approved || reasonText.trim().length < 10) && <small>Sözleşme aşımı için “Dönemler” bölümünde onay ve gerekçe gerekir.</small>}</span><button type="button" className="hk-btn" onClick={api.reset}>Vazgeç</button><button type="button" className="hk-btn hk-btn-primary" disabled={busy || parsed.problems.length > 0} onClick={() => void save()}>Değişiklikleri kaydet</button></div>}
  </>;
}
