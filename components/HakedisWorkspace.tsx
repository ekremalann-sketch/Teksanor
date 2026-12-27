"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  Send,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import CorporateShell from "@/components/CorporateShell";
import { moneyToCents } from "@/lib/money-input";
import {
  ALLOWED_CURRENCIES,
  ALLOWED_TEVKIFAT_NUMS,
  ALLOWED_UNITS,
  ALLOWED_VAT_RATES,
  calculateHakedis,
  documentSigners,
  formatRateMpct,
  findOverruns,
  formatCents,
  formatDeductionCents,
  formatIbanDisplay as formatIban,
  formatMilli,
  formatPercentTr,
  hakedisStatusLabel,
  overrunLabel,
  tevkifatLabel,
  type HakedisBoqItem,
  type HakedisContract,
  type HakedisDetailBundle,
  type HakedisReport,
  type OrganizationBrandingInfo as OrganizationBranding,
  type TevkifatNum,
  type VatRate,
} from "@/lib/hakedis-calc";
import { errorText, formatDateTr } from "@/lib/format-tr";
import type { TaxSetting } from "@/lib/tax-reference";
import { ContractFields, contractFieldValues, HakedisTerms } from "./hakedis/HakedisTerms";
import { BoqTable } from "./hakedis/BoqTable";
import { organizationFetch, rememberOrganization, storedOrganization } from "@/lib/org-client";
import { goToLogin, goToMfaSetup } from "@/lib/workspace-navigation";

type ListResponse = {
  organization: { id: string; name: string };
  user: { id: string; fullName: string };
  branding: OrganizationBranding;
  contracts: HakedisContract[];
  boqItems: HakedisBoqItem[];
  taxSettings: TaxSetting[];
  canEdit: boolean;
  reports: Array<
    HakedisReport & {
      prepared_by_name?: string | null;
      submitted_by_name?: string | null;
      decided_by_name?: string | null;
      totals: ReturnType<typeof calculateHakedis>;
    }
  >;
};

function toCents(tlInput: string): number {
  const trimmed = String(tlInput ?? "").trim();
  if (!trimmed) return 0;
  const negative = trimmed.startsWith("-");
  const body = negative ? trimmed.slice(1).trim() : trimmed;
  const parsed = moneyToCents(body);
  if (parsed !== null) return negative ? -parsed : parsed;
  const num = Number(trimmed.replace(",", "."));
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}

function toMilli(qtyInput: string): number {
  const num = Number(String(qtyInput).replace(",", "."));
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 1000) : 0;
}

