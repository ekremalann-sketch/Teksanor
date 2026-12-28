"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ALLOWED_CURRENCIES, ALLOWED_TEVKIFAT_NUMS, ALLOWED_VAT_RATES, tevkifatLabel, type HakedisContract } from "@/lib/hakedis-calc";
import { CONTRACT_TYPES, TYPE_INFO, type ContractType } from "@/lib/hakedis-types";
import { signedMoneyToCents } from "@/lib/money-input";
import { ContractFields, contractFieldValues, MoneyInput } from "./HakedisTerms";
import { parseNumber } from "./shared";

/** Önce tür seçilir; alanlar, birimler, metraj sütunları ve belgeler türe göre gelir. */
export function ContractForm({ parents, companyName, busy, onCreate, onClose }: { parents: HakedisContract[]; companyName: string; busy: boolean; onCreate: (body: Record<string, unknown>) => void; onClose: () => void }) {
  const [type, setType] = useState<ContractType>("yapim_birim"), [error, setError] = useState(""), box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "start" }); box.current?.focus({ preventScroll: true }); }, []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget), terms = contractFieldValues(form), amount = signedMoneyToCents(String(form.get("contractAmount") ?? "")), retention = parseNumber(String(form.get("retention") ?? ""), "rate");
    if (!terms || amount === null || amount < 0 || retention === null || retention < 0 || retention > 100_000) { setError("Tutar ve oranları kontrol edin (ör. 1.500.000,50 ve 5)."); return; }
    if (form.get("partyRole") === "alacakli" && !String(form.get("employerName") ?? "").trim()) { setError("İşveren veya idarenin unvanını yazın."); return; }
    setError("");
    onCreate({ action: "create_contract", ...terms, contractorName: terms.contractorName || companyName, contractNo: form.get("contractNo"), title: form.get("title"), employerName: form.get("employerName") || companyName, employerTaxNo: form.get("employerTaxNo"), contractDate: form.get("contractDate"), contractAmountCents: amount, currency: form.get("currency"), defaultVatRate: Number(form.get("vat")), defaultTevkifatNum: Number(form.get("tevkifat")), defaultRetentionBps: Math.round(retention / 10) });
  }
  return <section className="hk-card hk-no-print hk-new" ref={box} tabIndex={-1} aria-label="Yeni sözleşme"><div className="hk-card-head"><h2>Yeni sözleşme</h2><button type="button" className="hk-btn" onClick={onClose}>Vazgeç</button></div>
    <h3>1. Sözleşme türünü seçin</h3>
    <div className="hk-types" role="group" aria-label="Sözleşme türü">{CONTRACT_TYPES.map((key) => <button type="button" key={key} aria-pressed={type === key} onClick={() => setType(key)}><b>{TYPE_INFO[key].label}</b><span>{TYPE_INFO[key].summary}</span></button>)}</div>
    <h3>2. Sözleşme bilgilerini girin — {TYPE_INFO[type].label}</h3>
    <form className="hk-form-grid" onSubmit={submit}>
      <label className="hk-field"><span>Sözleşme no</span><input name="contractNo" required maxLength={80} /></label><label className="hk-field"><span>İşin adı</span><input name="title" required maxLength={200} /></label>
      <label className="hk-field"><span>İşveren / idare (ödeyen sizseniz boş bırakın)</span><input name="employerName" maxLength={180} /></label><label className="hk-field"><span>İşveren VKN</span><input name="employerTaxNo" /></label>
      <ContractFields parents={parents} type={type} />
      <label className="hk-field"><span>Sözleşme tarihi</span><input name="contractDate" type="date" /></label><MoneyInput name="contractAmount" label="Sözleşme bedeli (KDV hariç)" required placeholder="1.500.000,00" />
      <label className="hk-field"><span>Para birimi</span><select name="currency">{ALLOWED_CURRENCIES.map((code) => <option key={code}>{code}</option>)}</select></label>
      <label className="hk-field"><span>KDV oranı</span><select name="vat" defaultValue="20">{ALLOWED_VAT_RATES.map((rate) => <option key={rate} value={rate}>%{rate}</option>)}</select></label>
      <label className="hk-field"><span>KDV tevkifatı</span><select name="tevkifat" defaultValue="0">{ALLOWED_TEVKIFAT_NUMS.map((num) => <option key={num} value={num}>{tevkifatLabel(num)}</option>)}</select></label>
      <label className="hk-field"><span>Teminat kesintisi (%)</span><input name="retention" inputMode="decimal" defaultValue="0" /></label>
      {error && <p className="hk-hint uyari full" role="alert">{error}</p>}
      <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>{busy ? "Kaydediliyor…" : "Sözleşmeyi aç"}</button></div>
    </form></section>;
}
