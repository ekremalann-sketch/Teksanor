import {recordRead} from "@/lib/read-audit";
class RequiredChecklistError extends Error {}
import {NextResponse} from "next/server";
import {getCurrentUser} from "@/lib/auth";
import {requireOrganization} from "@/lib/tenancy";
import {getMemberAccess} from "@/lib/access";
import {getDb,createId,auditStatement} from "@/lib/db";
import {cents,totals,serviceJob,ensureServiceColumns,ServiceRuleError} from "@/lib/service";
import {canTransition,missingRequired} from "@/lib/flow-definition";
import {buildFlow,loadFlow,loadFlowCustom,mayApprove} from "@/lib/flow-store";
import {tokenDigest} from "@/lib/account-tokens";
import {rejectCrossSiteMutation} from "@/lib/security";
import {isSafeSignaturePath} from "@/lib/signature";
import {quoteLines,quoteSnapshot} from "@/lib/service-quotes";
import {invoiceTotals,VAT_RATES,type VatMode} from "@/lib/einvoice";
import {formatDateTr,todayTr} from "@/lib/format-tr";
import {notificationStatement} from "@/lib/notify";
import {nextNumberStatement,ORDER_NUMBER_SQL,orderYear} from "@/lib/service-number";
import {isFieldStaff} from "@/lib/service-staff";
import {planAdvanceStatements} from "@/lib/maintenance-jobs";
import {optionalCalendarDate} from "@/lib/dates";
import {serviceSettings} from "@/lib/service-settings";
import {paymentMethod} from "@/lib/service-payments";
import {cleanChannel,cleanPriority} from "@/lib/service-intake";
const txt=(v:unknown,max=1000)=>String(v??"").trim().slice(0,max);
export async function GET(request:Request){return handle(request);}
export async function POST(request:Request){const r=rejectCrossSiteMutation(request);return r||handle(request);}
/** Teklifin KDV seçimi. Eksik veya geçersizse null: varsayılan uydurulmaz, kullanıcı seçer. */
function vatChoice(b:Record<string,unknown>):{mode:VatMode;rate:number}|null{
 const mode=b.vatMode==="inclusive"||b.vatMode==="exclusive"?b.vatMode:null;const rate=typeof b.vatRate==="number"?b.vatRate:typeof b.vatRate==="string"&&b.vatRate.trim()!==""?Number(b.vatRate):NaN;
 return mode&&(VAT_RATES as readonly number[]).includes(rate)?{mode,rate}:null;
}
async function handle(request:Request){
 const user=await getCurrentUser(request);if(!user)return NextResponse.json({error:"Oturum gerekli."},{status:401});
 let organization;
 // Yetki reddi 400 değil 403 döner; istemci hatayı doğru yorumlar.
 try{({organization}=await requireOrganization(request,user));}catch(e){return NextResponse.json({error:"Erişim reddedildi."},{status:403});}
 try{
  await ensureServiceColumns();const access=await getMemberAccess(user,organization);const db=getDb();
  const manage=["owner","company_admin","ceo","manager"].includes(access.profile);const canWrite=access.editModules.includes("work-orders");
  if(request.method==="GET"){
   const quoteJob=txt(new URL(request.url).searchParams.get("quoteHistory"),100);
   if(quoteJob){
    if(!manage)return NextResponse.json({error:"Teklif geçmişi için yönetici yetkisi gerekir."},{status:403});
    if(!await serviceJob(quoteJob,organization.id))return NextResponse.json({error:"Servis kaydı bulunamadı."},{status:404});
    const history=await db.prepare("SELECT revision,lines,total_cents,reason,created_at,vat_mode,vat_rate,net_cents,vat_cents,valid_until FROM service_quote_versions WHERE organization_id=? AND job_id=? ORDER BY revision DESC").bind(organization.id,quoteJob).all<{lines:string}>();
    await recordRead(user.id,organization.id,"service-jobs:quote-history");
    return NextResponse.json({history:history.results.map(row=>({...row,lines:JSON.parse(row.lines)}))},{headers:{"Cache-Control":"private, no-store"}});
   }
   const visitJob=txt(new URL(request.url).searchParams.get("visitHistory"),100);
   if(visitJob){
    const job=await serviceJob(visitJob,organization.id);
    if(!job||(!manage&&job.assigned_user_id!==user.id))return NextResponse.json({error:"Servis kaydı bulunamadı."},{status:404});
    const visits=await db.prepare("SELECT v.id,v.scheduled_date,v.status,v.note,v.closed_at,u.full_name AS assigned_name FROM service_visits v JOIN users u ON u.id=v.assigned_user_id WHERE v.organization_id=? AND v.job_id=? ORDER BY v.scheduled_date DESC,v.created_at DESC,v.id").bind(organization.id,visitJob).all();
    await recordRead(user.id,organization.id,"service-jobs:visits");
    return NextResponse.json({visits:visits.results},{headers:{"Cache-Control":"private, no-store"}});
   }
   const paymentJob=txt(new URL(request.url).searchParams.get("paymentHistory"),100);
   if(paymentJob){
    if(!manage)return NextResponse.json({error:"Tahsilat geçmişini yönetici görüntüleyebilir."},{status:403});
    if(!await serviceJob(paymentJob,organization.id))return NextResponse.json({error:"Servis kaydı bulunamadı."},{status:404});
    const history=await db.prepare("SELECT version,before_cents,after_cents,created_at FROM service_payment_history WHERE organization_id=? AND job_id=? ORDER BY version DESC").bind(organization.id,paymentJob).all();
    await recordRead(user.id,organization.id,"service-jobs:payment-history");
    return NextResponse.json({history:history.results},{headers:{"Cache-Control":"private, no-store"}});
   }
   if(new URL(request.url).searchParams.get("summary")==="1"){
    const stages=await db.prepare("SELECT stage,count(*) count,MAX(0,AVG((julianday('now')-julianday(updated_at))*24)) waitHours FROM service_jobs WHERE organization_id=? AND (?=1 OR assigned_user_id=?) AND stage NOT IN ('collected','cancelled') GROUP BY stage").bind(organization.id,manage?1:0,user.id).all<{stage:string;count:number;waitHours:number}>();
    const late=await db.prepare("SELECT s.id,w.title,w.order_number,w.scheduled_date,s.stage FROM service_jobs s JOIN work_orders w ON w.id=s.id AND w.organization_id=s.organization_id WHERE s.organization_id=? AND (?=1 OR s.assigned_user_id=?) AND s.stage IN ('requested','quoted','quote_approved','in_progress') AND date(w.scheduled_date)<date('now','+3 hours') ORDER BY w.scheduled_date LIMIT 5").bind(organization.id,manage?1:0,user.id).all();
    const bottleneck=stages.results.reduce<{stage:string;weight:number}|null>((best,row)=>{const weight=row.count*row.waitHours;return !best||weight>best.weight?{stage:row.stage,weight}:best;},null);
    await recordRead(user.id,organization.id,"service-jobs:summary");
    return NextResponse.json({stages:stages.results,late:late.results,bottleneck,approximate:true},{headers:{"Cache-Control":"private, no-store"}});
   }

   const {custom}=await loadFlowCustom(db,organization.id);const flow=buildFlow(custom);
   // T12: kişiye atanmış onay adımında bekleyen işler, o kişinin listesinde de görünür.
   const myApprovalStages=flow.stages.filter(st=>st.approval?.by==="user"&&st.approval.userId===user.id).map(st=>st.key);
   const lastApproval=(column:string)=>`(SELECT x.${column} FROM service_approvals x WHERE x.job_id=s.id AND x.organization_id=s.organization_id AND x.approved_at IS NOT NULL ORDER BY x.approved_at DESC,x.created_at DESC,x.rowid DESC LIMIT 1)`;
   const jobs=await db.prepare(`SELECT w.title,w.description,w.customer_name,w.location,w.scheduled_date,w.order_number,w.assigned_to,w.priority,s.*,a.asset_code,a.name AS asset_name,
    c.phone AS customer_phone,c.email AS customer_email,au.full_name AS assigned_name,
    ${lastApproval("purpose")} AS approval_purpose,${lastApproval("approved_by")} AS approved_by,${lastApproval("approved_at")} AS approved_at,${lastApproval("signature_path")} AS signature_path,
    EXISTS(SELECT 1 FROM service_stage_approvals sa WHERE sa.job_id=s.id AND sa.organization_id=s.organization_id AND sa.stage=s.stage AND sa.job_version=s.version) AS stage_approved,
    w.created_by AS job_created_by
    FROM service_jobs s JOIN work_orders w ON w.id=s.id AND w.organization_id=s.organization_id
    LEFT JOIN assets a ON a.id=s.asset_id AND a.organization_id=s.organization_id
    LEFT JOIN customers c ON c.id=s.customer_id AND c.organization_id=s.organization_id
    LEFT JOIN users au ON au.id=s.assigned_user_id
    WHERE s.organization_id=? AND (?=1 OR s.assigned_user_id=? OR s.stage IN (SELECT value FROM json_each(?))) ORDER BY (s.id=?) DESC,s.updated_at DESC LIMIT 200`).bind(organization.id,manage?1:0,user.id,JSON.stringify(myApprovalStages),txt(new URL(request.url).searchParams.get("job"),100)).all<Record<string,unknown>>();
   for(const j of jobs.results){
    const st=flow.stages.find(x=>x.key===j.stage);
    j.stage_approved=Boolean(j.stage_approved);
    j.can_approve=!j.stage_approved&&mayApprove(st,user.id,manage)&&!(st?.approval?.notCreator&&j.job_created_by===user.id);
    delete j.job_created_by;
    if(!isSafeSignaturePath(j.signature_path))j.signature_path=null;if(manage)Object.assign(j,totals(j as never));else {if(j.assigned_user_id===user.id)j.remaining_cents=Math.max(0,Number(j.quote_cents)-Number(j.paid_cents));for(const key of ["labor_cents","parts_cents","travel_cents","paid_cents"])delete j[key];}}
   const assets=access.viewModules.includes("assets")?await db.prepare("SELECT a.id,a.name,a.asset_code,a.customer_id,a.location,c.name AS customer_name FROM assets a LEFT JOIN customers c ON c.id=a.customer_id AND c.organization_id=a.organization_id WHERE a.organization_id=? ORDER BY a.name LIMIT 500").bind(organization.id).all():{results:[]};
   const members=manage?(await db.prepare(`SELECT u.id,u.username,u.full_name,ma.department,ma.field_staff,COALESCE(ma.access_profile,CASE m.role WHEN 'owner' THEN 'owner' WHEN 'admin' THEN 'company_admin' ELSE 'employee' END) AS profile
    FROM users u JOIN organization_members m ON m.user_id=u.id LEFT JOIN organization_member_access ma ON ma.organization_id=m.organization_id AND ma.user_id=u.id
    WHERE m.organization_id=? AND m.active=1 AND u.active=1 ORDER BY u.full_name`).bind(organization.id).all<{id:string;username:string;full_name:string;department:string|null;field_staff:number|null;profile:string}>()).results.map(m=>({id:m.id,username:m.username,full_name:m.full_name,field:isFieldStaff(m)})):[];
   // QR etiketi: firmanın her çalışanı ekipmanın kısıtlı bilgisini görür; işler yine yalnız yetkisi kadar listelenir.
   const assetId=txt(new URL(request.url).searchParams.get("asset"),100);
   const qrAsset=assetId?await db.prepare("SELECT a.id,a.name,a.asset_code,a.category,a.brand,a.model,a.location,c.name AS customer_name FROM assets a LEFT JOIN customers c ON c.id=a.customer_id AND c.organization_id=a.organization_id WHERE a.id=? AND a.organization_id=?").bind(assetId,organization.id).first():null;
   await recordRead(user.id,organization.id,"service-jobs:list");
   const stageLabels={...Object.fromEntries((custom.extra??[]).map(e=>[e.key,e.label])),...(custom.labels??{})};
   return NextResponse.json({flow,stageLabels,jobs:jobs.results,assets:assets.results,members,qrAsset,manage,canWrite,settings:await serviceSettings(organization.id),userId:user.id,organization:{id:organization.id,name:organization.name}});
  }
  const b=await request.json() as Record<string,unknown>;
  if(b.action==="create"){
   if(!manage)return NextResponse.json({error:"Yeni servis açmak için yönetici yetkisi gerekir."},{status:403});
   const previousJobId=txt(b.previousJobId,100)||null;
   if(previousJobId&&!await serviceJob(previousJobId,organization.id))throw new ServiceRuleError("Önceki servis işi bu firmada bulunamadı.");
   const title=txt(b.title,240);if(!title)throw new ServiceRuleError("İş başlığı gerekli.");
   const asset=txt(b.assetId,100)||null;const assigned=txt(b.assignedUserId,100)||user.id;
   const assetRow=asset?await db.prepare("SELECT id,customer_id FROM assets WHERE id=? AND organization_id=?").bind(asset,organization.id).first<{id:string;customer_id:string|null}>():null;
   if(asset&&!assetRow)throw new ServiceRuleError("Ekipman bu firmaya ait değil.");
   if(assigned!==user.id&&!await db.prepare("SELECT user_id FROM organization_members WHERE user_id=? AND organization_id=? AND active=1").bind(assigned,organization.id).first())throw new ServiceRuleError("Çalışan bu firmaya ait değil.");
   const date=txt(b.scheduledDate,10)||null;if(date){try{optionalCalendarDate(date);}catch{throw new ServiceRuleError("Geçerli tarih girin.");}}
   // Müşteri: seçilen kayıt, yazılan adla eşleşen kayıt veya ekipmanın sahibi. Eşleşme yoksa istenirse yeni kart açılır.
   type CustomerRow={id:string;name:string;address:string|null};
   const chosen=txt(b.customerId,100);let customerName=txt(b.customerName,240);let customer:CustomerRow|null=null;
   if(chosen){customer=await db.prepare("SELECT id,name,address FROM customers WHERE id=? AND organization_id=?").bind(chosen,organization.id).first<CustomerRow>();if(!customer)throw new ServiceRuleError("Müşteri bu firmada bulunamadı.");}
   else if(customerName){const same=await db.prepare("SELECT id,name,address FROM customers WHERE organization_id=? AND name=? LIMIT 2").bind(organization.id,customerName).all<CustomerRow>();customer=same.results.length===1?same.results[0]:null;}
   else if(assetRow?.customer_id)customer=await db.prepare("SELECT id,name,address FROM customers WHERE id=? AND organization_id=?").bind(assetRow.customer_id,organization.id).first<CustomerRow>();
   if(customer)customerName=customer.name;
   const newCustomer=!customer&&customerName&&b.newCustomer===true&&access.editModules.includes("crm")?createId("cust"):null;
   const customerId=customer?.id??newCustomer;const location=txt(b.location,400)||customer?.address||"";
   const id=createId("wo"),year=orderYear();
   // Çift gönderim koruması: aynı yöneticinin 60 sn içindeki aynı başlık+müşteri+atama talebi yeni iş açmaz.
   const fresh={sql:`NOT EXISTS(SELECT 1 FROM work_orders w JOIN service_jobs s ON s.id=w.id
      WHERE w.organization_id=? AND w.title=? AND COALESCE(w.customer_name,'')=? AND w.created_by=? AND COALESCE(s.assigned_user_id,'')=? AND s.previous_job_id IS ? AND w.created_at>datetime('now','-60 seconds'))`,values:[organization.id,title,customerName,user.id,assigned,previousJobId]};
   const opened={sql:"EXISTS(SELECT 1 FROM service_jobs WHERE id=?)",values:[id]};
   await db.batch([
    nextNumberStatement(db,organization.id,year,fresh),
    db.prepare(`INSERT INTO work_orders(id,organization_id,order_number,title,description,customer_name,location,scheduled_date,priority,created_by)
     SELECT ?,?,${ORDER_NUMBER_SQL},?,?,?,?,?,?,? WHERE ${fresh.sql}`)
     .bind(id,organization.id,year,organization.id,year,title,txt(b.description),customerName,location,date,cleanPriority(b.priority),user.id,...fresh.values),
    ...(newCustomer?[db.prepare("INSERT INTO customers(id,organization_id,name,phone,email,address,status,created_by) SELECT ?,?,?,?,?,?,'active',? WHERE EXISTS(SELECT 1 FROM work_orders WHERE id=?)").bind(newCustomer,organization.id,customerName,txt(b.customerPhone,40)||null,txt(b.customerEmail,200)||null,location||null,user.id,id)]:[]),
    db.prepare("INSERT INTO service_jobs(id,organization_id,asset_id,assigned_user_id,previous_job_id,customer_id,channel) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM work_orders WHERE id=?)").bind(id,organization.id,asset,assigned,previousJobId,customerId,cleanChannel(b.channel),id),
    auditStatement(user.id,"create","service_job",id,"Servis talebi oluşturuldu.",organization.id,true),
    ...(assigned!==user.id?[notificationStatement({organizationId:organization.id,userId:assigned,entityType:"service_job",entityId:id,type:"info",title:`Size iş atandı: ${title}`,body:[customerName,date?`Tarih ${formatDateTr(date)}`:"Tarih henüz belirlenmedi",location].filter(Boolean).join(" · ")},opened)]:[]),
   ]);
   if(!await db.prepare("SELECT id FROM service_jobs WHERE id=?").bind(id).first()){
    const existing=await db.prepare(`SELECT w.id FROM work_orders w JOIN service_jobs s ON s.id=w.id WHERE w.organization_id=? AND w.title=? AND COALESCE(w.customer_name,'')=? AND w.created_by=? AND COALESCE(s.assigned_user_id,'')=? AND s.previous_job_id IS ? AND w.created_at>datetime('now','-60 seconds') ORDER BY w.created_at DESC LIMIT 1`).bind(organization.id,title,customerName,user.id,assigned,previousJobId).first<{id:string}>();
    return NextResponse.json({ok:true,id:existing?.id,duplicate:true});
   }
   return NextResponse.json({ok:true,id},{status:201});
  }
  const id=txt(b.id,100);const job=await serviceJob(id,organization.id);
  const flow=await loadFlow(db,organization.id);
  const jobStage=flow.stages.find(st=>st.key===String(job?.stage));
  // T12: onaylayacak kişi, kendisine atanmamış işi yalnız onaylamak için açabilir.
  const approverOnly=Boolean(job)&&!manage&&job?.assigned_user_id!==user.id&&mayApprove(jobStage,user.id,manage);
  if(approverOnly&&b.action!=="approve-stage")return NextResponse.json({error:"Servis kaydı bulunamadı."},{status:404});
  if(!job||(!manage&&job.assigned_user_id!==user.id&&!approverOnly))return NextResponse.json({error:"Servis kaydı bulunamadı."},{status:404});
  if(Number(b.version)!==Number(job.version))return NextResponse.json({error:"Kayıt başka bir işlemle güncellendi. Yenileyin."},{status:409});
  if(b.action==="approve-stage"){
   // T12: onay adımı. Yetki sunucuda: yönetici ya da akışta seçilen kişi; "açan kişi onaylayamaz" seçiliyse işi açan onaylayamaz.
   if(!jobStage?.approval)throw new ServiceRuleError("Bu aşamada onay gerekmiyor.");
   if(!mayApprove(jobStage,user.id,manage))return NextResponse.json({error:"Bu onayı vermeye yetkiniz yok."},{status:403});
   const creator=await db.prepare("SELECT created_by FROM work_orders WHERE id=? AND organization_id=?").bind(id,organization.id).first<{created_by:string|null}>();
   if(jobStage.approval.notCreator&&creator?.created_by===user.id)return NextResponse.json({error:"İşi açan kişi bu onayı veremez. Başka bir yetkili onaylamalı."},{status:403});
   const [added]=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO service_stage_approvals(organization_id,job_id,stage,job_version,approved_by)
     SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM service_jobs WHERE id=? AND organization_id=? AND stage=? AND version=?) RETURNING job_id`)
     .bind(organization.id,id,jobStage.key,job.version,user.id,id,organization.id,jobStage.key,job.version),
    auditStatement(user.id,"approve_stage","service_job",id,`Onay: ${jobStage.label}`,organization.id,true),
   ]);
   if(!added.results?.length)return NextResponse.json({error:"Kayıt değişti veya zaten onaylandı. Yenileyin."},{status:409});
   return NextResponse.json({ok:true});
  }
  if(b.action==="travel"){
   // T6: "Yola çıktım / Vardım". Yalnız işin sorumlusu veya yönetici; iş sürümünü değiştirmez (onayları bozmaz).
   if(!manage&&job.assigned_user_id!==user.id)return NextResponse.json({error:"Bu işin sorumlusu değilsiniz."},{status:403});
   if(!["quote_approved","in_progress"].includes(String(job.stage)))throw new ServiceRuleError("Yola çıkış yalnız onaylı veya devam eden işte kaydedilir.");
   const step=b.step==="arrived"?"arrived":"on_way";
   const column=step==="arrived"?"arrived_at":"on_way_at";
   const [done]=await db.batch([
    db.prepare(`UPDATE service_jobs SET ${column}=CURRENT_TIMESTAMP${step==="arrived"?",on_way_at=coalesce(on_way_at,CURRENT_TIMESTAMP)":""} WHERE id=? AND organization_id=? AND version=? AND ${column} IS NULL RETURNING id`).bind(id,organization.id,job.version),
    auditStatement(user.id,step,"service_job",id,step==="arrived"?"Teknisyen adreste.":"Teknisyen yola çıktı.",organization.id,true),
   ]);
   if(!done.results?.length)return NextResponse.json({error:"Zaten kaydedildi veya kayıt değişti. Yenileyin."},{status:409});
   return NextResponse.json({ok:true});
  }
  if(b.action==="quote-revise"){
   if(!manage)return NextResponse.json({error:"Teklifi yönetici düzenleyebilir."},{status:403});
   if(!["requested","quoted"].includes(String(job.stage)))throw new ServiceRuleError("Onaylanmış teklif değiştirilemez.");
   const lines=quoteLines(b.lines);
   if(!lines)throw new ServiceRuleError("Geçerli teklif kalemleri girin.");
   // KDV seçimi zorunludur: müşterinin gördüğü, tahsil edilen ve faturaya giden tutar aynı hesaptan gelir.
   const vat=vatChoice(b);if(!vat)throw new ServiceRuleError("Fiyatların KDV dahil mi, hariç mi olduğunu ve KDV oranını seçin.");
   const lineTotal=lines.reduce((sum,line)=>sum+line.quantity*line.unitCents,0);
   if(!Number.isSafeInteger(lineTotal)||lineTotal>10_000_000_000)throw new ServiceRuleError("Teklif toplamı geçersiz.");
   const {netCents,vatCents,grossCents:total}=invoiceTotals(lineTotal,vat.rate,0,vat.mode);
   let validUntil:string|null;try{validUntil=optionalCalendarDate(b.validUntil);}catch{throw new ServiceRuleError("Geçerlilik tarihi geçersiz.");}
   if(validUntil&&validUntil<todayTr())throw new ServiceRuleError("Teklifin geçerlilik tarihi geçmişte olamaz.");
   if(!Number.isSafeInteger(total)||total>10_000_000_000||total<Number(job.paid_cents))throw new ServiceRuleError("Teklif toplamı geçersiz.");
   const previous=await quoteSnapshot(db,organization.id,id,job.version);
   const reason=typeof b.reason==="string"?b.reason.trim().slice(0,1000):"";
   if((previous||job.stage==="quoted")&&!reason)throw new ServiceRuleError("Revizyon gerekçesi gerekli.");
   const revision=(previous?.revision??0)+1;
   const [updated]=await db.batch([
    db.prepare(`UPDATE service_jobs SET stage='quoted',quote_cents=?,vat_mode=?,vat_rate=?,quote_valid_until=?,version=version+1,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND organization_id=? AND version=? AND stage IN ('requested','quoted') RETURNING version`)
     .bind(total,vat.mode,vat.rate,validUntil,id,organization.id,job.version),
    db.prepare(`INSERT INTO service_quote_versions(organization_id,job_id,job_version,revision,lines,total_cents,reason,actor_id,vat_mode,vat_rate,net_cents,vat_cents,valid_until)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE changes()>0`)
     .bind(organization.id,id,Number(job.version)+1,revision,JSON.stringify(lines),total,reason,user.id,vat.mode,vat.rate,netCents,vatCents,validUntil),
    auditStatement(user.id,"revise_quote","service_job",id,`Teklif sürümü: ${revision}`,organization.id,true),
    db.prepare("UPDATE service_approvals SET revoked_at=CURRENT_TIMESTAMP WHERE job_id=? AND organization_id=? AND approved_at IS NULL AND changes()>0").bind(id,organization.id),
   ]);
   if(!updated.results?.length)return NextResponse.json({error:"Kayıt değişti. Yenileyin."},{status:409});
   return NextResponse.json({ok:true,revision,totalCents:total,netCents,vatCents});
  }
  if(b.action==="share"){
   const purpose=b.purpose==="completion"?"completion":"quote";
   if(!manage && purpose!=="completion")return NextResponse.json({error:"Teklif onayını yönetici başlatabilir."},{status:403});
   if(purpose==="quote"&&Number(job.quote_cents)>0&&!job.vat_mode)throw new ServiceRuleError("Teklifte KDV dahil/hariç seçimi yok. Teklif kalemlerini açıp KDV seçimiyle yeniden kaydedin.");
   if(purpose==="quote"&&job.quote_valid_until&&String(job.quote_valid_until)<todayTr())throw new ServiceRuleError("Teklifin geçerlilik tarihi geçmiş. Teklifi yeni tarihle yeniden kaydedin.");
   const validity=manage?"+7 days":"+1 hour";
   if(job.stage!==(purpose==="quote"?"quoted":"completed"))throw new ServiceRuleError("Önce teklif veya tamamlanan iş durumunu kaydedin.");
   const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");
   await db.batch([
    db.prepare("UPDATE service_approvals SET revoked_at=CURRENT_TIMESTAMP WHERE job_id=? AND organization_id=? AND approved_at IS NULL").bind(id,organization.id),
    db.prepare(`INSERT INTO service_approvals(id,organization_id,job_id,token_hash,purpose,job_version,expires_at,created_by) VALUES(?,?,?,?,?,?,datetime('now',?),?)`).bind(createId("approval"),organization.id,id,await tokenDigest(token),purpose,job.version,validity,user.id),
    auditStatement(user.id,"share","service_job",id,"Müşteri onay bağlantısı oluşturuldu.",organization.id,true),
   ]);return NextResponse.json({ok:true,path:`/servis/onay#token=${token}`},{headers:{"Cache-Control":"no-store"}});
  }
  if(b.action==="visit-close"){
   if(["completed","accepted","collected","cancelled"].includes(String(job.stage)))throw new ServiceRuleError("Kapanış aşamasındaki işin ziyareti değiştirilemez.");
   const visitId=txt(b.visitId,100),status=txt(b.status,30),note=txt(b.note,2000);
   if(!["done","parts_waiting","customer_absent","cancelled"].includes(status)||!note)throw new ServiceRuleError("Ziyaret sonucu ve açıklama gerekli.");
   if(!manage&&(!["quote_approved","in_progress"].includes(String(job.stage))||status==="cancelled"))return NextResponse.json({error:"Ziyaret işlemi için yetkiniz yok."},{status:403});
   const [closed]=await db.batch([
    db.prepare(`UPDATE service_visits SET status=?,note=?,closed_at=CURRENT_TIMESTAMP
     WHERE id=? AND job_id=? AND organization_id=? AND status='planned' AND (?=1 OR assigned_user_id=?)
       AND EXISTS(SELECT 1 FROM service_jobs WHERE id=? AND organization_id=? AND version=?) RETURNING id`)
     .bind(status,note,visitId,id,organization.id,manage?1:0,user.id,id,organization.id,job.version),
    auditStatement(user.id,"close","service_visit",visitId,status,organization.id,true),
   ]);
   if(!closed.results?.length)return NextResponse.json({error:"Ziyaret değişti veya bu ziyaret için yetkiniz yok."},{status:409});
   return NextResponse.json({ok:true});
  }
  if(b.action==="schedule"||b.action==="visit-plan"){
   // Planlama panosu: yalnız yönetici tarih ve sorumlu atar. Onaylanmış/kapanmış iş yeniden planlanmaz.
   if(!manage)return NextResponse.json({error:"Planlamayı yönetici yapar."},{status:403});
   if(["accepted","collected","cancelled"].includes(String(job.stage)))throw new ServiceRuleError("Kapanmış iş yeniden planlanamaz.");
   const date=b.scheduledDate===null||b.scheduledDate===""?null:txt(b.scheduledDate,10);
   if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+"T00:00:00Z"))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date))throw new ServiceRuleError("Geçerli tarih girin.");
   const assigned=b.assignedUserId===undefined?String(job.assigned_user_id||user.id):txt(b.assignedUserId,100);
   if(assigned!==job.assigned_user_id&&!await db.prepare("SELECT user_id FROM organization_members WHERE user_id=? AND organization_id=? AND active=1").bind(assigned,organization.id).first())throw new ServiceRuleError("Çalışan bu firmaya ait değil.");
   // T6: müşteriye gösterilen saat aralığı (ör. 09:00-12:00); boş bırakılabilir.
   const timeWindow=b.timeWindow===undefined?(job.time_window??null):(txt(b.timeWindow,11)||null);
   if(timeWindow&&!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(String(timeWindow)))throw new ServiceRuleError("Saat aralığını 09:00-12:00 biçiminde girin.");
   if(timeWindow&&String(timeWindow).slice(0,5)>=String(timeWindow).slice(6))throw new ServiceRuleError("Saat aralığının bitişi başlangıçtan sonra olmalı.");
   const planningVisit=b.action==="visit-plan";
   if(planningVisit&&(!date||!assigned||job.stage==="completed"))throw new ServiceRuleError("Ziyaret için açık iş, tarih ve sorumlu gerekli.");
   if(!planningVisit&&await db.prepare("SELECT 1 FROM service_visits WHERE job_id=? AND organization_id=? AND status='planned'").bind(id,organization.id).first())throw new ServiceRuleError("Önce açık ziyareti sonuçlandırın veya iptal edin.");
   const previousAssignee=job.assigned_user_id?String(job.assigned_user_id):null;const dateText=date?formatDateTr(date)+(timeWindow?` ${timeWindow}`:""):"tarih belirlenmedi";
   const reassigned=assigned!==previousAssignee,moved_=date!==(job.scheduled_date??null)||timeWindow!==(job.time_window??null);
   const notice=(userId:string,title:string,body:string)=>notificationStatement({organizationId:organization.id,userId,entityType:"service_job",entityId:id,type:"info",title,body},{sql:"changes()>0",values:[]});
   const notices=[
    ...(assigned&&assigned!==user.id&&(reassigned||moved_)?[notice(assigned,reassigned?`Size iş atandı: ${job.title}`:`İş tarihi değişti: ${job.title}`,[job.order_number,job.customer_name,dateText,job.location].filter(Boolean).join(" · "))]:[]),
    ...(reassigned&&previousAssignee&&previousAssignee!==user.id?[notice(previousAssignee,`İş başka bir çalışana aktarıldı: ${job.title}`,String(job.order_number))]:[]),
   ];
   const visitId=createId("visit");
   const visitStatement=db.prepare(`INSERT INTO service_visits(id,organization_id,job_id,assigned_user_id,scheduled_date)
    SELECT ?,?,?,?,? WHERE changes()>0`).bind(visitId,organization.id,id,assigned,date);
   const [moved]=await db.batch([
    db.prepare(`UPDATE service_jobs SET assigned_user_id=?,time_window=?,on_way_at=CASE WHEN ? THEN NULL ELSE on_way_at END,arrived_at=CASE WHEN ? THEN NULL ELSE arrived_at END,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND organization_id=? AND version=?
      AND NOT EXISTS(SELECT 1 FROM service_visits WHERE job_id=? AND status='planned') RETURNING version`).bind(assigned,timeWindow,date!==job.scheduled_date?1:0,date!==job.scheduled_date?1:0,id,organization.id,job.version,id),
    ...(planningVisit?[visitStatement]:[]),
    auditStatement(user.id,"schedule","service_job",id,`Plan: ${date||"tarihsiz"} → ${assigned}`,organization.id,true),
    ...notices,
    db.prepare("UPDATE work_orders SET scheduled_date=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND organization_id=? AND changes()>0").bind(date,id,organization.id),
    db.prepare("UPDATE service_approvals SET revoked_at=CURRENT_TIMESTAMP WHERE job_id=? AND organization_id=? AND approved_at IS NULL AND changes()>0 AND EXISTS(SELECT 1 FROM service_jobs WHERE id=? AND version=? AND assigned_user_id=?)").bind(id,organization.id,id,Number(job.version)+1,assigned),
   ]);
   if(!moved.results?.length)return NextResponse.json({error:"Kayıt değişti. Yenileyin."},{status:409});
   return NextResponse.json({ok:true});
  }
  if(b.action!=="update")throw new ServiceRuleError("Geçersiz işlem.");
  // T5: firmanın kendi akışı (eklenen aşamalar dahil).
  const stage=txt(b.stage,30)||String(job.stage);if(!canTransition(flow,String(job.stage),stage,true))throw new ServiceRuleError("Bu durum değişikliği için önceki adımları tamamlayın.");
  // T12: onaysız iş, onay aşamasından ileri geçemez (iptal hariç). Onay işin o sürümüne bağlıdır; iş değişirse yeniden onay gerekir.
  if(jobStage?.approval&&stage!==job.stage&&stage!=="cancelled"&&!await db.prepare("SELECT 1 FROM service_stage_approvals WHERE job_id=? AND organization_id=? AND stage=? AND job_version=?").bind(id,organization.id,jobStage.key,job.version).first())throw new ServiceRuleError(`"${jobStage.label}" onayı verilmeden iş ileri geçemez.`);
  if(!manage&&!canTransition(flow,String(job.stage),stage,false))throw new ServiceRuleError("Saha kaydı için onaylı veya devam eden iş seçin.");
  const outcome=b.outcome===undefined?String(job.outcome):txt(b.outcome,6000);
  // T4: aşamanın zorunlu alanları akış tanımından.
  if(stage==="completed"&&!outcome)throw new ServiceRuleError("Yapılan işlemi yazın.");
  if(["completed","cancelled"].includes(stage)&&stage!==job.stage&&await db.prepare("SELECT 1 FROM service_visits WHERE job_id=? AND organization_id=? AND status='planned'").bind(id,organization.id).first())throw new ServiceRuleError("İşi kapatmadan açık ziyareti sonuçlandırın.");
  if(["completed","cancelled"].includes(stage)&&stage!==job.stage&&await db.prepare("SELECT 1 FROM service_job_parts WHERE job_id=? AND organization_id=? AND reserved>0").bind(id,organization.id).first())throw new ServiceRuleError("İşi kapatmadan önce ayrılan parçaları kullanıldı veya depoya iade edildi olarak işaretleyin.");
  if(stage==="completed"&&job.stage!=="completed"){
   const open=await db.prepare("SELECT name FROM service_job_checklists WHERE job_id=? AND organization_id=? AND completed_at IS NULL").bind(id,organization.id).all<{name:string}>();
   if(open.results.length)throw new RequiredChecklistError("Zorunlu kontrol maddeleri tamamlanmadı. Saha formundaki zorunlu alanları doldurun.");
  }
  const moneyFields=["quote","labor","parts","travel","paid"] as const;
  const values=moneyFields.map(k=>manage&&b[k]!==undefined?cents(b[k]):Number(job[`${k}_cents`]));
  if(values[0]!==Number(job.quote_cents)&&await quoteSnapshot(db,organization.id,id,job.version))throw new ServiceRuleError("Teklif toplamı yalnızca teklif kalemlerinden değiştirilebilir.");
  if(b.quote!==undefined&&values[0]!==Number(job.quote_cents)&&!["requested","quoted"].includes(String(job.stage)))throw new ServiceRuleError("Onaylanmış teklif tutarı değiştirilemez.");
  // T4/T8: hedef aşamanın zorunlu alanları akış tanımından (tutarlar girilen yeni değerlerle).
  if(stage!==job.stage){const missing=missingRequired(flow,stage,{outcome,quote_cents:values[0],scheduled_date:job.scheduled_date,assigned_user_id:job.assigned_user_id});if(missing.length)throw new ServiceRuleError(missing[0]);}
  if(values[4]>values[0])throw new ServiceRuleError("Tahsilat teklif tutarını aşamaz.");
  if(stage==="collected"&&values[4]<values[0])throw new ServiceRuleError("Tahsilat tamamlanmadı.");
  if(values[4]<Number(job.paid_cents))throw new ServiceRuleError("Tahsil edilen tutarı azaltmak için iade veya tahsilat iptali kaydı kullanın.");
  if(["accepted","collected"].includes(String(job.stage))&&outcome!==String(job.outcome))throw new ServiceRuleError("Müşterinin onayladığı rapor değiştirilemez.");
  // Toplam alanından girilen teklifte de KDV seçimi saklanır; seçim yoksa teklif müşteriye gönderilemez.
  const quoteChanged=values[0]!==Number(job.quote_cents);const vat=quoteChanged?vatChoice(b):null;
  const nextVersion=Number(job.version)+1,finished=["completed","cancelled"].includes(stage)&&stage!==job.stage;
  const planStatements=finished?await planAdvanceStatements(organization.id,{...job,id},stage as "completed"|"cancelled",nextVersion,user.id):[];
  const cancelNotice=stage==="cancelled"&&stage!==job.stage&&job.assigned_user_id&&job.assigned_user_id!==user.id?[notificationStatement({organizationId:organization.id,userId:String(job.assigned_user_id),entityType:"service_job",entityId:id,type:"warning",title:`İş iptal edildi: ${job.title}`,body:[job.order_number,job.customer_name,job.scheduled_date?formatDateTr(String(job.scheduled_date)):null].filter(Boolean).join(" · ")},{sql:"changes()>0",values:[]})]:[];
  const paymentHistory=values[4]!==Number(job.paid_cents)?[db.prepare(`INSERT INTO service_payment_history(organization_id,job_id,version,before_cents,after_cents,actor_id)
   SELECT organization_id,id,version+1,paid_cents,?,? FROM service_jobs WHERE id=? AND organization_id=? AND version=?`)
   .bind(values[4],user.id,id,organization.id,job.version)]:[];
  const results=await db.batch([
   ...paymentHistory,
   db.prepare(`UPDATE service_jobs SET stage=?,outcome=?,quote_cents=?,labor_cents=?,parts_cents=?,travel_cents=?,paid_cents=?,vat_mode=CASE WHEN ? THEN ? ELSE vat_mode END,vat_rate=CASE WHEN ? THEN ? ELSE vat_rate END,completed_at=CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE completed_at END,version=version+1,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND organization_id=? AND version=? RETURNING version`).bind(stage,outcome,...values,quoteChanged?1:0,vat?.mode??null,quoteChanged?1:0,vat?.rate??null,stage==="completed"&&stage!==job.stage?1:0,id,organization.id,job.version),
   // Toplam alanından girilen tahsilat artışı da ayrı bir tahsilat hareketi olarak kaydedilir.
   ...(values[4]>Number(job.paid_cents)?[db.prepare(`INSERT INTO service_payments(id,organization_id,job_id,kind,amount_cents,method,reason,request_id,actor_id)
    SELECT ?,?,?,'payment',?,?,'',?,? WHERE changes()>0`).bind(createId("pay"),organization.id,id,values[4]-Number(job.paid_cents),paymentMethod(b.paidMethod)??"diger",createId("legacy-pay"),user.id)]:[]),
   auditStatement(user.id,"update","service_job",id,`Servis durumu: ${stage}`,organization.id,true),
   ...cancelNotice,
   db.prepare("UPDATE work_orders SET status=?,notes=?,completed_date=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND organization_id=? AND changes()>0").bind(["completed","accepted","collected"].includes(stage)?"completed":stage==="cancelled"?"cancelled":stage==="in_progress"?"in_progress":"open",outcome,["completed","accepted","collected"].includes(stage)?todayTr():null,id,organization.id),
   db.prepare("UPDATE service_approvals SET revoked_at=CURRENT_TIMESTAMP WHERE job_id=? AND organization_id=? AND approved_at IS NULL AND changes()>0").bind(id,organization.id),
   ...planStatements,
  ]);
  if(!results[paymentHistory.length].results?.length)return NextResponse.json({error:"Kayıt değişti. Yenileyin."},{status:409});
  return NextResponse.json({ok:true});
 }catch(e){return NextResponse.json({error:e instanceof RequiredChecklistError||e instanceof ServiceRuleError?e.message:"Servis işlemi tamamlanamadı."},{status:400});}
}
