"use client";
import { useState, type FormEvent } from "react";
import { formatDateTr, todayTr } from "@/lib/format-tr";
import { formatCents, formatRateMpct, type HakedisContract, type HakedisDetailBundle } from "@/lib/hakedis-calc";
import { centsToInput, moneyToCents } from "@/lib/money-input";
import { TAX_KINDS, TAX_LABELS, TAX_REFERENCES, type TaxKind, type TaxSetting } from "@/lib/tax-reference";

type Action = (body: Record<string, unknown>, done: string) => Promise<boolean>;
type Props = { contract: HakedisContract; balances: HakedisDetailBundle["balances"] | null; notice: HakedisDetailBundle["publicNotice"]; settings: TaxSetting[]; canEdit: boolean; busy: boolean; onAction: Action };

/** Sözleşmenin işveren, avans, vade ve kesinti koşulları. Yeni sözleşme formu ile koşul ekranı aynı alanları kullanır. */
export function ContractFields({ value }: { value?: HakedisContract }) {
  return <>
    <label className="hk-field"><span>İşveren türü</span><select name="employerType" defaultValue={value?.employer_type ?? "ozel"}><option value="ozel">Özel sektör</option><option value="kamu">Kamu idaresi</option></select></label>
    <label className="hk-field"><span>Sözleşme türü</span><select name="contractKind" defaultValue={value?.contract_kind ?? "birim_fiyat"}><option value="birim_fiyat">Birim fiyat</option><option value="goturu_bedel">Götürü bedel</option></select></label>
    <label className="hk-field"><span>Verilen avans</span><input name="advanceTotal" inputMode="decimal" placeholder="Avans yoksa boş bırakın" defaultValue={value?.advance_total_cents ? centsToInput(value.advance_total_cents) : ""} /></label>
    <label className="hk-field"><span>Ödeme vadesi (onaydan sonra gün)</span><input name="paymentTermsDays" type="number" min="0" max="730" step="1" defaultValue={value?.payment_terms_days ?? ""} /></label>
    <label className="hk-field hk-check"><input name="applyStampTax" type="checkbox" defaultChecked={Boolean(value?.apply_stamp_tax)} /><span>Yeni dönemlerde damga vergisi kesilsin</span></label>
    <label className="hk-field hk-check"><input name="applyWithholding" type="checkbox" defaultChecked={Boolean(value?.apply_withholding)} /><span>Yeni dönemlerde stopaj kesilsin</span></label>
  </>;
}

/** Form alanlarını sunucu biçimine çevirir; avans okunamıyorsa null döner. */
export function contractFieldValues(form: FormData): Record<string, unknown> | null {
  const text = String(form.get("advanceTotal") ?? "").trim();
  const advance = text ? moneyToCents(text) : null;
  if (text && advance === null) return null;
  return {
    employerType: form.get("employerType"), contractKind: form.get("contractKind"), advanceTotalCents: advance,
    paymentTermsDays: form.get("paymentTermsDays") ? Number(form.get("paymentTermsDays")) : null,
    applyStampTax: form.get("applyStampTax") === "on", applyWithholding: form.get("applyWithholding") === "on",
  };
}

const settingValue = (kind: TaxKind, value: number) => (kind === "tevkifat_alt_sinir" ? formatCents(value) : formatRateMpct(value));

