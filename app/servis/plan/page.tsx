"use client";
import {goToLogin,goToMfaSetup} from "@/lib/workspace-navigation";
import {organizationFetch,rememberOrganization,storedOrganization} from "@/lib/org-client";
import {useCallback,useEffect,useMemo,useState} from "react";
import {errorText} from "@/lib/format-tr";
import CorporateShell, {SERVIS_SUB_TABS} from "@/components/CorporateShell";
import "../service.css";

type Job={id:string;version:number;title:string;customer_name:string;order_number:string;scheduled_date:string|null;stage:string;assigned_user_id:string|null;time_window?:string|null};
type Data={jobs:Job[];members:{id:string;full_name:string;field?:boolean}[];manage:boolean;userId:string;organization:{id:string;name:string}};
const CLOSED=["accepted","collected","cancelled"];
const DAILY_LIMIT=3; // kişi başı günde 3'ten fazla iş aşırı yük sayılır
// Yerel takvim günü (Türkiye saatinde gece yarısından sonra UTC bir gün geride kalmasın).
const iso=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
function monday(d:Date){const x=new Date(d.getFullYear(),d.getMonth(),d.getDate(),12);x.setDate(x.getDate()-(x.getDay()+6)%7);return x;}
const addDays=(d:Date,n:number)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x;};
const dayName=(d:Date)=>d.toLocaleDateString("tr-TR",{weekday:"short",day:"numeric",month:"short"});

