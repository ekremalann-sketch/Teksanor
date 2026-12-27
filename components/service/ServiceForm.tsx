"use client";
import {useEffect,useState} from "react";
import {createPortal} from "react-dom";
import {organizationFetch} from "@/lib/org-client";
import {formatDateTimeTr,formatDateTr} from "@/lib/format-tr";
import {SignatureView} from "@/components/SignaturePad";
import type {ServiceJob} from "@/app/servis/page";

type Company={name:string;logo:string|null;address:string|null;phone:string|null;email:string|null;taxOffice:string|null;taxNumber:string|null};
type Item={id:string;label:string;type:string;unit?:string};
type Extra={company:Company|null;parts:{code:string;name:string;unit:string;used:number}[];lists:{id:string;name:string;items:Item[];answers:Record<string,unknown>}[];photos:number;lines:{label:string;quantity:number;unitCents:number}[];vatMode:string|null};
const money=(c=0)=>(c/100).toLocaleString("tr-TR",{style:"currency",currency:"TRY"});
const answer=(item:Item,value:unknown)=>item.type==="check"?(value===true?"Uygun":"İşaretlenmedi"):value===undefined||value===null||value===""?"Boş":`${String(value)}${item.unit?` ${item.unit}`:""}`;

/** Müşteriye verilen servis formu: tek A4. İş ekranından bağımsız çizilir, yazdırmada yalnız bu belge çıkar. */
export function ServiceForm({job,company,organizationId,stageLabel,responsible}:{job:ServiceJob;company:string;organizationId:string;stageLabel:string;responsible:string}){
 const [extra,setExtra]=useState<Extra|null>(null),[busy,setBusy]=useState(false),[wanted,setWanted]=useState(false);
 useEffect(()=>{setExtra(null);setWanted(false);},[job.id,job.version]);
 // Yazdırma, belge ekrana tam çizildikten (logo dahil) sonra başlar.
 useEffect(()=>{if(!wanted||!extra)return;setWanted(false);const images=Array.from(document.querySelectorAll<HTMLImageElement>(".service-print img"));void Promise.all(images.map(i=>i.complete?null:i.decode().catch(()=>null))).then(()=>window.print());},[wanted,extra]);
 async function open(){
  setBusy(true);
  const read=async(path:string)=>{try{const r=await organizationFetch(path,{},organizationId);return r.ok?await r.json():null;}catch{return null;}};
  const id=encodeURIComponent(job.id);
  const [info,parts,lists,files]=await Promise.all([read(`/api/service/form?id=${id}`),read(`/api/service/parts?jobId=${id}`),read(`/api/service/checklists?jobId=${id}`),read(`/api/uploads?recordType=work_order&recordId=${id}`)]);
  setExtra({company:info?.company??null,lines:info?.lines??[],vatMode:info?.vatMode??null,parts:(parts?.lines??[]).filter((p:{used:number})=>p.used>0),lists:lists?.checklists??[],photos:((files?.files??[]) as {content_type:string}[]).filter(f=>f.content_type.startsWith("image/")).length});
  setBusy(false);setWanted(true);
 }
 const c=extra?.company;const rows:[string,string][]=[["İş no",job.order_number],["Müşteri",job.customer_name||"Belirtilmedi"],["Tarih",job.scheduled_date?formatDateTr(job.scheduled_date):"Belirtilmedi"],["Telefon",job.customer_phone||"Belirtilmedi"],["Teknisyen",responsible],["Adres",job.location||"Belirtilmedi"],["Durum",stageLabel],["Ekipman",job.asset_code?`${job.asset_code} · ${job.asset_name??""}`:"Ekipmansız iş"]];
 return <><button type="button" disabled={busy} onClick={()=>void open()}>{busy?"Hazırlanıyor…":"Servis formu / PDF"}</button>
 {typeof document!=="undefined"&&createPortal(<article className="service-print" aria-hidden="true">
  <header><div>{c?.logo&&<img src={c.logo} alt=""/>}<div><b>{c?.name||company}</b><span>{[c?.address,c?.phone,c?.email].filter(Boolean).join(" · ")}</span>{c?.taxNumber&&<span>{[c.taxOffice&&`${c.taxOffice} V.D.`,c.taxNumber].filter(Boolean).join(" ")}</span>}</div></div><h1>Servis Formu</h1></header>
  <h2>{job.title}</h2>
  <dl>{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  {job.description&&<section><h3>Talep</h3><p>{job.description}</p></section>}
  <section className="grow"><h3>Yapılan işlem</h3><p>{job.outcome||"Henüz kaydedilmedi."}</p></section>
  <div className="columns">
   <section><h3>Kullanılan parçalar</h3>{extra?.parts.length?<table><thead><tr><th>Kod</th><th>Parça</th><th>Miktar</th></tr></thead><tbody>{extra.parts.map(p=><tr key={p.code}><td>{p.code}</td><td>{p.name}</td><td>{p.used.toLocaleString("tr-TR")} {p.unit}</td></tr>)}</tbody></table>:<p>Stoktan parça kullanılmadı.</p>}</section>
   <section><h3>Tutar</h3>{job.quote_cents>0?<><table><tbody>{extra?.lines.slice(0,8).map((l,i)=><tr key={i}><td>{l.label}</td><td>{l.quantity} × {money(l.unitCents)}</td></tr>)}<tr><th>Toplam{job.vat_mode?" (KDV dahil)":""}</th><th>{money(job.quote_cents)}</th></tr></tbody></table>{extra?.vatMode&&<p>Kalem fiyatları KDV {extra.vatMode==="exclusive"?"hariçtir":"dahildir"} (%{job.vat_rate}).</p>}</>:<p>Teklif girilmedi.</p>}</section>
  </div>
  {!!extra?.lists.length&&<section><h3>Kontrol listesi</h3>{extra.lists.map(l=><div key={l.id}><b>{l.name}</b><ul>{l.items.map(i=><li key={i.id}><span>{i.label}</span><b>{answer(i,l.answers[i.id])}</b></li>)}</ul></div>)}</section>}
  <p>Sahada çekilen fotoğraf: {extra?.photos??0}</p>
  <footer><div><span>Teknisyen</span><b>{responsible}</b></div><div><span>Müşteri</span>{job.signature_path&&<SignatureView path={job.signature_path} label="Müşteri imzası"/>}<b>{job.approved_by||job.customer_name}</b>{job.approved_at&&<small>{job.approval_purpose==="quote"?"Teklif onayı":"İş onayı"}: {formatDateTimeTr(job.approved_at)}</small>}</div></footer>
  <small>Servis kaydıdır; mali fatura veya nitelikli elektronik imza değildir. Düzenleme: {formatDateTimeTr(new Date().toISOString())}</small>
 </article>,document.body)}</>;
}
