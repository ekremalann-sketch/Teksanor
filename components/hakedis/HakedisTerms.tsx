"use client";
import { useState, type FormEvent } from "react";
import { formatDateTr, todayTr } from "@/lib/format-tr";
import { CONTRACT_STATUS_LABELS } from "@/lib/hakedis-filter";
import { CONTRACT_TYPES, contractTypeOf, isPayer, TYPE_INFO, type ContractType } from "@/lib/hakedis-types";
import { formatCents, formatRateMpct, type HakedisContract, type HakedisDetailBundle, type PartyRole } from "@/lib/hakedis-calc";
import { centsToInput, moneyToCents, signedMoneyToCents } from "@/lib/money-input";
import { TAX_KINDS, TAX_LABELS, TAX_REFERENCES, type TaxKind, type TaxSetting } from "@/lib/tax-reference";

type Action = (body: Record<string, unknown>, done: string) => Promise<boolean>;
type Props = { contract: HakedisContract; balances: HakedisDetailBundle["balances"] | null; notice: HakedisDetailBundle["publicNotice"]; settings: TaxSetting[]; canEdit: boolean; busy: boolean; onAction: Action; parents: HakedisContract[]; show: "kosullar" | "vergi"; amountLocked?: boolean };

/** Yeni sözleşme formu ile koşul ekranının ortak alanları: tür, taraf, süre, avans, vade ve kesinti tercihleri. */
export function ContractFields({ value, parents, type, onType }: { value?: HakedisContract; parents: HakedisContract[]; type: ContractType; onType?: (type: ContractType) => void }) {
  const [role, setRole] = useState(value?.party_role ?? "alacakli"), info = TYPE_INFO[type], payer = role === "odeyen";
  return <>
    {onType && <label className="hk-field"><span>Sözleşme türü</span><select value={type} onChange={(event) => onType(event.target.value as ContractType)}>{CONTRACT_TYPES.map((key) => <option key={key} value={key}>{TYPE_INFO[key].label}</option>)}</select></label>}
    <input type="hidden" name="contractType" value={type} />
    <label className="hk-field"><span>Firmanızın yeri</span><select name="partyRole" value={role} onChange={(event) => setRole(event.target.value as PartyRole)}><option value="alacakli">Alacaklı: hak edişi biz düzenler, tahsil ederiz</option><option value="odeyen">Ödeyen: alt yükleniciye / tedarikçiye öderiz</option></select></label>
    {info.kind ? <input type="hidden" name="contractKind" value={info.kind} /> : <label className="hk-field"><span>Ödeme biçimi</span><select name="contractKind" defaultValue={value?.contract_kind ?? "birim_fiyat"}><option value="birim_fiyat">Birim fiyat</option><option value="goturu_bedel">Götürü bedel</option><option value="karma">Karma</option></select></label>}
    <label className="hk-field"><span>İşveren türü</span><select name="employerType" defaultValue={value?.employer_type ?? "ozel"}><option value="ozel">Özel sektör</option><option value="kamu">Kamu idaresi</option></select></label>
    <label className="hk-field"><span>{payer ? "Alt yüklenici / tedarikçi unvanı" : "Yüklenici unvanı"}</span><input name="contractorName" required={payer} defaultValue={value?.contractor_name ?? ""} /></label>
    <label className="hk-field"><span>{payer ? "Alt yüklenici VKN" : "Yüklenici VKN"}</span><input name="contractorTaxNo" defaultValue={value?.contractor_tax_no ?? ""} /></label>
    {payer && parents.length > 0 && <label className="hk-field"><span>Bağlı olduğu ana iş</span><select name="parentContractId" defaultValue={value?.parent_contract_id ?? ""}><option value="">Bağlı değil</option>{parents.filter((item) => item.id !== value?.id).map((item) => <option key={item.id} value={item.id}>{item.contract_no} · {item.title}</option>)}</select></label>}
    <label className="hk-field"><span>İşin bitiş tarihi</span><input name="endDate" type="date" defaultValue={value?.end_date ?? ""} /></label>
    <MoneyInput name="advanceTotal" label="Verilen avans" placeholder="Avans yoksa boş bırakın" initial={value?.advance_total_cents ? centsToInput(value.advance_total_cents) : ""} />
    <label className="hk-field"><span>Ödeme vadesi (onaydan sonra gün)</span><input name="paymentTermsDays" type="number" min="0" max="730" step="1" defaultValue={value?.payment_terms_days ?? ""} /></label>
    <label className="hk-field hk-check"><input name="applyStampTax" type="checkbox" defaultChecked={Boolean(value?.apply_stamp_tax)} /><span>Yeni dönemlerde damga vergisi kesilsin</span></label>
    <label className="hk-field hk-check"><input name="applyWithholding" type="checkbox" defaultChecked={Boolean(value?.apply_withholding)} /><span>Yeni dönemlerde stopaj kesilsin</span></label>
  </>;
}

/** Form içinde kullanılan tutar kutusu; anlaşılmayan yazımda uyarır ve formun gönderilmesini engeller. */
export function MoneyInput({ name, label, initial = "", placeholder, required, positive }: { name: string; label: string; initial?: string; placeholder?: string; required?: boolean; positive?: boolean }) {
  const [value, setValue] = useState(initial), cents = signedMoneyToCents(value), problem = cents === null ? "Anlaşılmadı. 10.000,50 biçiminde yazın." : cents < 0 ? "Eksi tutar yazılamaz." : positive && value.trim() && !cents ? "Sıfırdan büyük yazın." : "";
  return <label className="hk-field"><span>{label}</span><input name={name} inputMode="decimal" required={required} placeholder={placeholder} value={value} aria-invalid={problem ? true : undefined} ref={(node) => node?.setCustomValidity(problem)} onChange={(event) => setValue(event.target.value)} />{problem && <small className="hk-bad" role="alert">{problem}</small>}</label>;
}