export default function HakedisWorkspace() {
  const [data, setData] = useState<ListResponse | null>(null);
  const [selectedContractId, setSelectedContractId] = useState<string>("");
  const [selectedReportId, setSelectedReportId] = useState<string>("");
  const [detail, setDetail] = useState<HakedisDetailBundle | null>(null);
  const [tab, setTab] = useState<"yesil" | "boq" | "terms" | "print">("yesil");
  const [showNewContract, setShowNewContract] = useState(false);
  const [showNewReport, setShowNewReport] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rejectNote, setRejectNote] = useState("");

  // Editable draft state for selected report
  const [draftLines, setDraftLines] = useState<Record<string, { qty: string; note: string }>>({});
  const [draftVat, setDraftVat] = useState<VatRate>(20);
  const [draftTevkifat, setDraftTevkifat] = useState<TevkifatNum>(4);
  const [draftRetentionPct, setDraftRetentionPct] = useState("5");
  const [draftPriceDiff, setDraftPriceDiff] = useState("0");
  const [draftAdvance, setDraftAdvance] = useState("0");
  const [draftPenalty, setDraftPenalty] = useState("0");
  const [draftStamp, setDraftStamp] = useState("0");
  const [draftWithholding, setDraftWithholding] = useState("0");
  const [draftNotes, setDraftNotes] = useState("");
  const [overrunApproved, setOverrunApproved] = useState(false);
  const [overrunReason, setOverrunReason] = useState("");
  const [overrunDecision, setOverrunDecision] = useState(false);

  async function apiFetch(path: string, init?: RequestInit) {
    const orgId = data?.organization.id || storedOrganization();
    const res = await organizationFetch(path, init, orgId);
    if (res.status === 401) {
      goToLogin();
      throw new Error("Oturum gerekli.");
    }
    if (res.status === 428) {
      goToMfaSetup();
      throw new Error("İki aşamalı doğrulama kurulumu gerekli.");
    }
    return res;
  }

  async function loadList(keepContractId?: string, keepReportId?: string) {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/hakedis");
      const json = (await res.json()) as ListResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || "Hak ediş verileri alınamadı.");
      setData(json);
      rememberOrganization(json.organization.id);
      // Bildirimden gelen bağlantı (?report=) ilgili hak edişi doğrudan açar.
      const linked = keepReportId || selectedReportId ? undefined : json.reports.find((r) => r.id === new URLSearchParams(location.search).get("report"));
      if (linked) keepReportId = linked.id;
      const nextContract = keepContractId || linked?.contract_id || selectedContractId || json.contracts[0]?.id || "";
      setSelectedContractId(nextContract);
      const contractReports = json.reports.filter((r) => r.contract_id === nextContract);
      const nextReport = keepReportId || (contractReports.some((r) => r.id === selectedReportId) ? selectedReportId : contractReports[0]?.id || "");
      setSelectedReportId(nextReport);
      if (nextReport) {
        await loadDetail(nextReport, json.organization.id);
      } else {
        setDetail(null);
      }
    } catch (err) {
      setError(errorText(err, "Beklenmeyen bir hata oluştu."));
    } finally {
      setLoading(false);
    }
  }

  async function loadDetail(reportId: string, orgOverride?: string) {
    try {
      const orgId = orgOverride || data?.organization.id || storedOrganization();
      const res = await organizationFetch(`/api/hakedis/${encodeURIComponent(reportId)}`, undefined, orgId);
      const json = (await res.json()) as HakedisDetailBundle & { error?: string };
      if (!res.ok) throw new Error(json.error || "Hak ediş detayı alınamadı.");
      setDetail(json);
      const lineMap: Record<string, { qty: string; note: string }> = {};
      for (const m of json.measurements) {
        lineMap[m.boq_item_id] = {
          qty: String(m.current_qty_milli / 1000),
          note: m.note ?? "",
        };
      }
      setDraftLines(lineMap);
      setDraftVat(Number(json.report.vat_rate) as VatRate);
      setDraftTevkifat(Number(json.report.tevkifat_num) as TevkifatNum);
      setDraftRetentionPct(String(Number(json.report.retention_bps) / 100));
      setDraftPriceDiff(String(Number(json.report.price_diff_cents) / 100));
      setDraftAdvance(String(Number(json.report.advance_deduction_cents) / 100));
      setDraftPenalty(String(Number(json.report.penalty_deduction_cents) / 100));
      setDraftStamp(String(Number(json.report.stamp_rate_mpct) / 1000));
      setDraftWithholding(String(Number(json.report.withholding_rate_mpct) / 1000));
      setDraftNotes(json.report.notes ?? "");
      setOverrunApproved(false);
      setOverrunDecision(false);
      setOverrunReason(json.report.overrun_reason ?? "");
    } catch (err) {
      setError(errorText(err, "Hak ediş detayı yüklenemedi."));
    }
  }

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedContract = useMemo(
    () => data?.contracts.find((c) => c.id === selectedContractId) ?? null,
    [data, selectedContractId],
  );
  const contractBoq = useMemo(
    () => (data?.boqItems ?? []).filter((b) => b.contract_id === selectedContractId),
    [data, selectedContractId],
  );
  const contractReports = useMemo(
    () => (data?.reports ?? []).filter((r) => r.contract_id === selectedContractId),
    [data, selectedContractId],
  );

  // Live recalculation while editing draft
  const liveTotals = useMemo(() => {
    if (!detail) return null;
    if (detail.report.status === "onaylandi" || detail.report.status === "onay_bekliyor") {
      return detail.totals;
    }
    try {
      const retentionBps = Math.max(0, Math.min(10000, Math.round((Number(draftRetentionPct.replace(",", ".")) || 0) * 100)));
      return calculateHakedis({
        contractAmountCents: Number(detail.contract.contract_amount_cents),
        lines: detail.measurements.map((m) => ({
          boqItemId: m.boq_item_id,
          prevQtyMilli: Number(m.prev_qty_milli),
          prevAmountCentsOverride: Number(m.prev_amount_cents),
          currentQtyMilli: toMilli(draftLines[m.boq_item_id]?.qty ?? "0"),
          unitPriceCents: Number(m.unit_price_cents),
        })),
        priceDiffCents: toCents(draftPriceDiff),
        advanceDeductionCents: Math.max(0, toCents(draftAdvance)),
        retentionBps,
        penaltyDeductionCents: Math.max(0, toCents(draftPenalty)),
        stampRateMpct: toMilli(draftStamp),
        withholdingRateMpct: toMilli(draftWithholding),
        vatRate: draftVat,
        tevkifatNum: draftTevkifat,
      });
    } catch {
      return detail.totals;
    }
  }, [detail, draftLines, draftVat, draftTevkifat, draftRetentionPct, draftPriceDiff, draftAdvance, draftPenalty, draftStamp, draftWithholding]);

  const liveOverruns = useMemo(() => {
    if (!detail || !liveTotals) return [];
    if (detail.report.status === "onaylandi" || detail.report.status === "onay_bekliyor") return detail.overruns;
    return findOverruns({
      items: detail.measurements.map((m, idx) => ({
        boqItemId: m.boq_item_id,
        pozNo: m.poz_no,
        description: m.description,
        contractQtyMilli: Number(m.contract_qty_milli),
        cumulativeQtyMilli: liveTotals.lines[idx]?.cumulativeQtyMilli ?? Number(m.cumulative_qty_milli),
        currentQtyMilli: liveTotals.lines[idx]?.currentQtyMilli ?? Number(m.current_qty_milli),
      })),
      contractAmountCents: Number(detail.contract.contract_amount_cents),
      cumulativeGrossCents: liveTotals.cumulativeGrossCents,
      priceDiffCents: liveTotals.priceDiffCents,
    });
  }, [detail, liveTotals]);

  async function handleCreateContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    const fd = new FormData(event.currentTarget);
    const terms = contractFieldValues(fd);
    try {
      if (!terms) throw new Error("Avans tutarını 100.000 veya 100.000,50 biçiminde yazın.");
      const res = await apiFetch("/api/hakedis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_contract",
          ...terms,
          contractNo: fd.get("contractNo"),
          title: fd.get("title"),
          employerName: fd.get("employerName"),
          employerTaxNo: fd.get("employerTaxNo"),
          contractorName: fd.get("contractorName") || data?.branding.legal_name || data?.organization.name,
          contractDate: fd.get("contractDate"),
          contractAmountCents: toCents(String(fd.get("contractAmount") || "0")),
          currency: fd.get("currency") || "TRY",
          defaultVatRate: Number(fd.get("defaultVatRate") || 20),
          defaultTevkifatNum: Number(fd.get("defaultTevkifatNum") || 4),
          defaultRetentionBps: Math.round((Number(String(fd.get("defaultRetentionPct") || "5").replace(",", ".")) || 0) * 100),
        }),
      });
      const json = (await res.json()) as { id?: string; error?: string };
      if (!res.ok) throw new Error(json.error || "Sözleşme oluşturulamadı.");
      setShowNewContract(false);
      setNotice("Hak ediş sözleşmesi oluşturuldu. Şimdi keşif pozlarını ekleyebilirsiniz.");
      setTab("boq");
      await loadList(json.id, "");
    } catch (err) {
      setError(errorText(err, "Sözleşme kaydedilemedi."));
    } finally {
      setSaving(false);
    }
  }

  async function handleAddBoqItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedContractId) return;
    setSaving(true);
    setError("");
    setNotice("");
    const form = event.currentTarget;
    const fd = new FormData(form);
    try {
      const res = await apiFetch("/api/hakedis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_boq_item",
          contractId: selectedContractId,
          pozNo: fd.get("pozNo"),
          description: fd.get("description"),
          unit: fd.get("unit"),
          contractQtyMilli: toMilli(String(fd.get("contractQty") || "0")),
          unitPriceCents: toCents(String(fd.get("unitPrice") || "0")),
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Poz eklenemedi.");
      form.reset();
      setNotice("Keşif pozu birim fiyat cetveline eklendi.");
      await loadList(selectedContractId, selectedReportId);
    } catch (err) {
      setError(errorText(err, "Poz eklenemedi."));
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedContractId) return;
    setSaving(true);
    setError("");
    setNotice("");
    const fd = new FormData(event.currentTarget);
    try {
      const res = await apiFetch("/api/hakedis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_report",
          contractId: selectedContractId,
          periodStart: fd.get("periodStart"),
          periodEnd: fd.get("periodEnd"),
          notes: fd.get("notes"),
        }),
      });
      const json = (await res.json()) as { id?: string; hakedisNo?: number; error?: string };
      if (!res.ok) throw new Error(json.error || "Hak ediş dönemi oluşturulamadı.");
      setShowNewReport(false);
      setTab("yesil");
      setNotice(`Hak Ediş #${json.hakedisNo} oluşturuldu. Önceki onaylı metrajlar otomatik devredildi.`);
      await loadList(selectedContractId, json.id);
    } catch (err) {
      setError(errorText(err, "Hak ediş oluşturulamadı."));
    } finally {
      setSaving(false);
    }
  }

  /** Poz, koşul, vergi ayarı ve teminat iadesi: tek istek, sonra güncel liste. Başarıda true döner. */
  async function runAction(body: Record<string, unknown>, done: string): Promise<boolean> {
    if (saving) return false;
    setSaving(true); setError(""); setNotice("");
    try {
      const res = await apiFetch("/api/hakedis", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "İşlem tamamlanamadı.");
      await loadList(selectedContractId, selectedReportId);
      setNotice(done);
      return true;
    } catch (err) { setError(errorText(err, "İşlem tamamlanamadı.")); return false; } finally { setSaving(false); }
  }

  async function handleSaveDraft() {
    if (!detail) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const retentionBps = Math.max(0, Math.min(10000, Math.round((Number(draftRetentionPct.replace(",", ".")) || 0) * 100)));
      const res = await apiFetch(`/api/hakedis/${encodeURIComponent(detail.report.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          vatRate: draftVat,
          tevkifatNum: draftTevkifat,
          retentionBps,
          priceDiffCents: toCents(draftPriceDiff),
          advanceDeductionCents: Math.max(0, toCents(draftAdvance)),
          penaltyDeductionCents: Math.max(0, toCents(draftPenalty)),
          stampRateMpct: toMilli(draftStamp),
          withholdingRateMpct: toMilli(draftWithholding),
          notes: draftNotes,
          overrunApproved: liveOverruns.length > 0 ? overrunApproved : undefined,
          overrunReason: liveOverruns.length > 0 ? overrunReason.trim() : undefined,
          measurements: detail.measurements.map((m) => ({
            boqItemId: m.boq_item_id,
            currentQtyMilli: toMilli(draftLines[m.boq_item_id]?.qty ?? "0"),
            note: draftLines[m.boq_item_id]?.note ?? "",
          })),
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Hak ediş kaydedilemedi.");
      setNotice("Hak ediş metrajı ve kesinti değerleri kaydedildi.");
      await loadList(selectedContractId, detail.report.id);
    } catch (err) {
      setError(errorText(err, "Hak ediş güncellenemedi."));
    } finally {
      setSaving(false);
    }
  }

  async function handleWorkflowAction(action: "submit" | "approve" | "reject" | "reopen") {
    if (!detail) return;
    if (action === "reject" && rejectNote.trim().length < 5) {
      setError("Reddetme gerekçesi en az 5 karakter olmalıdır.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/hakedis/${encodeURIComponent(detail.report.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          decisionNote: action === "reject" ? rejectNote.trim() : undefined,
          overrunApproved: liveOverruns.length === 0 ? undefined : action === "submit" ? overrunApproved : action === "approve" ? overrunDecision : undefined,
          overrunReason: action === "submit" && liveOverruns.length > 0 ? overrunReason.trim() : undefined,
        }),
      });
      const json = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        // Tutar bu arada değiştiyse güncel hesap ekrana gelmeden yeni karar istenmez.
        if (["PREVIOUS_CHANGED", "REPORT_CHANGED"].includes(json.code ?? "")) await loadList(selectedContractId, detail.report.id);
        throw new Error(json.error || "İşlem tamamlanamadı.");
      }
      setRejectNote("");
      const labels: Record<typeof action, string> = {
        submit: "Hak ediş onaya gönderildi.",
        approve: "Hak ediş onaylandı ve değiştirilemez şekilde kilitlendi.",
        reject: "Hak ediş gerekçesiyle reddedildi.",
        reopen: "Hak ediş düzenleme için tekrar taslağa alındı.",
      };
      // Bildirim güncel durum ekrana geldikten sonra yazılır; hemen basılan belge eski durumu göstermesin.
      await loadList(selectedContractId, detail.report.id);
      setNotice(labels[action]);
    } catch (err) {
      setError(errorText(err, "Onay akışı güncellenemedi."));
    } finally {
      setSaving(false);
    }
  }

  async function handleDownloadExcel() {
    if (!detail) return;
    setError("");
    try {
      const res = await apiFetch(`/api/hakedis/${encodeURIComponent(detail.report.id)}?format=xlsx`);
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || "Excel dosyası oluşturulamadı.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `hakedis-${detail.contract.contract_no}-no-${detail.report.hakedis_no}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorText(err, "Excel indirilemedi."));
    }
  }

  const isLocked = detail?.report.status === "onaylandi" || detail?.report.status === "onay_bekliyor";
  const isSelfActor =
    !!detail &&
    !!data?.user.id &&
    (detail.report.prepared_by === data.user.id || detail.report.submitted_by === data.user.id || detail.editorIds.includes(data.user.id));

  return (
    <CorporateShell
      activeHref="/hakedis"
      title="Hak ediş"
      organizationName={data?.branding.legal_name || data?.organization.name}
    >
      <div className="hk-page">
        <div className="hk-container">
          <header className="hk-topbar hk-no-print">
            <div className="hk-topbar-left">
              <div className="hk-brand-mark">
                {data?.branding.logo_data_url && (
                  <img className="hk-brand-logo" src={data.branding.logo_data_url} alt={data.branding.legal_name || "Firma logosu"} />
                )}
                <div>
                  <h1>Hak ediş</h1>
                  <small>{data?.branding.legal_name || data?.organization.name || "Kurumsal çalışma alanı"}</small>
                </div>
              </div>
            </div>
          <div className="hk-toolbar">
            {data?.canEdit && <button type="button" className="hk-btn hk-btn-ghost" onClick={() => setShowNewContract((v) => !v)}>
              <Plus size={16} /> Yeni sözleşme
            </button>}
            {data?.canEdit && selectedContract && (
              <button type="button" className="hk-btn hk-btn-ghost" onClick={() => setShowNewReport((v) => !v)}>
                <Plus size={16} /> Yeni dönem
              </button>
            )}
            {detail && (
              <>
                <button type="button" className="hk-btn" onClick={() => void handleDownloadExcel()}>
                  <FileSpreadsheet size={16} /> Excel indir
                </button>
                <button
                  type="button"
                  className="hk-btn hk-btn-primary"
                  onClick={() => window.print()}
                >
                  <Printer size={16} /> PDF / Yazdır
                </button>
              </>
            )}
          </div>
        </header>

        {error && (
          <div className="hk-alert error hk-no-print" role="alert">
            <span><AlertTriangle size={16} /> {error}</span>
            <button type="button" className="hk-btn" onClick={() => setError("")}>Kapat</button>
          </div>
        )}
        {notice && (
          <div className="hk-alert success hk-no-print" role="status">
            <span><Check size={16} /> {notice}</span>
            <button type="button" className="hk-btn" onClick={() => setNotice("")}>Kapat</button>
          </div>
        )}

        {showNewContract && (
          <section className="hk-card hk-no-print">
            <div className="hk-card-head">
              <h2>Yeni Hak Ediş Sözleşmesi</h2>
              <button type="button" className="hk-btn" onClick={() => setShowNewContract(false)}>Vazgeç</button>
            </div>
            <form className="hk-form-grid" onSubmit={handleCreateContract}>
              <label className="hk-field"><span>Sözleşme No</span><input name="contractNo" required placeholder="Örn. SZL-2026-001" /></label>
              <label className="hk-field"><span>İşin Adı</span><input name="title" required placeholder="Örn. Mekanik Tesisat Taahhüt İşi" /></label>
              <label className="hk-field"><span>İşveren / İdare</span><input name="employerName" required placeholder="Örn. Anadolu Sanayi A.Ş." /></label>
              <label className="hk-field"><span>İşveren VKN</span><input name="employerTaxNo" placeholder="10 haneli vergi no" /></label>
              <label className="hk-field"><span>Yüklenici unvanı</span><input name="contractorName" defaultValue={data?.branding.legal_name || data?.organization.name || ""} /></label>
              <label className="hk-field"><span>Sözleşme Tarihi</span><input name="contractDate" type="date" /></label>
              <label className="hk-field"><span>Sözleşme Bedeli</span><input name="contractAmount" type="text" inputMode="decimal" required placeholder="1.500.000,00" /></label>
              <label className="hk-field">
                <span>Para Birimi</span>
                <select name="currency" defaultValue="TRY">
                  {ALLOWED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className="hk-field">
                <span>Varsayılan KDV</span>
                <select name="defaultVatRate" defaultValue="20">
                  {ALLOWED_VAT_RATES.map((r) => <option key={r} value={r}>%{r}</option>)}
                </select>
              </label>
              <label className="hk-field">
                <span>Varsayılan KDV Tevkifat</span>
                <select name="defaultTevkifatNum" defaultValue="0">
                  {ALLOWED_TEVKIFAT_NUMS.map((n) => <option key={n} value={n}>{tevkifatLabel(n)}</option>)}
                </select>
              </label>
              <label className="hk-field"><span>Varsayılan Teminat (%)</span><input name="defaultRetentionPct" type="number" min="0" max="100" step="0.01" defaultValue="5" /></label>
              <ContractFields />
              <div className="hk-field full">
                <button type="submit" className="hk-btn hk-btn-primary" disabled={saving}>
                  {saving ? "Kaydediliyor..." : "Sözleşmeyi kaydet"}
                </button>
              </div>
            </form>
          </section>
        )}

        {showNewReport && selectedContract && (
          <section className="hk-card hk-no-print">
            <div className="hk-card-head">
              <h2>Yeni Hak Ediş Dönemi — {selectedContract.contract_no}</h2>
              <button type="button" className="hk-btn" onClick={() => setShowNewReport(false)}>Vazgeç</button>
            </div>
            <form className="hk-form-grid" onSubmit={handleCreateReport}>
              <label className="hk-field"><span>Dönem Başlangıcı</span><input name="periodStart" type="date" required /></label>
              <label className="hk-field"><span>Dönem Bitişi</span><input name="periodEnd" type="date" required /></label>
              <label className="hk-field"><span>Açıklama / Not</span><input name="notes" placeholder="Örn. 1. dönem saha metrajı" /></label>
              <div className="hk-field full">
                <button type="submit" className="hk-btn hk-btn-primary" disabled={saving}>
                  {saving ? "Oluşturuluyor..." : "Dönemi Oluştur ve Önceki Onaylı Metrajı Devret"}
                </button>
              </div>
            </form>
          </section>
        )}

        {loading && !data ? (
          <section className="hk-card"><p className="hk-muted">Hak ediş çalışma alanı yükleniyor…</p></section>
        ) : (
          <div className="hk-grid-main">
            {/* Left sidebar: Contracts & Reports */}
            <aside className="hk-card hk-picker hk-no-print">
              <div className="hk-card-head">
                <h2>Sözleşmeler ({data?.contracts.length ?? 0})</h2>
              </div>
              {!data?.contracts.length ? (
                <p className="hk-muted">Henüz hak ediş sözleşmesi yok. Üstteki “Yeni sözleşme” ile başlayın.</p>
              ) : (
                <div className="hk-list">
                  {data.contracts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`hk-list-item ${c.id === selectedContractId ? "active" : ""}`}
                      onClick={() => {
                        setSelectedContractId(c.id);
                        const firstRep = data.reports.find((r) => r.contract_id === c.id);
                        setSelectedReportId(firstRep?.id ?? "");
                        if (firstRep) void loadDetail(firstRep.id);
                        else setDetail(null);
                      }}
                    >
                      <strong>{c.contract_no} · {c.title}</strong>
                      <small>{c.employer_name}</small>
                      <small>{formatCents(c.contract_amount_cents, c.currency)}</small>
                    </button>
                  ))}
                </div>
              )}

              {selectedContract && (
                <>
                  <div className="hk-card-head">
                    <h3>Hak Ediş Dönemleri ({contractReports.length})</h3>
                  </div>
                  {!contractReports.length ? (
                    <p className="hk-muted">Bu sözleşmeye ait hak ediş dönemi yok.</p>
                  ) : (
                    <div className="hk-list">
                      {contractReports.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className={`hk-list-item ${r.id === selectedReportId ? "active" : ""}`}
                          onClick={() => {
                            setSelectedReportId(r.id);
                            void loadDetail(r.id);
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                            <strong>Hak Ediş #{r.hakedis_no}</strong>
                            <span className={`hk-badge ${r.status}`}>{hakedisStatusLabel(r.status)}</span>
                          </div>
                          <small>{formatDateTr(r.period_start)} - {formatDateTr(r.period_end)}</small>
                          <small>Net: {formatCents(r.totals.netPayableCents, selectedContract.currency)}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </aside>

            {/* Right main content */}
            <main style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {selectedContract && (
                <div className="hk-tabs hk-no-print" role="group" aria-label="Hak ediş bölümleri">
                  <button type="button" className={`hk-tab ${tab === "yesil" ? "active" : ""}`} onClick={() => setTab("yesil")}>
                    Yeşil defter ve hesap
                  </button>
                  <button type="button" className={`hk-tab ${tab === "boq" ? "active" : ""}`} onClick={() => setTab("boq")}>
                    Pozlar ({contractBoq.length})
                  </button>
                  <button type="button" className={`hk-tab ${tab === "terms" ? "active" : ""}`} aria-pressed={tab === "terms"} onClick={() => setTab("terms")}>
                    Koşullar ve vergi
                  </button>
                  <button type="button" className={`hk-tab ${tab === "print" ? "active" : ""}`} onClick={() => setTab("print")}>
                    Belge önizleme
                  </button>
                </div>
              )}

              {/* Tab: BOQ */}
              {selectedContract && tab === "boq" && (
                <section className="hk-card hk-no-print">
                  <div className="hk-card-head">
                    <h2>Birim Fiyat Cetveli (Keşif Pozları) — {selectedContract.contract_no}</h2>
                  </div>
                  {data?.canEdit && <form className="hk-form-grid" onSubmit={handleAddBoqItem}>
                    <label className="hk-field"><span>Poz No</span><input name="pozNo" required placeholder="Örn. 15.120.1001" /></label>
                    <label className="hk-field"><span>İş Kalemi Tanımı</span><input name="description" required placeholder="Örn. Galvaniz hava kanalı montajı" /></label>
                    <label className="hk-field">
                      <span>Birim</span>
                      <select name="unit" defaultValue="m2">
                        {ALLOWED_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </label>
                    <label className="hk-field"><span>Sözleşme Miktarı</span><input name="contractQty" type="number" min="0" step="0.001" required placeholder="250.000" /></label>
                    <label className="hk-field"><span>Birim Fiyat ({selectedContract.currency})</span><input name="unitPrice" type="text" inputMode="decimal" required placeholder="10.000,00" /></label>
                    <div className="hk-field" style={{ justifyContent: "flex-end" }}>
                      <button type="submit" className="hk-btn hk-btn-primary" disabled={saving}>
                        <Plus size={15} /> Poz Ekle
                      </button>
                    </div>
                  </form>}
                  <BoqTable items={contractBoq} currency={selectedContract.currency} canEdit={!!data?.canEdit} busy={saving} onAction={runAction} />
                </section>
              )}

              {selectedContract && tab === "terms" && (
                <HakedisTerms key={selectedContract.id} contract={selectedContract} balances={detail?.contract.id === selectedContract.id ? detail.balances : null}
                  notice={detail?.contract.id === selectedContract.id ? detail.publicNotice : null} settings={data?.taxSettings ?? []} canEdit={!!data?.canEdit} busy={saving} onAction={runAction} />
              )}

              {/* Yeşil defter ve hesap */}
              {detail && liveTotals && tab === "yesil" && (
                <>
                  {/* KPI strip */}
                  <section className="hk-kpi-grid hk-no-print">
                    <div className="hk-kpi">
                      <span>Kümülatif Gerçekleşme</span>
                      <strong>{formatPercentTr(liveTotals.contractCompletionPct)}</strong>
                      <small className="hk-muted">{formatCents(liveTotals.cumulativeGrossCents, detail.contract.currency)}</small>
                    </div>
                    <div className="hk-kpi">
                      <span>Bu Dönem (KDV Hariç)</span>
                      <strong>{formatCents(liveTotals.subtotalWithPriceDiffCents, detail.contract.currency)}</strong>
                      <small className="hk-muted">Önceki: {formatCents(liveTotals.prevCumulativeCents, detail.contract.currency)}</small>
                    </div>
                    <div className="hk-kpi">
                      <span>Ödenecek KDV / Kesinti</span>
                      <strong>{formatCents(liveTotals.payableVatCents, detail.contract.currency)}</strong>
                      <small className="hk-muted">Kesinti: {formatCents(liveTotals.totalDeductionsCents, detail.contract.currency)}</small>
                    </div>
                    <div className="hk-kpi highlight">
                      <span>NET ÖDENECEK TUTAR</span>
                      <strong>{formatCents(liveTotals.netPayableCents, detail.contract.currency)}</strong>
                      <small className="hk-muted">Tevkifat: {tevkifatLabel(liveTotals.tevkifatNum)}</small>
                    </div>
                  </section>

                  {/* Workflow & SoD Bar */}
                  <section className="hk-sod-bar hk-no-print">
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <span className={`hk-badge ${detail.report.status}`}>
                        {detail.report.status === "onaylandi" && <Lock size={13} />}
                        {hakedisStatusLabel(detail.report.status)}
                      </span>
                      <span className="hk-muted">
                        Hak Ediş #{detail.report.hakedis_no} · {formatDateTr(detail.report.period_start)} - {formatDateTr(detail.report.period_end)}
                      </span>
                      {detail.report.decision_note && (
                        <span className="hk-muted">· Karar notu: <b>{detail.report.decision_note}</b></span>
                      )}
                    </div>
                    <div className="hk-toolbar">
                      {detail.report.status === "taslak" && (
                        <>
                          <button type="button" className="hk-btn hk-btn-primary" disabled={saving} onClick={() => void handleSaveDraft()}>
                            Değişiklikleri Kaydet
                          </button>
                          <button type="button" className="hk-btn hk-btn-success" disabled={saving} onClick={() => void handleWorkflowAction("submit")}>
                            <Send size={15} /> Onaya Gönder
                          </button>
                        </>
                      )}
                      {detail.report.status === "onay_bekliyor" && (
                        isSelfActor ? (
                          <span className="hk-muted" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <ShieldAlert size={16} /> Görevler ayrılığı: hazırlayan, düzenleyen veya gönderen kişi onaylayamaz.
                          </span>
                        ) : (
                          <>
                            <button type="button" className="hk-btn hk-btn-success" disabled={saving || (liveOverruns.length > 0 && !overrunDecision)} onClick={() => void handleWorkflowAction("approve")}>
                              <CheckCircle2 size={15} /> Onayla ve Kilitle
                            </button>
                            <button type="button" className="hk-btn hk-btn-danger" disabled={saving} onClick={() => void handleWorkflowAction("reject")}>
                              <XCircle size={15} /> Reddet
                            </button>
                          </>
                        )
                      )}
                      {detail.report.status === "reddedildi" && (
                        <button type="button" className="hk-btn" disabled={saving} onClick={() => void handleWorkflowAction("reopen")}>
                          <RotateCcw size={15} /> Taslağa Geri Al
                        </button>
                      )}
                    </div>
                    {detail.report.status === "onay_bekliyor" && !isSelfActor && (
                      <div className="hk-reject-box">
                        <input
                          value={rejectNote}
                          onChange={(e) => setRejectNote(e.target.value)}
                          placeholder="Reddetme gerekçesi (reddetmek için en az 5 karakter zorunlu)..."
                        />
                      </div>
                    )}
                  </section>

                  {isLocked && liveOverruns.length > 0 && (
                    <section className="hk-overrun-box hk-no-print" role={detail.report.status === "onay_bekliyor" ? "alert" : "note"}>
                      <strong><AlertTriangle size={16} aria-hidden="true" /> Bu hak edişte sözleşme aşımı var</strong>
                      <ul>{liveOverruns.map((o) => <li key={o.boqItemId}>{overrunLabel(o)} — {o.description}</li>)}</ul>
                      <p className="hk-muted">Hazırlayanın gerekçesi: <b>{detail.report.overrun_reason || "Yazılmamış"}</b></p>
                      {detail.report.status === "onaylandi"
                        ? <p className="hk-muted">Aşımı onaylayan: <b>{detail.overrunApprovedByName || "Kayıtlı değil"}</b></p>
                        : !isSelfActor && <label className="hk-overrun-check"><input type="checkbox" checked={overrunDecision} onChange={(e) => setOverrunDecision(e.target.checked)} /><span>Aşımı ve gerekçesini inceledim, aşımı onaylıyorum</span></label>}
                    </section>
                  )}

                  {/* Configurable Tax & Deductions */}
                  <section className="hk-card hk-no-print">
                    <div className="hk-card-head">
                      <h3>Vergi, Tevkifat ve Kesinti Parametreleri</h3>
                      <span className="hk-muted">{detail.report.tax_source ? `Oran dayanağı: ${detail.report.tax_source}` : "Damga vergisi ve stopaj oranı girilmedi. Varsayılan oranı “Koşullar ve vergi” bölümünden tanımlayın."}</span>
                    </div>
                    <div className="hk-form-grid">
                      <label className="hk-field">
                        <span>KDV Oranı</span>
                        <select value={draftVat} disabled={isLocked} onChange={(e) => setDraftVat(Number(e.target.value) as VatRate)}>
                          {ALLOWED_VAT_RATES.map((r) => <option key={r} value={r}>%{r}</option>)}
                        </select>
                      </label>
                      <label className="hk-field">
                        <span>KDV Tevkifat Oranı</span>
                        <select value={draftTevkifat} disabled={isLocked} onChange={(e) => setDraftTevkifat(Number(e.target.value) as TevkifatNum)}>
                          {ALLOWED_TEVKIFAT_NUMS.map((n) => <option key={n} value={n}>{tevkifatLabel(n)}</option>)}
                        </select>
                      </label>
                      <label className="hk-field">
                        <span>Teminat Kesintisi (%)</span>
                        <input type="number" min="0" max="100" step="0.01" disabled={isLocked} value={draftRetentionPct} onChange={(e) => setDraftRetentionPct(e.target.value)} />
                      </label>
                      <label className="hk-field">
                        <span>Fiyat Farkı ({detail.contract.currency})</span>
                        <input type="text" inputMode="decimal" disabled={isLocked} value={draftPriceDiff} onChange={(e) => setDraftPriceDiff(e.target.value)} />
                      </label>
                      <label className="hk-field">
                        <span>Avans Mahsubu ({detail.contract.currency})</span>
                        <input type="text" inputMode="decimal" disabled={isLocked} value={draftAdvance} onChange={(e) => setDraftAdvance(e.target.value)} />
                      </label>
                      <label className="hk-field">
                        <span>Damga vergisi (%)</span>
                        <input type="number" min="0" max="100" step="0.001" disabled={isLocked} value={draftStamp} onChange={(e) => setDraftStamp(e.target.value)} />
                      </label>
                      <label className="hk-field">
                        <span>Stopaj (%)</span>
                        <input type="number" min="0" max="100" step="0.001" disabled={isLocked} value={draftWithholding} onChange={(e) => setDraftWithholding(e.target.value)} />
                      </label>
                      <label className="hk-field">
                        <span>Ceza / SGK / Diğer Kesinti ({detail.contract.currency})</span>
                        <input type="text" inputMode="decimal" disabled={isLocked} value={draftPenalty} onChange={(e) => setDraftPenalty(e.target.value)} />
                      </label>
                      <label className="hk-field full">
                        <span>Dönem Notları</span>
                        <input disabled={isLocked} value={draftNotes} onChange={(e) => setDraftNotes(e.target.value)} placeholder="Hak edişe ilişkin açıklama veya kesinti notu..." />
                      </label>
                    </div>
                  </section>

                  {(detail.publicNotice || detail.balances.advanceTotalCents !== null || (liveTotals.tevkifatNum > 0 && detail.contract.currency === "TRY")) && (
                    <section className="hk-hints hk-no-print" aria-label="Kontrol notları">
                      {detail.publicNotice && <p className={`hk-hint ${detail.publicNotice.level}`}>{detail.publicNotice.text}</p>}
                      {detail.balances.advanceTotalCents !== null && <p className="hk-hint">Avans: verilen {formatCents(detail.balances.advanceTotalCents, detail.contract.currency)}, onaylı dönemlerde düşülen {formatCents(detail.balances.advanceUsedCents, detail.contract.currency)}, düşülebilecek en çok {formatCents(Math.max(0, detail.balances.advanceTotalCents - detail.balances.advanceUsedCents), detail.contract.currency)}.</p>}
                      {liveTotals.tevkifatNum > 0 && detail.contract.currency === "TRY" && (detail.tevkifatLimit
                        ? liveTotals.subtotalWithPriceDiffCents + liveTotals.vatCents < detail.tevkifatLimit.value && <p className="hk-hint uyari">KDV dahil dönem tutarı, tevkifat alt sınırının ({formatCents(detail.tevkifatLimit.value)}; {detail.tevkifatLimit.source}) altında. Tevkifat uygulanıp uygulanmayacağını mali müşavirinize sorun.</p>
                        : <p className="hk-hint">Bu dönemin yılı için tevkifat alt sınırı tanımlı değil. Tebliğ yayımlandıysa “Koşullar ve vergi” bölümünden girin.</p>)}
                    </section>
                  )}

                  {/* Yeşil Defter Measurements Table */}
                  <section className="hk-card hk-no-print">
                    <div className="hk-card-head">
                      <h3>Yeşil Defter / Metraj Girişi</h3>
                    </div>
                    {liveOverruns.length > 0 && !isLocked && (
                      <div className="hk-overrun-box" role="alert">
                        <strong>
                          <AlertTriangle size={16} aria-hidden="true" /> Sözleşme aşımı var ({liveOverruns.map(overrunLabel).join(", ")})
                        </strong>
                        <p className="hk-muted">
                          Kaydetmek ve onaya göndermek için gerekçe yazın. Aşımı, hak edişi onaylayan kişi onaylar.
                        </p>
                        <label className="hk-overrun-check">
                          <input
                            type="checkbox"
                            checked={overrunApproved}
                            onChange={(e) => setOverrunApproved(e.target.checked)}
                          />
                          <span>Aşımı gördüm, miktarları kontrol ettim</span>
                        </label>
                        <input
                          className="hk-overrun-reason"
                          value={overrunReason}
                          onChange={(e) => setOverrunReason(e.target.value)}
                          placeholder="Aşım gerekçesi (en az 10 karakter, örn. iş artışı / revize proje onayı)..."
                          aria-label="Sözleşme miktarı aşım gerekçesi"
                        />
                      </div>
                    )}
                    <div className="hk-table-wrap" role="region" aria-label="Tablo" tabIndex={0}>
                      <table className="hk-table">
                        <thead>
                          <tr>
                            <th>Poz No</th>
                            <th>İş Kalemi</th>
                            <th>Birim</th>
                            <th className="num">Sözleşme</th>
                            <th className="num">Önceki</th>
                            <th className="num">Bu Dönem</th>
                            <th className="num">Kümülatif</th>
                            <th className="num">Birim Fiyat</th>
                            <th className="num">Kümülatif Tutar</th>
                            <th>Not</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.measurements.map((m, idx) => {
                            const lineCalc = liveTotals.lines[idx];
                            return (
                              <tr key={m.id}>
                                <td><strong>{m.poz_no}</strong></td>
                                <td>{m.description}</td>
                                <td>{m.unit}</td>
                                <td className="num">{formatMilli(m.contract_qty_milli)}</td>
                                <td className="num">{formatMilli(m.prev_qty_milli)}</td>
                                <td className="num">
                                  <input
                                    className="cell-input"
                                    type="number"
                                    min="0"
                                    step="0.001"
                                    disabled={isLocked}
                                    aria-label={`${m.poz_no} ${m.description} bu dönem miktarı (${m.unit})`}
                                    value={draftLines[m.boq_item_id]?.qty ?? "0"}
                                    onChange={(e) =>
                                      setDraftLines((prev) => ({
                                        ...prev,
                                        [m.boq_item_id]: { qty: e.target.value, note: prev[m.boq_item_id]?.note ?? "" },
                                      }))
                                    }
                                  />
                                </td>
                                <td className="num">{formatMilli(lineCalc?.cumulativeQtyMilli ?? m.cumulative_qty_milli)}</td>
                                <td className="num">{formatCents(m.unit_price_cents, detail.contract.currency)}</td>
                                <td className="num"><strong>{formatCents(lineCalc?.cumulativeAmountCents ?? m.cumulative_amount_cents, detail.contract.currency)}</strong></td>
                                <td>
                                  <input
                                    className="cell-note"
                                    disabled={isLocked}
                                    aria-label={`${m.poz_no} ${m.description} metraj notu`}
                                    value={draftLines[m.boq_item_id]?.note ?? ""}
                                    placeholder="Mahal / not"
                                    onChange={(e) =>
                                      setDraftLines((prev) => ({
                                        ...prev,
                                        [m.boq_item_id]: { qty: prev[m.boq_item_id]?.qty ?? "0", note: e.target.value },
                                      }))
                                    }
                                  />
                                </td>
                              </tr>
                            );
                          })}
                          <tr className="total-row">
                            <td colSpan={8}>KÜMÜLATİF YAPILAN İŞ TOPLAMI</td>
                            <td className="num">{formatCents(liveTotals.cumulativeGrossCents, detail.contract.currency)}</td>
                            <td />
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              )}

              {/* Official A4 Printable Document (shown on Print tab AND always rendered for print) */}
              {detail && liveTotals && (
                <article className={`hk-print-sheet ${tab === "print" ? "" : "hk-print-only"}`}>
                  <header className="hk-antet">
                    <div>
                      {detail.branding.logo_data_url ? (
                        <img className="hk-antet-logo" src={detail.branding.logo_data_url} alt={detail.branding.legal_name || "Kurumsal Logo"} />
                      ) : (
                        <strong>{detail.branding.legal_name || detail.contract.contractor_name || data?.organization.name}</strong>
                      )}
                    </div>
                    <div className="hk-antet-info">
                      <strong>{detail.branding.legal_name || detail.contract.contractor_name || data?.organization.name}</strong>
                      {(detail.branding.tax_office || detail.branding.tax_number) && (
                        <div>V.D.: {detail.branding.tax_office || "—"} · VKN: {detail.branding.tax_number || "—"}</div>
                      )}
                      {detail.branding.address && <div>{detail.branding.address}</div>}
                      {(detail.branding.bank_name || detail.branding.iban) && (
                        <div>{detail.branding.bank_name ? `${detail.branding.bank_name} · ` : ""}{formatIban(detail.branding.iban)}</div>
                      )}
                    </div>
                  </header>

                  <div className="hk-doc-banner">
                    RESMİ HAK EDİŞ RAPORU VE İCMALİ — HAK EDİŞ NO: {detail.report.hakedis_no}
                  </div>

                  <section className="hk-meta-grid">
                    <div className="hk-meta-row"><span>İşveren / İdare</span><strong>{detail.contract.employer_name}</strong></div>
                    <div className="hk-meta-row"><span>İşveren VKN</span><strong>{detail.contract.employer_tax_no || "—"}</strong></div>
                    <div className="hk-meta-row"><span>Sözleşme No</span><strong>{detail.contract.contract_no}</strong></div>
                    <div className="hk-meta-row"><span>Sözleşme Tarihi</span><strong>{detail.contract.contract_date ? formatDateTr(detail.contract.contract_date) : "Belirtilmedi"}</strong></div>
                    <div className="hk-meta-row"><span>İşin Adı</span><strong>{detail.contract.title}</strong></div>
                    <div className="hk-meta-row"><span>Hak Ediş Dönemi</span><strong>{formatDateTr(detail.report.period_start)} - {formatDateTr(detail.report.period_end)}</strong></div>
                    <div className="hk-meta-row"><span>Sözleşme Bedeli</span><strong>{formatCents(detail.contract.contract_amount_cents, detail.contract.currency)}</strong></div>
                    <div className="hk-meta-row"><span>Gerçekleşme / Durum</span><strong>{formatPercentTr(liveTotals.contractCompletionPct)} · {hakedisStatusLabel(detail.report.status)}</strong></div>
                  </section>

                  <section>
                    <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>1. Hak Ediş İcmali</h3>
                    <table className="hk-table">
                      <thead>
                        <tr>
                          <th>İcmal Kalemi</th>
                          <th className="num">Oran / Bilgi</th>
                          <th className="num">Tutar ({detail.contract.currency})</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr><td>Önceki Hak Edişler Kümülatif Tutarı</td><td /><td className="num">{formatCents(liveTotals.prevCumulativeCents, detail.contract.currency)}</td></tr>
                        <tr><td>Bu Dönem Yapılan İş Tutarı</td><td /><td className="num">{formatCents(liveTotals.currentGrossCents, detail.contract.currency)}</td></tr>
                        <tr><td><strong>Toplam Kümülatif Yapılan İş Tutarı</strong></td><td className="num">{formatPercentTr(liveTotals.contractCompletionPct)}</td><td className="num"><strong>{formatCents(liveTotals.cumulativeGrossCents, detail.contract.currency)}</strong></td></tr>
                        <tr><td>Fiyat Farkı</td><td /><td className="num">{formatCents(liveTotals.priceDiffCents, detail.contract.currency)}</td></tr>
                        <tr><td><strong>Bu Dönem Hak Ediş Toplamı (KDV Matrahı)</strong></td><td /><td className="num"><strong>{formatCents(liveTotals.subtotalWithPriceDiffCents, detail.contract.currency)}</strong></td></tr>
                        <tr><td>Hesaplanan KDV</td><td className="num">%{liveTotals.vatRate}</td><td className="num">{formatCents(liveTotals.vatCents, detail.contract.currency)}</td></tr>
                        <tr><td>KDV Tevkifatı</td><td className="num">{tevkifatLabel(liveTotals.tevkifatNum)}</td><td className="num">{formatDeductionCents(liveTotals.tevkifatCents, detail.contract.currency)}</td></tr>
                        <tr><td>Ödenecek KDV</td><td /><td className="num">{formatCents(liveTotals.payableVatCents, detail.contract.currency)}</td></tr>
                        <tr><td>Teminat Kesintisi</td><td className="num">{formatPercentTr(liveTotals.retentionBps / 100)}</td><td className="num">{formatDeductionCents(liveTotals.retentionCents, detail.contract.currency)}</td></tr>
                        <tr><td>Avans Mahsubu</td><td /><td className="num">{formatDeductionCents(liveTotals.advanceDeductionCents, detail.contract.currency)}</td></tr>
                        <tr><td>Damga Vergisi</td><td className="num">{formatRateMpct(liveTotals.stampRateMpct)}</td><td className="num">{formatDeductionCents(liveTotals.stampTaxCents, detail.contract.currency)}</td></tr>
                        <tr><td>Stopaj</td><td className="num">{formatRateMpct(liveTotals.withholdingRateMpct)}</td><td className="num">{formatDeductionCents(liveTotals.withholdingCents, detail.contract.currency)}</td></tr>
                        <tr><td>Ceza / SGK / Diğer Kesintiler</td><td /><td className="num">{formatDeductionCents(liveTotals.penaltyDeductionCents, detail.contract.currency)}</td></tr>
                        <tr><td><strong>Toplam Kesintiler</strong></td><td /><td className="num"><strong>{formatDeductionCents(liveTotals.totalDeductionsCents, detail.contract.currency)}</strong></td></tr>
                        <tr className="total-row"><td>NET ÖDENECEK HAK EDİŞ TUTARI</td><td className="num">{detail.contract.currency}</td><td className="num">{formatCents(liveTotals.netPayableCents, detail.contract.currency)}</td></tr>
                      </tbody>
                    </table>
                    {(detail.report.tax_source || detail.report.notes) && <p className="hk-doc-note">{detail.report.tax_source && <>Vergi oranlarının dayanağı: {detail.report.tax_source}. </>}{detail.report.notes && <>Dönem notu: {detail.report.notes}</>}</p>}
                  </section>

                  <section>
                    <h3 style={{ margin: "0 0 8px", fontSize: "0.95rem" }}>2. Yeşil Defter (Kalem Bazlı Kümülatif Metraj)</h3>
                    <table className="hk-table">
                      <thead>
                        <tr>
                          <th>Poz No</th>
                          <th>İş Kalemi</th>
                          <th>Birim</th>
                          <th className="num">Sözleşme</th>
                          <th className="num">Önceki</th>
                          <th className="num">Bu Dönem</th>
                          <th className="num">Kümülatif</th>
                          <th className="num">Birim Fiyat</th>
                          <th className="num">Kümülatif Tutar</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.measurements.map((m, idx) => {
                          const line = liveTotals.lines[idx];
                          return (
                            <tr key={m.id}>
                              <td>{m.poz_no}</td>
                              <td>{m.description}</td>
                              <td>{m.unit}</td>
                              <td className="num">{formatMilli(m.contract_qty_milli)}</td>
                              <td className="num">{formatMilli(m.prev_qty_milli)}</td>
                              <td className="num">{formatMilli(line?.currentQtyMilli ?? m.current_qty_milli)}</td>
                              <td className="num">{formatMilli(line?.cumulativeQtyMilli ?? m.cumulative_qty_milli)}</td>
                              <td className="num">{formatCents(m.unit_price_cents, detail.contract.currency)}</td>
                              <td className="num">{formatCents(line?.cumulativeAmountCents ?? m.cumulative_amount_cents, detail.contract.currency)}</td>
                            </tr>
                          );
                        })}
                        <tr className="total-row">
                          <td colSpan={8}>TOPLAM KÜMÜLATİF TUTAR</td>
                          <td className="num">{formatCents(liveTotals.cumulativeGrossCents, detail.contract.currency)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </section>

                  <section className="hk-signatures">
                    <div className="hk-sig-col">
                      <header>HAZIRLAYAN</header>
                      <div className="hk-sig-person">
                        <strong>{documentSigners(detail.report, detail.branding).prepared}</strong>{" "}
                        <small>Hak Ediş Hazırlama</small>
                      </div>
                      <div className="hk-sig-line">İmza / Tarih</div>
                    </div>
                    <div className="hk-sig-col">
                      <header>KONTROL EDEN</header>
                      <div className="hk-sig-person">
                        <strong>{documentSigners(detail.report, detail.branding).checked}</strong>{" "}
                        <small>Teknik / Mali Kontrol</small>
                      </div>
                      <div className="hk-sig-line">İmza / Tarih</div>
                    </div>
                    <div className="hk-sig-col">
                      <header>ONAYLAYAN</header>
                      <div className="hk-sig-person">
                        <strong>{documentSigners(detail.report, detail.branding).approved}</strong>{" "}
                        <small>{detail.branding.signatory_title || "Yetkili Onay"}</small>
                      </div>
                      <div className="hk-sig-line">İmza / Kaşe</div>
                    </div>
                  </section>
                </article>
              )}

              {!detail && selectedContract && !["boq", "terms"].includes(tab) && (
                <section className="hk-card hk-no-print">
                  <p className="hk-muted">Bu sözleşme için henüz hak ediş dönemi oluşturulmadı. Önce “Pozlar” bölümünden keşif pozlarını ekleyin, ardından “Yeni dönem” oluşturun.</p>
                </section>
              )}
            </main>
          </div>
        )}
        </div>
      </div>
    </CorporateShell>
  );
}
