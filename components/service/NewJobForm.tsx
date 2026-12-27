"use client";
import {useState,type FormEvent} from "react";
import {CHANNELS,PRIORITIES} from "@/lib/service-intake";

export type CustomerOption={id:string;name:string;company_name?:string|null;phone?:string|null;address?:string|null};
type Asset={id:string;name:string;asset_code:string;customer_id?:string|null;customer_name?:string|null;location?:string|null};
type Prefill={id:string;title:string;description:string;customer_name:string;location:string;order_number:string;asset_id?:string}|null;
type Props={prefill:Prefill;assetId:string|null;customers:CustomerOption[];assets:Asset[];members:{id:string;full_name:string;field?:boolean}[];userId:string;disabled:boolean;onSubmit:(values:Record<string,unknown>)=>Promise<void>;onCancel:()=>void};

/** Yeni servis talebi. Yazılan ad kayıtlı müşteriyle eşleşirse iş o karta bağlanır; eşleşmezse yeni müşteri kartı açılır. */
export function NewJobForm({prefill,assetId,customers,assets,members,userId,disabled,onSubmit,onCancel}:Props){
 const first=assets.find(a=>a.id===(prefill?.asset_id||assetId));
 const [asset,setAsset]=useState(first?.id||""),[name,setName]=useState(prefill?.customer_name||first?.customer_name||""),[place,setPlace]=useState(prefill?.location||first?.location||"");
 const wanted=name.trim().toLocaleLowerCase("tr-TR");
 const match=customers.filter(c=>c.name.trim().toLocaleLowerCase("tr-TR")===wanted);
 const customer=match.length===1?match[0]:null;const owned=customer?assets.filter(a=>a.customer_id===customer.id):[];
 function chooseAsset(id:string){setAsset(id);const a=assets.find(x=>x.id===id);if(a?.customer_name)setName(a.customer_name);if(a?.location&&!place)setPlace(a.location);}
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>;
  void onSubmit({...f,customerId:customer?.id,customerName:customer?.name??name.trim(),location:place,assetId:asset,newCustomer:!customer&&f.newCustomer==="on"});
 }
 const field=members.filter(m=>m.field&&m.id!==userId),office=members.filter(m=>!m.field&&m.id!==userId);
 return <form className="service-card service-grid" onSubmit={submit}><h2>{prefill?"Bu işi tekrar aç":"Yeni servis talebi"}</h2>
  {prefill&&<p className="service-wide service-prefill-note">{prefill.order_number} kaydındaki bilgiler dolduruldu; tarihi seçip kaydedin.</p>}
  <label>İş başlığı<input name="title" required maxLength={240} defaultValue={prefill?.title||""}/></label>
  <label>Müşteri<input value={name} onChange={e=>setName(e.target.value)} maxLength={240} list="service-customers" autoComplete="off" required placeholder="Ad yazın veya listeden seçin"/>{customer&&<small className="checklist-muted">Kayıtlı müşteri{customer.phone?` · ${customer.phone}`:" · telefon girilmemiş"}</small>}{match.length>1&&<small className="checklist-muted">Bu adda {match.length} kayıt var; müşteri kartlarında adı ayırt edin.</small>}</label>
  <datalist id="service-customers">{customers.map(c=><option key={c.id} value={c.name}>{c.company_name||c.phone||""}</option>)}</datalist>
  {!customer&&wanted&&!match.length&&<fieldset className="service-wide service-newcustomer"><legend>Yeni müşteri</legend>
   <label className="checklist-check"><input type="checkbox" name="newCustomer" defaultChecked/>Müşteri kartı aç</label>
   <label>Telefon<input name="customerPhone" type="tel" maxLength={40} placeholder="05xx xxx xx xx"/></label><label>E-posta<input name="customerEmail" type="email" maxLength={200}/></label></fieldset>}
  <label>Ekipman<select value={asset} onChange={e=>chooseAsset(e.target.value)}><option value="">Ekipmansız kayıt</option>
   {owned.length>0&&<optgroup label="Bu müşterinin ekipmanları">{owned.map(a=><option key={a.id} value={a.id}>{a.asset_code} · {a.name}</option>)}</optgroup>}
   <optgroup label={owned.length?"Diğer ekipmanlar":"Ekipmanlar"}>{assets.filter(a=>!owned.includes(a)).map(a=><option key={a.id} value={a.id}>{a.asset_code} · {a.name}{a.customer_name?` (${a.customer_name})`:""}</option>)}</optgroup></select></label>
  <label>Adres / saha<input value={place} onChange={e=>setPlace(e.target.value)} maxLength={400} placeholder={customer?.address||""}/></label>
  <label>Tarih<input name="scheduledDate" type="date"/></label>
  <label>Sorumlu<select name="assignedUserId"><option value="">Ben</option>{field.length>0&&<optgroup label="Saha ekibi">{field.map(m=><option key={m.id} value={m.id}>{m.full_name}</option>)}</optgroup>}{office.length>0&&<optgroup label="Diğer çalışanlar">{office.map(m=><option key={m.id} value={m.id}>{m.full_name}</option>)}</optgroup>}</select></label>
  <label>Öncelik<select name="priority" defaultValue="normal">{Object.entries(PRIORITIES).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
  <label>Talep nereden geldi<select name="channel" defaultValue="telefon">{Object.entries(CHANNELS).filter(([k])=>k!=="bakim").map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
  <label className="service-wide">Talep açıklaması<textarea name="description" rows={3} maxLength={1000} defaultValue={prefill?.description||""}/></label>
  <div className="service-actions service-wide"><button disabled={disabled} className="service-primary" type="submit">Talebi aç</button><button type="button" onClick={onCancel}>Vazgeç</button></div>
 </form>;
}