/** Form alanlarını sunucu biçimine çevirir; avans okunamıyorsa null döner. */
export function contractFieldValues(form: FormData): Record<string, unknown> | null {
  const text = String(form.get("advanceTotal") ?? "").trim();
  const advance = text ? moneyToCents(text) : null;
  if (text && advance === null) return null;
  return {
    employerType: form.get("employerType"), contractKind: form.get("contractKind"), advanceTotalCents: advance,
    contractType: form.get("contractType"), partyRole: form.get("partyRole"), contractorName: form.get("contractorName") || undefined, contractorTaxNo: form.get("contractorTaxNo"), parentContractId: form.get("parentContractId") || null, endDate: form.get("endDate") || null,
    paymentTermsDays: form.get("paymentTermsDays") ? Number(form.get("paymentTermsDays")) : null,
    applyStampTax: form.get("applyStampTax") === "on", applyWithholding: form.get("applyWithholding") === "on",
  };
}

const settingValue = (kind: TaxKind, value: number) => (kind === "tevkifat_alt_sinir" ? formatCents(value) : formatRateMpct(value));

export function HakedisTerms({ contract, balances, notice, settings, canEdit, busy, onAction, parents, show, amountLocked }: Props) {
  const [kind, setKind] = useState<TaxKind>("damga"), [amount, setAmount] = useState(""), [from, setFrom] = useState(""), [source, setSource] = useState(""), [error, setError] = useState("");
  const [type, setType] = useState<ContractType>(contractTypeOf(contract)), payer = isPayer(contract);
  const held = balances ? balances.retentionHeldCents - balances.retentionReleasedCents : 0;
  const advanceLeft = balances?.advanceTotalCents == null ? null : Math.max(0, balances.advanceTotalCents - balances.advanceUsedCents);

  function saveTerms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget), values = contractFieldValues(form);
    if (!values) { setError("Avans tutarını 100.000 veya 100.000,50 biçiminde yazın."); return; }
    setError("");
    void onAction({ action: "update_contract", contractId: contract.id, ...values, status: form.get("status"), ...(amountLocked ? {} : { contractAmountCents: signedMoneyToCents(String(form.get("contractAmount") ?? "")) }) }, "Sözleşme koşulları kaydedildi. Açılmış dönemlerin oranları değişmez.");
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
    if (await onAction({ action: "release_retention", contractId: contract.id, amountCents: cents, dueDate: form.get("dueDate") || null, note: form.get("note") }, payer ? "Teminat iadesi borç olarak kaydedildi. Ödemesi Hareketler bölümünden girilir." : "Teminat iadesi alacak olarak kaydedildi. Tahsilatı Muhasebe ekranından girilir.")) element.reset();
  }

  return <div className="hk-terms">
    {error && <p role="alert" className="hk-hint uyari">{error}</p>}
    {notice && <p className={`hk-hint ${notice.level}`}>{notice.text}</p>}
    {show === "kosullar" && <>
    <section className="hk-card">
      <div className="hk-card-head"><h2>Sözleşme koşulları</h2></div>
      <form className="hk-form-grid" onSubmit={saveTerms}>
        <fieldset disabled={!canEdit || busy}><ContractFields key={contract.updated_at} value={contract} parents={parents} type={type} onType={setType} />{amountLocked ? <p className="hk-field"><span>Sözleşme bedeli</span>Onaydaki veya onaylı dönem olduğu için kilitli. Değişikliği “Hareketler” bölümünde iş artışı veya eksilişi olarak girin.</p> : <MoneyInput name="contractAmount" label="Sözleşme bedeli (KDV hariç)" required initial={centsToInput(contract.base_amount_cents ?? contract.contract_amount_cents)} />}<label className="hk-field"><span>Sözleşme durumu</span><select name="status" defaultValue={contract.status}>{Object.entries(CONTRACT_STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></fieldset>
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
          <div className="hk-kpi"><span>{payer ? "Elimizdeki teminat" : "İşverendeki teminat"}</span><strong>{formatCents(held, contract.currency)}</strong></div>
        </div>
        {canEdit && held > 0 && <details className="hk-details"><summary>{payer ? "Teminat iadesini borca yaz" : "Teminat iadesini alacağa yaz"}</summary><form className="hk-form-grid" onSubmit={(event) => void release(event)}>
          <MoneyInput name="amount" label={`İade tutarı (${contract.currency})`} required positive initial={centsToInput(held)} />
          <label className="hk-field"><span>Vade</span><input name="dueDate" type="date" /></label>
          <label className="hk-field"><span>Dayanak</span><input name="note" required minLength={10} maxLength={200} placeholder="Örn. 12.03.2027 tarihli geçici kabul tutanağı" /></label>
          <div className="hk-field full"><button className="hk-btn hk-btn-primary" disabled={busy}>{payer ? "Borç kaydı oluştur" : "Alacak kaydı oluştur"}</button></div>
        </form></details>}
      </>}
    </section>
    </>}

    {show === "vergi" && <section className="hk-card">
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
    </section>}
  </div>;
}
