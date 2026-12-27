"use client";
import {useEffect,useState,type FormEvent} from "react";
import "../service.css";
import {SignaturePad,type Strokes} from "@/components/SignaturePad";
import {errorText,formatDateTimeTr,formatDateTr} from "@/lib/format-tr";
import {internationalPhone} from "@/lib/phone";
import {QuoteLines} from "../quote-panel";
import type {QuoteLine} from "@/lib/service-quotes";

type Approval={title:string;number:string;company:string;customer:string;quote:number;quoteRevision?:number;quoteLines?:QuoteLine[];outcome:string;purpose:"quote"|"completion";approvedAt:string|null;
 vatMode:"inclusive"|"exclusive"|null;vatRate?:number;net?:number;vat?:number;validUntil:string|null;expired:boolean;phone:string|null;email:string|null;logo:string|null};
const money=(value:number)=>value.toLocaleString("tr-TR",{style:"currency",currency:"TRY"});

/** Müşterinin üyeliksiz onay sayfası. Kod adresin # kısmında gelir ve hemen adres çubuğundan silinir. */
export default function ApprovalPage(){
 const [token,setToken]=useState(""),[data,setData]=useState<Approval|null>(null),[name,setName]=useState(""),[consent,setConsent]=useState(false),[signature,setSignature]=useState<Strokes>([]);
 const [reason,setReason]=useState(""),[rejecting,setRejecting]=useState(false),[result,setResult]=useState<"approved"|"rejected"|null>(null),[tracking,setTracking]=useState("");
 const [message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{
  const code=new URLSearchParams(location.hash.slice(1)).get("token")||"";setToken(code);history.replaceState(null,"",location.pathname);
  fetch("/api/service/approval",{headers:{Authorization:`Bearer ${code}`},cache:"no-store"}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error);setData(d);})
   .catch(e=>setMessage(errorText(e,"Bu onay bağlantısı geçersiz veya süresi dolmuş. Yeni bağlantı için servis firmanızla görüşün.")));
 },[]);
 async function send(body:Record<string,unknown>,done:"approved"|"rejected"){
  setBusy(true);setMessage("");
  try{
   const r=await fetch("/api/service/approval",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify(body)});
   const d=await r.json();if(!r.ok)throw new Error(d.error);
   if(d.trackingPath)setTracking(new URL(d.trackingPath,location.origin).href);
   setResult(done);window.scrollTo({top:0});
  }catch(e){setMessage(errorText(e,"Yanıtınız kaydedilemedi. Lütfen yeniden deneyin."));}finally{setBusy(false);}
 }
 const approve=(e:FormEvent)=>{e.preventDefault();void send({name,consent,signature},"approved");};
 const reject=(e:FormEvent)=>{e.preventDefault();void send({action:"reject",name,reason},"rejected");};
 const isQuote=data?.purpose==="quote";const phone=internationalPhone(data?.phone);
 return <main id="main-content" className="service-shell service-customer"><section className="service-card">
  <header className="service-customer-head">{data?.logo&&<img src={data.logo} alt={`${data.company} logosu`}/>}<div><h1>{data?.company||"Servis onayı"}</h1>{data&&<p>{isQuote?"Fiyat teklifi":"Servis raporu"} · {data.number}</p>}</div></header>
  {message&&<p role="alert" className="service-reject">{message}</p>}
  {!data&&!message&&<p role="status">Yükleniyor…</p>}
  {data&&<>
   {result==="approved"&&<div className="service-approval-note" role="status"><p>{isQuote?"Teklifi onayladınız.":"Servis raporunu onayladınız."} {data.company} bilgilendirildi.</p>{tracking&&<p><a className="service-open-link" href={tracking}>İşinizi buradan takip edin</a></p>}{tracking&&<p>Bu bağlantıyı kaydedin; teknisyenin yola çıktığını ve işin durumunu buradan görürsünüz.</p>}</div>}
   {result==="rejected"&&<p className="service-reject" role="status">Teklifi reddettiniz. Gerekçeniz {data.company} firmasına iletildi.</p>}
   {!result&&data.approvedAt&&<p className="service-approval-note">Bu {isQuote?"teklif":"rapor"} {formatDateTimeTr(data.approvedAt)} tarihinde onaylandı.</p>}
   <h2>{data.title}</h2>{data.customer&&<p>Sayın {data.customer}</p>}
   {data.quoteLines&&<QuoteLines lines={data.quoteLines}/>}
   {(isQuote||data.quote>0)&&<dl className="service-quote-totals">
    {data.vatMode&&<><div><dt>Ara toplam (KDV hariç)</dt><dd>{money(data.net??0)}</dd></div><div><dt>KDV (%{data.vatRate})</dt><dd>{money(data.vat??0)}</dd></div></>}
    <div><dt>{data.vatMode?"Ödenecek toplam (KDV dahil)":"Toplam"}</dt><dd>{money(data.quote)}</dd></div>
   </dl>}
   {isQuote&&data.vatMode&&data.quoteLines&&<p className="service-muted">Kalem fiyatları KDV {data.vatMode==="exclusive"?"hariçtir":"dahildir"}.</p>}
   {!data.vatMode&&data.quote>0&&<p className="service-muted">Bu kayıtta KDV bilgisi yok; firmanıza sorun.</p>}
   {isQuote&&data.validUntil&&<p>Teklif <b>{formatDateTr(data.validUntil)}</b> tarihine kadar geçerlidir.</p>}
   {data.outcome&&<><h3>Yapılan işlem</h3><p className="service-outcome">{data.outcome}</p></>}
   {data.expired&&!result&&<p className="service-reject">Teklifin geçerlilik süresi doldu. Firmanızdan güncel teklif isteyin.</p>}
   {!result&&!data.approvedAt&&!data.expired&&!rejecting&&<form onSubmit={approve} className="service-grid">
    <label className="service-wide">Adınız soyadınız<input required maxLength={160} autoComplete="name" value={name} onChange={e=>setName(e.target.value)}/></label>
    <label className="service-wide checklist-check"><input type="checkbox" required checked={consent} onChange={e=>setConsent(e.target.checked)}/>{isQuote?"Yukarıdaki teklifi ve tutarı kabul ediyorum.":"Yukarıdaki servis raporunu okudum ve yapılan işi onaylıyorum."}</label>
    <div className="service-wide"><SignaturePad onChange={setSignature} disabled={busy}/></div>
    <button className="service-wide service-primary" disabled={busy||!consent}>{busy?"Kaydediliyor…":isQuote?"Teklifi onayla":"İşi onayla"}</button>
    {isQuote&&<button type="button" className="service-wide service-secondary" disabled={busy} onClick={()=>setRejecting(true)}>Teklifi reddet</button>}
   </form>}
   {rejecting&&!result&&<form onSubmit={reject} className="service-grid"><h3 className="service-wide">Teklifi neden reddediyorsunuz?</h3>
    <label className="service-wide">Adınız soyadınız<input required maxLength={160} autoComplete="name" value={name} onChange={e=>setName(e.target.value)}/></label>
    <label className="service-wide">Gerekçe<textarea required maxLength={1000} rows={3} value={reason} onChange={e=>setReason(e.target.value)}/></label>
    <button className="service-danger-fill" disabled={busy}>{busy?"Gönderiliyor…":"Reddi gönder"}</button><button type="button" className="service-secondary" disabled={busy} onClick={()=>setRejecting(false)}>Vazgeç</button></form>}
   {(phone||data.email)&&<p className="service-contact">Sorularınız için: {phone&&<a href={`tel:+${phone}`}>{data.phone}</a>}{data.email&&<a href={`mailto:${data.email}`}>{data.email}</a>}</p>}
   <small>Bu işlem müşteri onay kaydı oluşturur; nitelikli elektronik imza değildir.</small>
  </>}
 </section><p className="service-muted">Onay, ad ve imza bilgileriniz bu işin kaydı için servis firmanız adına işlenir. Ayrıntı: <a href="/gizlilik" target="_blank" rel="noopener">Kişisel verilerin işlenmesi hakkında aydınlatma metni</a>.</p></main>;
}