export function HakedisTerms({ contract, balances, notice, settings, canEdit, busy, onAction }: Props) {
  const [kind, setKind] = useState<TaxKind>("damga"), [amount, setAmount] = useState(""), [from, setFrom] = useState(""), [source, setSource] = useState(""), [error, setError] = useState("");
  const held = balances ? balances.retentionHeldCents - balances.retentionReleasedCents : 0;
  const advanceLeft = balances?.advanceTotalCents == null ? null : Math.max(0, balances.advanceTotalCents - balances.advanceUsedCents);

  function saveTerms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = contractFieldValues(new FormData(event.currentTarget));
    if (!values) { setError("Avans tutarını 100.000 veya 100.000,50 biçiminde yazın."); return; }
    setError("");
    void onAction({ action: "update_contract", contractId: contract.id, ...values }, "Sözleşme koşulları kaydedildi. Açılmış dönemlerin oranları değişmez.");
  }
  async function saveSetting(event: FormEvent) {
    event.preventDefault();
    const value = kind === "tevkifat_alt_sinir" ? moneyToCents(amount) : /^\d+([.,]\d{1,3})?$/.test(amount.trim()) ? Math.round(Number(amount.trim().replace(",", ".")) * 1000) : null;
    if (value === null) { setError(kind === "tevkifat_alt_sinir" ? "Alt sınırı 12.000 biçiminde yazın." : "Oranı yüzde olarak, en çok üç ondalıkla yazın (ör. 0,948)."); return; }
    setError("");
    if (await onAction({ action: "save_tax_setting", kind, effectiveFrom: from, value, source }, "Vergi ayarı kaydedildi.")) { setAmount(""); setFrom(""); setSource(""); }
  }
  async function release(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget, form = new FormData(element), cents = moneyToCents(String(form.get("amount")));
    if (!cents) { setError("İade tutarını 10.000 veya 10.000,50 biçiminde yazın."); return; }
    setError("");
    if (await onAction({ action: "release_retention", contractId: contract.id, amountCents: cents, dueDate: form.get("dueDate") || null, note: form.get("note") }, "Teminat iadesi alacak olarak kaydedildi. Tahsilatı Muhasebe ekranından girilir.")) element.reset();
  }

  return <div className="hk-terms">
    {error && <p role="alert" className="hk-hint uyari">{error}</p>}
    {notice && <p className={`hk-hint ${notice.level}`}>{notice.text}</p>}
    <section className="hk-card">
      <div className="hk-card-head"><h2>Sözleşme koşulları</h2></div>
      <form className="hk-form-grid" onSubmit={saveTerms}>
        <fieldset disabled={!canEdit || busy}><ContractFields key={contract.updated_at} value={contract} /></fieldset>
        {canEdit && <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>Koşulları kaydet</button></div>}
      </form>
    </section>

    <section className="hk-card">
      <div className="hk-card-head"><h2>Avans ve teminat bakiyesi</h2><span className="hk-muted">Yalnız onaylı dönemler sayılır</span></div>
      {!balances ? <p className="hk-muted">Bakiye, ilk hak ediş dönemi açıldığında görünür.</p> : <>
        <div className="hk-kpi-grid">
          <div className="hk-kpi"><span>Verilen avans</span><strong>{balances.advanceTotalCents == null ? "Girilmedi" : formatCents(balances.advanceTotalCents, contract.currency)}</strong><small className="hk-muted">Düşülen: {formatCents(balances.advanceUsedCents, contract.currency)}</small></div>
          <div className="hk-kpi"><span>Kalan avans</span><strong>{advanceLeft === null ? "Hesaplanamaz" : formatCents(advanceLeft, contract.currency)}</strong><small className="hk-muted">Mahsup bu tutarı aşamaz</small></div>
          <div className="hk-kpi"><span>Kesilen teminat</span><strong>{formatCents(balances.retentionHeldCents, contract.currency)}</strong><small className="hk-muted">İadesi istenen: {formatCents(balances.retentionReleasedCents, contract.currency)}</small></div>
          <div className="hk-kpi"><span>İşverendeki teminat</span><strong>{formatCents(held, contract.currency)}</strong></div>
        </div>
        {canEdit && held > 0 && <details className="hk-details"><summary>Teminat iadesini alacağa yaz</summary><form className="hk-form-grid" onSubmit={(event) => void release(event)}>
          <label className="hk-field"><span>İade tutarı ({contract.currency})</span><input name="amount" inputMode="decimal" required defaultValue={centsToInput(held)} /></label>
          <label className="hk-field"><span>Vade</span><input name="dueDate" type="date" /></label>
          <label className="hk-field"><span>Dayanak</span><input name="note" required minLength={10} maxLength={200} placeholder="Örn. 12.03.2027 tarihli geçici kabul tutanağı" /></label>
          <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>Alacak kaydı oluştur</button></div>
        </form></details>}
      </>}
    </section>

    <section className="hk-card">
      <div className="hk-card-head"><h2>Vergi oranları ve sınırlar</h2><span className="hk-muted">Bütün sözleşmelerde geçerlidir</span></div>
      <p className="hk-muted">Oranı siz girersiniz; kaydedilmeyen oran hesaba katılmaz. Yeni dönem açılırken dönem sonu tarihinde geçerli oran alınır.</p>
      {settings.length > 0 && <div className="hk-table-wrap" role="region" aria-label="Tablo" tabIndex={0}><table className="hk-table"><thead><tr><th>Ayar</th><th className="num">Değer</th><th>Geçerlilik başlangıcı</th><th>Kaynak</th>{canEdit && <th><span className="sr-only">İşlem</span></th>}</tr></thead><tbody>
        {settings.map((row) => <tr key={`${row.kind}:${row.effective_from}`}><td>{TAX_LABELS[row.kind]}</td><td className="num"><strong>{settingValue(row.kind, row.value)}</strong></td><td>{formatDateTr(row.effective_from)}{row.effective_from > todayTr() ? " (henüz başlamadı)" : ""}</td><td>{row.source}</td>
          {canEdit && <td><button type="button" className="hk-btn hk-btn-danger" disabled={busy} aria-label={`${TAX_LABELS[row.kind]} ${formatDateTr(row.effective_from)} ayarını sil`} onClick={() => { if (window.confirm("Bu vergi ayarı silinsin mi? Açılmış dönemler etkilenmez.")) void onAction({ action: "delete_tax_setting", kind: row.kind, effectiveFrom: row.effective_from }, "Vergi ayarı silindi."); }}>Sil</button></td>}</tr>)}
      </tbody></table></div>}
      {canEdit && <form className="hk-form-grid" onSubmit={(event) => void saveSetting(event)}>
        <label className="hk-field"><span>Ayar</span><select value={kind} onChange={(event) => { setKind(event.target.value as TaxKind); setAmount(""); }}>{TAX_KINDS.map((key) => <option key={key} value={key}>{TAX_LABELS[key]}</option>)}</select></label>
        <label className="hk-field"><span>{kind === "tevkifat_alt_sinir" ? "Tutar (TL)" : "Oran (%)"}</span><input value={amount} inputMode="decimal" required onChange={(event) => setAmount(event.target.value)} /></label>
        <label className="hk-field"><span>Geçerlilik başlangıcı</span><input type="date" required value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="hk-field full"><span>Kaynak</span><input required minLength={5} maxLength={300} value={source} onChange={(event) => setSource(event.target.value)} placeholder="Resmî Gazete tarihi ve sayısı veya mali müşavir görüşü" /></label>
        <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>Ayarı kaydet</button></div>
      </form>}
      <h3>Kaynaklarda geçen değerler</h3>
      <ul className="hk-references">{TAX_KINDS.flatMap((key) => TAX_REFERENCES[key].map((ref) => <li key={key + ref.effectiveFrom}><div><b>{TAX_LABELS[key]}</b><span>{ref.text}</span><small>{ref.source}</small></div>
        {canEdit && ref.value !== null && <button type="button" className="hk-btn" onClick={() => { setKind(key); setAmount(key === "tevkifat_alt_sinir" ? centsToInput(ref.value!) : String(ref.value! / 1000).replace(".", ",")); setFrom(ref.effectiveFrom); setSource(ref.source); }}>Forma aktar</button>}</li>))}</ul>
      <p className="hk-muted">Bu liste hatırlatmadır, vergi görüşü değildir. İşinize uygulanıp uygulanmadığını mali müşavirinizle kontrol edin.</p>
    </section>
  </div>;
}
