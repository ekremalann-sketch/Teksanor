"use client";
// T9: telefondan saha fotoğrafı. Fotoğraf cihazda 1600 px'e küçültülür, konum ve cihaz bilgisi silinir, sonra yüklenir.
import {useCallback,useEffect,useRef,useState} from "react";
import {organizationFetch} from "@/lib/org-client";
import {preparePhoto} from "@/lib/prepare-photo";
import {errorText,formatDateTimeTr} from "@/lib/format-tr";

type File_={id:string;file_name:string;created_at:string;full_name:string;content_type:string};

export default function PhotoPanel({jobId,organizationId,canWrite}:{jobId:string;organizationId:string;canWrite:boolean}){
 const [files,setFiles]=useState<File_[]|null>(null),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false);const input=useRef<HTMLInputElement>(null);
 // Süzgeç dosyanın türüne bakar; tarama durumu etiketi değişse de yüklenen fotoğraf listede kalır.
 const load=useCallback(async()=>{try{const r=await organizationFetch(`/api/uploads?recordType=work_order&recordId=${encodeURIComponent(jobId)}`,{cache:"no-store"},organizationId);if(!r.ok)throw new Error("Fotoğraflar alınamadı.");setFiles(((await r.json()).files||[]).filter((f:File_)=>f.content_type.startsWith("image/")));}catch(e){setFiles(f=>f??[]);setMsg(errorText(e,"Fotoğraflar alınamadı."));}},[jobId,organizationId]);
 useEffect(()=>{void load();},[load]);
 async function upload(list:FileList|null){if(!list?.length)return;setBusy(true);setMsg("");
  try{for(const [i,f] of Array.from(list).entries()){setMsg(`${i+1}/${list.length} hazırlanıyor…`);const fd=new FormData();fd.set("file",await preparePhoto(f,{prefer:"image/webp",baseName:`saha-${Date.now()}-${i+1}`}));fd.set("recordType","work_order");fd.set("recordId",jobId);fd.set("kind","photo");
   const r=await organizationFetch("/api/uploads",{method:"POST",body:fd},organizationId);if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||"Yüklenemedi.");}
   await load();setMsg(list.length>1?`${list.length} fotoğraf eklendi.`:"Fotoğraf eklendi.");}catch(e){setMsg(errorText(e,"Fotoğraf yüklenemedi."));}finally{setBusy(false);if(input.current)input.current.value="";}}
 const href=(id:string)=>`/api/uploads/${encodeURIComponent(id)}?organizationId=${encodeURIComponent(organizationId)}`;
 return <section className="service-card service-photos" aria-labelledby="photos-h"><h3 id="photos-h">Saha fotoğrafları{files?.length?` (${files.length})`:""}</h3>
  {files?.length?<ul className="service-photo-list">{files.map(f=><li key={f.id}><a href={href(f.id)} target="_blank" rel="noopener"><img src={href(f.id)} alt={`Saha fotoğrafı, ${formatDateTimeTr(f.created_at)}`} loading="lazy" width={160} height={120}/></a><small>{f.full_name} · {formatDateTimeTr(f.created_at)}</small></li>)}</ul>:<p className="service-muted">{files?"Henüz fotoğraf yok.":"Yükleniyor…"}</p>}
  {canWrite&&<><input ref={input} type="file" accept="image/*" capture="environment" multiple hidden aria-label="Saha fotoğrafı seç" onChange={e=>void upload(e.target.files)}/><button type="button" disabled={busy} onClick={()=>input.current?.click()}>{busy?"Yükleniyor…":"Fotoğraf ekle"}</button></>}
  {msg&&<p role="status" className="service-muted">{msg}</p>}
 </section>;
}
