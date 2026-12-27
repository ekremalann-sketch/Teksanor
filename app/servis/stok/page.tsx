"use client";
import {useCallback,useEffect,useMemo,useState,type FormEvent} from "react";
import CorporateShell, {SERVIS_SUB_TABS} from "@/components/CorporateShell";
import "../service.css";
import {storedOrganization} from "@/lib/org-client";
import {errorText} from "@/lib/format-tr";
import {centsToInput,moneyToCents} from "@/lib/money-input";
import {isWholeUnit,PART_UNITS} from "@/lib/service-parts";

type Part={unit:string;id:string;code:string;name:string;barcode:string|null;unit_cost_cents:number;sale_price_cents:number;on_hand:number;critical_level:number;reserved:number};
const money=(c:number)=>(c/100).toLocaleString("tr-TR",{style:"currency",currency:"TRY"});
const qty=(n:number,unit:string)=>`${n.toLocaleString("tr-TR",{maximumFractionDigits:3})} ${unit}`;
const headers=()=>({"Content-Type":"application/json","X-Organization-Id":storedOrganization()||""});

// Stok: parça listesi, kritik seviye uyarısı, depo girişi, düzenleme ve CSV. Yönetici ile satın alma/depo birimi kullanır.
export default function StockPage(){
 const [parts,setParts]=useState<Part[]|null>(null),[critical,setCritical]=useState(0),[q,setQ]=useState(""),[onlyCritical,setOnlyCritical]=useState(false);
 const [added,setAdded]=useState(0);
 const [edit,setEdit]=useState<Part|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
 const load=useCallback(async()=>{try{const r=await fetch("/api/service/parts",{cache:"no-store",headers:headers()});const d=await r.json();if(!r.ok)throw new Error(d.error);setParts(d.parts);setCritical(d.critical);}catch(e){setError(errorText(e,"Stok alınamadı."));}},[]);
 useEffect(()=>{void load();},[load]);
 const shown=useMemo(()=>(parts??[]).filter(p=>(!onlyCritical||(p.critical_level>0&&p.on_hand<=p.critical_level))&&(`${p.code} ${p.name} ${p.barcode??""}`.toLocaleLowerCase("tr").includes(q.toLocaleLowerCase("tr")))),[parts,q,onlyCritical]);
 async function send(body:Record<string,unknown>,ok:string){
  if(busy)return;setBusy(true);setMessage("");
  try{const r=await fetch("/api/service/parts",{method:"POST",headers:headers(),body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(d.error);setMessage(ok);setEdit(null);setAdded(n=>n+1);await load();}
  catch(e){setMessage(errorText(e,"İşlem yapılamadı."));}finally{setBusy(false);}
 }
 const form=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();return Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>;};
 // Tutarlar Türkçe yazılır (1.250,50); çevrilemeyen değer sunucuda reddedilir.
 const cents=(v:string)=>moneyToCents(v)??-1;
 async function download(){const r=await fetch("/api/service/parts?format=csv",{headers:headers()});if(!r.ok){setMessage("CSV indirilemedi.");return;}const u=URL.createObjectURL(await r.blob());const a=document.createElement("a");a.href=u;a.download="stok.csv";a.click();URL.revokeObjectURL(u);}
 return <CorporateShell activeHref="/servis/stok" title="Stok ve parça" subTabs={SERVIS_SUB_TABS}><main className="service-shell service-cash">
  <h1>Stok {critical>0&&<span className="service-stock-badge">{critical} parça kritik seviyede</span>}</h1>
  <p role="status" className="service-message">{message||(!parts&&!error?"Yükleniyor…":"")}</p>
  {error?<p role="alert">{error}</p>:<>
  <div className="service-grid"><label>Ara<input value={q} onChange={e=>setQ(e.target.value)} placeholder="Kod, ad veya barkod"/></label>
   <label className="service-check"><input type="checkbox" checked={onlyCritical} onChange={e=>setOnlyCritical(e.target.checked)}/> Yalnız kritik olanlar</label></div>
  {parts&&(shown.length?<div className="service-table-wrap" role="region" aria-label="Tablo" tabIndex={0}><table className="service-cash-table service-stock-table" style={{minWidth:0}}><thead><tr><th>Parça</th><th>Depoda</th><th>İşlerde</th><th>Alış / Satış</th><th><span className="sr-only">İşlem</span></th></tr></thead><tbody>
   {shown.map(p=>{const low=p.critical_level>0&&p.on_hand<=p.critical_level;return <tr key={p.id} className={low?"service-stock-low":""}>
    <td><b>{p.code}</b> · {p.name}{p.barcode&&<small> · {p.barcode}</small>}</td>
    <td>{qty(p.on_hand,p.unit)}{low&&<small> (kritik: {qty(p.critical_level,p.unit)})</small>}</td><td>{p.reserved?qty(p.reserved,p.unit):"Yok"}</td>
    <td>{money(p.unit_cost_cents)} / {money(p.sale_price_cents)}</td>
    <td><button type="button" onClick={()=>setEdit(p)}>Düzenle</button></td></tr>;})}
  </tbody></table></div>:<p>{parts.length?"Aramaya uyan parça yok.":"Henüz parça yok. Aşağıdan ilk parçanızı tanımlayın."}</p>)}
  {edit&&<section className="service-card"><h2>{edit.code} · {edit.name}</h2>
   <form className="service-grid" onSubmit={e=>{const f=form(e);void send({action:"part-update",partId:edit.id,name:f.name,barcode:f.barcode,unitCostCents:cents(f.cost),salePriceCents:cents(f.sale),criticalLevel:Number(f.critical)},"Parça güncellendi.");}}>
    <label>Ad<input name="name" required maxLength={160} defaultValue={edit.name}/></label>
    <label>Barkod<input name="barcode" maxLength={64} defaultValue={edit.barcode??""}/></label>
    <label>Alış (TL)<input name="cost" inputMode="decimal" required defaultValue={centsToInput(edit.unit_cost_cents)}/></label>
    <label>Satış (TL)<input name="sale" inputMode="decimal" required defaultValue={centsToInput(edit.sale_price_cents)}/></label>
    <label>Kritik seviye<input name="critical" type="number" min="0" step={isWholeUnit(edit.unit)?"1":"0.001"} required defaultValue={edit.critical_level}/></label>
    <button disabled={busy}>Kaydet</button>
   </form>
   <form className="service-grid" onSubmit={e=>{const f=form(e);void send({action:"part-receive",partId:edit.id,quantity:Number(f.qty),requestId:crypto.randomUUID()},"Depo girişi yapıldı.");}}>
    <label>Gelen miktar ({edit.unit})<input name="qty" type="number" min={isWholeUnit(edit.unit)?"1":"0.001"} step={isWholeUnit(edit.unit)?"1":"0.001"} required/></label><button disabled={busy}>Depo girişi yap</button>
   </form>
   <button type="button" onClick={()=>setEdit(null)}>Kapat</button>
  </section>}
  <details key={added} className="service-card"><summary>Yeni parça tanımla</summary>
   <form className="service-grid" onSubmit={e=>{const f=form(e);void send({action:"part-create",code:f.code,name:f.name,unitCostCents:cents(f.cost),unit:f.unit},"Parça tanımlandı. Depo girişi için listeden Düzenle’yi açın.");}}>
    <label>Kod<input name="code" required maxLength={40}/></label><label>Ad<input name="name" required maxLength={160}/></label>
    <label>Birim<select name="unit" defaultValue="adet">{PART_UNITS.map(u=><option key={u} value={u}>{u}</option>)}</select></label><label>Alış (TL)<input name="cost" inputMode="decimal" required placeholder="1.250,50"/></label><button disabled={busy}>Tanımla</button>
   </form>
  </details>
  <button type="button" onClick={()=>void download()}>CSV indir (Excel)</button>
  </>}
 </main></CorporateShell>;
}
