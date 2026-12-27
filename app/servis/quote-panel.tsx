"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import type {QuoteLine} from "@/lib/service-quotes";

import {invoiceTotals,VAT_RATES,type VatMode} from "@/lib/einvoice";
import {errorText,formatDateTr,todayTr} from "@/lib/format-tr";
import {centsToInput,moneyToCents} from "@/lib/money-input";

type Revision = {revision:number; lines:QuoteLine[]; reason:string; total_cents:number; vat_mode:VatMode|null; vat_rate:number|null; net_cents:number|null; vat_cents:number|null; valid_until:string|null};
export type QuoteVat={vatMode:VatMode;vatRate:number;validUntil:string|null};
const blank = {kind:"item" as const,label:"",quantity:1,unitCents:0};
const money = (cents:number) => (cents/100).toLocaleString("tr-TR",{style:"currency",currency:"TRY"});

export function QuoteLines({lines}:{lines:QuoteLine[]}){
 return <ul>{lines.map((line,i)=><li key={i}>{line.kind==="labor"?"İşçilik · ":""}{line.label} · {line.quantity} × {money(line.unitCents)}</li>)}</ul>;
}

export function QuotePanel({editable,busy,history,save,startOpen=false,rejected=false}:{
 editable:boolean;busy:boolean;startOpen?:boolean;rejected?:boolean;history:()=>Promise<{history:Revision[]}>;
 save:(lines:QuoteLine[],reason:string,vat:QuoteVat)=>Promise<unknown>;
}){
 const [lines,setLines]=useState<QuoteLine[]>([blank]);
 const [priceInputs,setPriceInputs]=useState<string[]>([""]);
 const [reason,setReason]=useState("");
 // KDV seçimi önceden işaretlenmez: teklif veren kişi bilerek seçer. Revizyonda önceki seçim gelir.
 const [mode,setMode]=useState<VatMode|"">(""),[rate,setRate]=useState(20),[validUntil,setValidUntil]=useState("");
 const [revisions,setRevisions]=useState<Revision[]|null>(null);
 const [error,setError]=useState("");
 const update=(index:number,patch:Partial<QuoteLine>)=>setLines(rows=>rows.map((row,i)=>i===index?{...row,...patch}:row));
 async function load(){
  try{setError("");const result=await history();setRevisions(result.history);const last=result.history[0];if(last){setLines(last.lines);setPriceInputs(last.lines.map(l=>centsToInput(l.unitCents)));if(last.vat_mode)setMode(last.vat_mode);if(last.vat_rate!==null)setRate(last.vat_rate);if(last.valid_until&&last.valid_until>=todayTr())setValidUntil(last.valid_until);}}
  catch(e){setError(errorText(e,"Teklifler yüklenemedi."));}
 }
 // Sıradaki adım "teklif kalemlerini girin" ise bölüm açık gelir; kullanıcı kapalı bölümü aramaz.
 const box=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{if(startOpen&&box.current&&!box.current.open)box.current.open=true;},[startOpen]);
 function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();if(priceInputs.some((raw,i)=>raw.trim()!==""&&moneyToCents(raw)===null&&lines[i])){setError("Birim fiyatı geçerli biçimde yazın (ör. 10.000 veya 10.000,50).");return;}if(mode)void save(lines,reason,{vatMode:mode,vatRate:rate,validUntil:validUntil||null});}
 const sum=lines.reduce((total,line)=>total+line.quantity*line.unitCents,0);
 const totals=mode&&Number.isSafeInteger(sum)&&sum>=0?invoiceTotals(sum,rate,0,mode):null;
 const needsReason=Boolean(revisions?.length);
 return <details ref={box} onToggle={e=>{if(e.currentTarget.open&&!revisions)void load();}}>
  <summary>Teklif kalemleri ve sürümleri</summary>
  {error&&<p role="alert">{error}</p>}
  {editable&&revisions&&<form onSubmit={submit} className="service-grid">
   {lines.map((line,i)=><fieldset key={i} className="service-wide" disabled={busy}>
    <legend>Kalem {i+1}</legend>
    <label>Tür<select value={line.kind} onChange={e=>update(i,{kind:e.target.value==="labor"?"labor":"item"})}><option value="item">Malzeme / hizmet</option><option value="labor">İşçilik</option></select></label>
    <label>Açıklama<input required maxLength={160} value={line.label} onChange={e=>update(i,{label:e.target.value})}/></label>
    <label>Miktar<input required type="number" min="1" value={line.quantity} onChange={e=>update(i,{quantity:e.target.valueAsNumber})}/></label>
    <label>Birim fiyat (TL)<input required type="text" inputMode="decimal" placeholder="Örn. 10.000 veya 10.000,50" value={priceInputs[i]??(Number.isFinite(line.unitCents)?centsToInput(line.unitCents):"")} onChange={e=>{const raw=e.target.value;setPriceInputs(prev=>{const next=[...prev];next[i]=raw;return next;});const parsed=moneyToCents(raw);update(i,{unitCents:parsed??0});}}/></label>
    <button type="button" disabled={lines.length===1} onClick={()=>{setLines(rows=>rows.filter((_,j)=>i!==j));setPriceInputs(rows=>rows.filter((_,j)=>i!==j));}}>Kalemi kaldır</button>
   </fieldset>)}
   <button type="button" disabled={busy||lines.length>=100} onClick={()=>{setLines(rows=>[...rows,blank]);setPriceInputs(rows=>[...rows,""]);}}>Kalem ekle</button>
   <fieldset className="service-wide service-vat" disabled={busy}><legend>Bu fiyatlara KDV dahil mi?</legend>
    <label className="checklist-check"><input type="radio" name="vatMode" required checked={mode==="exclusive"} onChange={()=>setMode("exclusive")}/>KDV hariç, ayrıca eklenir</label>
    <label className="checklist-check"><input type="radio" name="vatMode" required checked={mode==="inclusive"} onChange={()=>setMode("inclusive")}/>KDV dahil</label>
    <label>KDV oranı<select value={rate} onChange={e=>setRate(Number(e.target.value))}>{[...VAT_RATES].reverse().map(value=><option key={value} value={value}>%{value}</option>)}</select></label>
   </fieldset>
   <label>Teklif geçerlilik tarihi (isteğe bağlı)<input type="date" min={todayTr()} value={validUntil} onChange={e=>setValidUntil(e.target.value)}/></label>
   {totals?<dl className="service-quote-totals"><div><dt>Ara toplam (KDV hariç)</dt><dd>{money(totals.netCents)}</dd></div><div><dt>KDV (%{rate})</dt><dd>{money(totals.vatCents)}</dd></div><div><dt>Müşterinin ödeyeceği</dt><dd>{money(totals.grossCents)}</dd></div></dl>:<p className="service-muted">Toplamı görmek için KDV seçimini yapın.</p>}
   {needsReason&&<label className="service-wide">Revizyon gerekçesi<input required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} placeholder={rejected?"Müşterinin ret gerekçesine göre ne değişti?":""}/></label>}
   <button className="service-wide service-primary" disabled={busy||!mode}>{needsReason?"Yeni teklif sürümünü kaydet":"Teklifi kaydet"}</button>
  </form>}
  {revisions?.map(row=><section key={row.revision}><h3>Sürüm {row.revision} · {money(row.total_cents)}</h3><QuoteLines lines={row.lines}/><p className="service-muted">{row.vat_mode?`Kalemler KDV ${row.vat_mode==="exclusive"?"hariç":"dahil"} · KDV %${row.vat_rate}: ${money(row.vat_cents??0)} · Toplam KDV dahil`:"Bu sürümde KDV seçimi kayıtlı değil"}{row.valid_until?` · Geçerlilik: ${formatDateTr(row.valid_until)}`:""}</p>{row.reason&&<p>{row.reason}</p>}</section>)}
 </details>;
}
