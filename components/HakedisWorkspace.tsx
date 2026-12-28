"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BookOpen, Check, Plus } from "lucide-react";
import CorporateShell from "@/components/CorporateShell";
import { errorText } from "@/lib/format-tr";
import type { HakedisDetailBundle } from "@/lib/hakedis-calc";
import { cleanFilter, EMPTY_FILTER, filterContracts, summarizeContract, type HakedisFilter } from "@/lib/hakedis-filter";
import type { ExistingPoz } from "@/lib/hakedis-import";
import { isPayer } from "@/lib/hakedis-types";
import { organizationFetch, rememberOrganization, storedOrganization } from "@/lib/org-client";
import { goToLogin, goToMfaSetup } from "@/lib/workspace-navigation";
import { ContractForm } from "./hakedis/ContractForm";
import { ContractList } from "./hakedis/ContractList";
import { ContractView, type TabKey } from "./hakedis/ContractView";
import { HakedisDashboard } from "./hakedis/HakedisDashboard";
import { ImportWizard } from "./hakedis/ImportWizard";
import { saveResponse, type ListData } from "./hakedis/shared";

type Library = Array<Omit<ExistingPoz, "contract_qty_milli">>;

export default function HakedisWorkspace() {
  const [data, setData] = useState<ListData | null>(null), [detail, setDetail] = useState<HakedisDetailBundle | null>(null), [contractId, setContractId] = useState(""), [tab, setTab] = useState<TabKey>("ozet");
  const [screen, setScreen] = useState<"liste" | "pano">("liste"), [filter, setFilter] = useState<HakedisFilter>(EMPTY_FILTER), [currency, setCurrency] = useState(""), [creating, setCreating] = useState(false), [library, setLibrary] = useState<Library | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");

  async function request(path: string, init?: RequestInit) {
    const response = await organizationFetch(path, init, data?.organization.id || storedOrganization());
    if (response.status === 401) { goToLogin(); throw new Error("Oturum gerekli."); }
    if (response.status === 428) { goToMfaSetup(); throw new Error("İki aşamalı doğrulama kurulumu gerekli."); }
    return response;
  }
  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await request(path, init), body = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
    if (!response.ok) throw Object.assign(new Error(body.error || "İşlem tamamlanamadı."), { code: body.code });
    return body;
  }
  const send = (path: string, method: string, body?: unknown) => json<{ id?: string; hakedisNo?: number }>(path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  /** Sözleşme açıksa pozları ve hareketleriyle, değilse yalnız liste yüklenir. */
  async function load(contract = contractId, reportId = detail?.report.id ?? "") {
    // Sözleşme sorgusu yalnız kendi hak edişlerini döndürür; pano ve liste bütün firmayı ister.
    const [list, one] = await Promise.all([json<ListData>("/api/hakedis?summary=1"), contract ? json<ListData>(`/api/hakedis?contractId=${encodeURIComponent(contract)}`) : null]);
    const reports = list.reports.filter((row) => row.contract_id === contract), report = reports.find((row) => row.id === reportId) ?? [...reports].sort((a, b) => b.hakedis_no - a.hakedis_no)[0];
    const bundle = contract && report ? await json<HakedisDetailBundle>(`/api/hakedis/${encodeURIComponent(report.id)}`) : null;
    setData(one ? { ...list, boqItems: one.boqItems, activity: one.activity, changes: one.changes } : list); setDetail(bundle); rememberOrganization(list.organization.id);
    return list;
  }
  function address(contract: string, report?: string) { const url = new URL(location.href); for (const [key, value] of [["contract", contract], ["report", report ?? ""]]) if (value) url.searchParams.set(key, value); else url.searchParams.delete(key); history.replaceState(history.state, "", url); }
  async function work(task: () => Promise<string | void>): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError(""); setNotice("");
    try { const done = await task(); if (done) setNotice(done); return true; }
    catch (cause) {
      // Kayıt bu arada değiştiyse yeni karar istenmeden önce güncel tutar ekrana gelir.
      if (["PREVIOUS_CHANGED", "REPORT_CHANGED"].includes((cause as { code?: string }).code ?? "")) await load().catch(() => undefined);
      setError(errorText(cause, "İşlem tamamlanamadı.")); window.scrollTo({ top: 0 }); return false;
    } finally { setBusy(false); }
  }
  const run = (body: Record<string, unknown>, done: string) => work(async () => { await send("/api/hakedis", "POST", body); await load(); return done; });
  const patch = (id: string, body: Record<string, unknown>, done: string) => work(async () => { await send(`/api/hakedis/${encodeURIComponent(id)}`, "PATCH", body); await load(contractId, id); return done; });
  const open = (id: string, reportId = "", nextTab: TabKey = reportId ? "donemler" : "ozet") => void work(async () => { await load(id, reportId); setContractId(id); setTab(nextTab); setCreating(false); setLibrary(null); address(id, reportId); window.scrollTo({ top: 0 }); });
  const download = (path: string, name: string) => void work(async () => { const response = await request(path); if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || "Dosya oluşturulamadı."); await saveResponse(response, name); });

  useEffect(() => {
    void work(async () => {
      const params = new URLSearchParams(location.search), list = await load("", "");
      // Bildirimden gelen bağlantı (?report=) ilgili hak edişi doğrudan açar.
      const report = list.reports.find((row) => row.id === params.get("report")), contract = report?.contract_id ?? list.contracts.find((row) => row.id === params.get("contract"))?.id;
      if (contract) { await load(contract, report?.id); setContractId(contract); setTab(report ? "donemler" : "ozet"); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const summaries = useMemo(() => (data ? data.contracts.map((contract) => summarizeContract(contract, data.reports, data.balances, data.today)) : []), [data]);
  const shown = useMemo(() => filterContracts(summaries, filter), [summaries, filter]), current = summaries.find((row) => row.contract.id === contractId), currencies = [...new Set(data?.contracts.map((row) => row.currency) ?? [])];
  const company = data?.branding.legal_name || data?.organization.name || "";

  return <CorporateShell activeHref="/hakedis" title="Hak ediş" organizationName={company || undefined}>
    <div className="hk-page"><div className="hk-container">
      <header className="hk-topbar hk-no-print"><div className="hk-brand-mark">{data?.branding.logo_data_url && <img className="hk-brand-logo" src={data.branding.logo_data_url} alt={company || "Firma logosu"} />}<div><h1>Hak ediş</h1><small>{company || "Kurumsal çalışma alanı"}</small></div></div>
        {!current && data && <div className="hk-toolbar"><div className="hk-switch" role="group" aria-label="Görünüm"><button type="button" aria-pressed={screen === "liste"} onClick={() => setScreen("liste")}>Sözleşmeler</button><button type="button" aria-pressed={screen === "pano"} onClick={() => setScreen("pano")}>Pano ve analiz</button></div>
          {data.canEdit && <><button type="button" className="hk-btn hk-btn-ghost" onClick={() => void work(async () => { const { library: rows } = await json<{ library: Library }>("/api/hakedis?library="); setLibrary(rows); setCreating(false); })}><BookOpen size={16} aria-hidden="true" /> Poz kütüphanesi</button><button type="button" className="hk-btn hk-btn-ghost" onClick={() => { setCreating(true); setLibrary(null); }}><Plus size={16} aria-hidden="true" /> Yeni sözleşme</button></>}</div>}</header>
      {error && <div className="hk-alert error hk-no-print" role="alert"><span><AlertTriangle size={16} aria-hidden="true" /> {error}</span><button type="button" className="hk-btn" onClick={() => setError("")}>Kapat</button></div>}
      {notice && <div className="hk-alert success hk-no-print" role="status"><span><Check size={16} aria-hidden="true" /> {notice}</span><button type="button" className="hk-btn" onClick={() => setNotice("")}>Kapat</button></div>}
      {!data ? !error && <section className="hk-card"><p className="hk-muted" role="status">Hak ediş yükleniyor…</p></section>
        : current ? <ContractView key={current.contract.id} data={data} summary={current} detail={detail?.contract.id === current.contract.id ? detail : null} tab={tab} setTab={setTab} busy={busy} run={run} patch={patch} fetcher={request} onDownload={download} onOpen={open}
            onBack={() => { setContractId(""); setDetail(null); setNotice(""); address(""); }} onReport={(id) => void work(async () => { await load(contractId, id); address(contractId, id); })}
            onDelete={(id) => void work(async () => { await send(`/api/hakedis/${encodeURIComponent(id)}`, "DELETE"); await load(contractId, ""); address(contractId); return "Dönem silindi."; })}
            onCreatePeriod={(body) => work(async () => { const made = await send("/api/hakedis", "POST", body); await load(contractId, made.id); address(contractId, made.id); return `Hak ediş No ${made.hakedisNo} açıldı. Önceki onaylı miktarlar devredildi.`; })} />
        : <>
          {creating && <ContractForm busy={busy} companyName={company} parents={data.contracts.filter((row) => !isPayer(row))} onClose={() => setCreating(false)} onCreate={(body) => void work(async () => { const made = await send("/api/hakedis", "POST", body); await load(made.id, ""); setContractId(made.id!); setTab("pozlar"); setCreating(false); address(made.id!); return "Sözleşme açıldı. Şimdi pozları yükleyin veya ekleyin."; })} />}
          {library && <ImportWizard kinds={["kutuphane"]} initialKind="kutuphane" existing={[]} library={library.map((row) => ({ ...row, contract_qty_milli: 0 }))} currency="TRY" budgetCents={0} templates={data.templates} busy={busy} run={run} onClose={() => setLibrary(null)} onBlank={(kind) => download(`/api/hakedis?summary=1&template=${kind}`, `${kind}-sablonu.xlsx`)} />}
          {screen === "pano" ? <>{currencies.length > 1 && <div className="hk-chips" role="group" aria-label="Para birimi">{currencies.map((code) => <button type="button" key={code} aria-pressed={(currency || currencies[0]) === code} onClick={() => setCurrency(code)}>{code}</button>)}</div>}<HakedisDashboard data={data} rows={summaries} currency={currency || currencies[0] || "TRY"} onOpen={open} onFilter={(next) => { setFilter(cleanFilter({ ...EMPTY_FILTER, ...next })); setScreen("liste"); }} /></>
            : <ContractList data={data} rows={shown} filter={filter} setFilter={setFilter} busy={busy} run={run} onOpen={(id) => open(id)} onExport={() => download(`/api/hakedis?summary=1&export=liste&filter=${encodeURIComponent(JSON.stringify(filter))}`, "hak-edis-listesi.xlsx")} />}
        </>}
    </div></div>
  </CorporateShell>;
}