// Planlama panosu: teknisyen × gün. Yönetici bir işe tıklayıp tarih ve sorumlu atar.
// Çalışan yalnız kendi satırını görür (sunucu zaten yalnız ona atanan işleri döndürür).
export default function PlanBoard(){
 const [data,setData]=useState<Data|null>(null),[week,setWeek]=useState(()=>monday(new Date())),[edit,setEdit]=useState<Job|null>(null),[date,setDate]=useState(""),[who,setWho]=useState(""),[win,setWin]=useState(""),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false),[everyone,setEveryone]=useState(false);
 const org=()=>storedOrganization();
 const fetchJobs=useCallback(async()=>{const r=await organizationFetch("/api/service/jobs",{},org());if(r.status===401){goToLogin();throw new Error("Giriş gerekli.");}if(r.status===428){goToMfaSetup();throw new Error("İki aşamalı doğrulama kurulumu gerekli.");}const d=await r.json();if(!r.ok)throw new Error(d.error||"Plan alınamadı.");rememberOrganization((d as Data).organization?.id);return d as Data;},[]);
 useEffect(()=>{let alive=true;fetchJobs().then(d=>{if(alive)setData(d);}).catch(e=>{if(alive)setMsg(errorText(e,"Plan alınamadı."));});return()=>{alive=false;};},[fetchJobs]);
 const days=useMemo(()=>Array.from({length:7},(_,i)=>addDays(week,i)),[week]);
 const people=useMemo(()=>{if(!data)return [];// Satırlar saha ekibidir; ofis çalışanı yalnız üzerinde açık iş varsa veya "Bütün çalışanlar" seçilirse görünür.
const field=data.members.some(m=>m.field);const busyIds=new Set(data.jobs.filter(j=>!CLOSED.includes(j.stage)).map(j=>j.assigned_user_id));
const list=data.manage?data.members.filter(m=>everyone||!field||m.field||busyIds.has(m.id)).map(m=>({id:m.id,name:m.full_name})):[{id:data.userId,name:"Benim işlerim"}];if(!list.length)list.push({id:data.userId,name:"Ben"});// Tarihi olup sorumlusu olmayan (veya artık ekipte olmayan kişiye atanmış) işler kaybolmasın: ayrı satırda görünür.
if(data.manage&&data.jobs.some(j=>!CLOSED.includes(j.stage)&&j.scheduled_date&&!list.some(p=>p.id===j.assigned_user_id)))list.push({id:"__none",name:"Sorumlu atanmamış"});return list;},[data,everyone]);
 const open=(data?.jobs||[]).filter(j=>!CLOSED.includes(j.stage));
 const unscheduled=open.filter(j=>!j.scheduled_date);
 const today=iso(new Date());
 function choose(j:Job){if(!data?.manage)return;setEdit(j);setDate(j.scheduled_date||"");setWin(j.time_window||"");setWho(j.assigned_user_id&&people.some(p=>p.id===j.assigned_user_id)?j.assigned_user_id:people.find(p=>p.id!=="__none")?.id??data.userId);setMsg("");}
 async function save(){if(!edit||!data)return;setBusy(true);try{const r=await fetch("/api/service/jobs",{method:"POST",headers:{"Content-Type":"application/json","X-Organization-Id":data.organization.id},body:JSON.stringify({action:"schedule",id:edit.id,version:edit.version,scheduledDate:date||null,assignedUserId:who,timeWindow:win})});const d=await r.json();if(!r.ok)throw new Error(d.error);setEdit(null);setMsg("Plan kaydedildi.");setData(await fetchJobs());}catch(e){setMsg(errorText(e,"Plan kaydedilemedi."));}finally{setBusy(false);}}
 const card=(j:Job)=><button key={j.id} type="button" className="plan-card" onClick={()=>choose(j)} aria-label={`${j.title}, ${j.customer_name||"müşteri yok"}${data?.manage?", planı değiştir":""}`}><b>{j.title}</b><small>{j.order_number} · {j.customer_name||"Müşteri yok"}</small></button>;
 return <CorporateShell activeHref="/servis/plan" title="Planlama" organizationName={data?.organization.name} subTabs={SERVIS_SUB_TABS}><main className="service-shell">
  <header className="service-header"><div><h1>Planlama panosu</h1><p>{data?.organization.name||"Yükleniyor"} · kişi başı günde {DAILY_LIMIT}+ iş uyarı verir</p></div></header>
  <div className="plan-toolbar"><button type="button" onClick={()=>setWeek(addDays(week,-7))}>← Önceki hafta</button><strong>{dayName(days[0])} – {dayName(days[6])}</strong><button type="button" onClick={()=>setWeek(addDays(week,7))}>Sonraki hafta →</button><button type="button" onClick={()=>setWeek(monday(new Date()))}>Bu hafta</button>{data?.manage&&data.members.some(m=>m.field)&&<label className="checklist-check"><input type="checkbox" checked={everyone} onChange={e=>setEveryone(e.target.checked)}/>Bütün çalışanlar</label>}</div>
  <p className="service-message" role="status">{msg}</p>
  {edit&&<section className="plan-editor" aria-label="İşi planla"><div><b>{edit.title}</b><p className="checklist-muted">{edit.order_number}</p></div>
   <label>Tarih<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
   <label>Saat aralığı (müşteri görür)<input value={win} onChange={e=>setWin(e.target.value)} placeholder="09:00-12:00" maxLength={11} inputMode="numeric"/></label>
   {/* T8: öneri yalnız yardımcıdır; seçimi yönetici yapar. Ölçüt: o gün en az işi olan kişi. */}
   {date&&(()=>{const c=people.filter(p=>p.id!=="__none").map(p=>({p,n:open.filter(j=>j.scheduled_date===date&&j.assigned_user_id===p.id&&j.id!==edit.id).length})).sort((a,b)=>a.n-b.n)[0];return c?<p className="checklist-muted">Öneri: {c.p.name} — o gün {c.n} işi var (en az iş). {who!==c.p.id&&<button type="button" className="service-secondary" onClick={()=>setWho(c.p.id)}>Öneriyi seç</button>}</p>:null;})()}
   <label>Sorumlu<select value={who} onChange={e=>setWho(e.target.value)}>{(data?.members??[]).filter(m=>m.field).length>0?<><optgroup label="Saha ekibi">{data!.members.filter(m=>m.field).map(m=><option key={m.id} value={m.id}>{m.full_name}</option>)}</optgroup><optgroup label="Diğer çalışanlar">{data!.members.filter(m=>!m.field).map(m=><option key={m.id} value={m.id}>{m.full_name}</option>)}</optgroup></>:people.filter(p=>p.id!=="__none").map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <div className="service-actions"><button type="button" disabled={busy} onClick={()=>void save()}>Planı kaydet</button><button type="button" onClick={()=>{setDate("");}}>Tarihi kaldır</button><button type="button" onClick={()=>setEdit(null)}>Vazgeç</button></div></section>}
  <div className="plan-grid" role="region" aria-label="Haftalık iş planı: satırlar teknisyen, sütunlar gün" tabIndex={0}>
   <div className="plan-h">Sorumlu</div>
   {days.map(d=><div key={iso(d)} className={`plan-h ${iso(d)===today?"today":""}`}>{dayName(d)}</div>)}
   {people.map(p=><div key={p.id} style={{display:"contents"}}>
    <div className="plan-person">{p.name}</div>
    {days.map(d=>{const list=open.filter(j=>(p.id==="__none"?!people.some(x=>x.id===j.assigned_user_id):j.assigned_user_id===p.id)&&j.scheduled_date===iso(d));const over=list.length>DAILY_LIMIT;return <div key={iso(d)} className={`plan-cell ${over?"overload":""}`} role="group" aria-label={`${p.name}, ${dayName(d)}: ${list.length} iş`}>{over&&<span className="plan-warn">Aşırı yük: {list.length} iş</span>}{list.map(card)}</div>;})}
   </div>)}
  </div>
  <section className="plan-unscheduled"><h2>Tarihsiz işler ({unscheduled.length})</h2>{unscheduled.length?<ul>{unscheduled.map(j=><li key={j.id}>{card(j)}</li>)}</ul>:<p className="checklist-muted">Tüm açık işler planlandı.</p>}</section>
 </main></CorporateShell>;
}
