// B paketi: müşteri bağı, numara, KDV, bakım planından iş, bildirimler, saha yetkileri, ondalık stok (gerçek rotalar, sentetik veri).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHarness} from './helpers/harness.mjs';
const h=await createHarness('servis-zinciri',{jobs:'./app/api/service/jobs/route.ts',approval:'./app/api/service/approval/route.ts',tracking:'./app/api/service/tracking/route.ts',invoice:'./app/api/service/invoice/route.ts',parts:'./app/api/service/parts/route.ts',payments:'./app/api/service/payments/route.ts',cash:'./app/api/service/cash/route.ts',flow:'./app/api/service/flow/route.ts',assets:'./app/api/assets/route.ts',maintenance:'./app/api/maintenance/route.ts',plan:'./app/api/maintenance/[id]/route.ts',customers:'./app/api/customers/route.ts',userRoute:'./app/api/users/[id]/route.ts',planLib:'./lib/maintenance-jobs.ts',staff:'./lib/service-staff.ts',phone:'./lib/phone.ts',tr:'./lib/format-tr.ts'},{strictBindings:false});
const {sql,api,req,ctx}=h;
await h.user('boss','a','owner','owner');await h.user('mgr','a','admin','company_admin');await h.user('tech','a','member','employee');await h.user('tech2','a','member','employee');await h.user('depo','a','member','employee');await h.user('rival','b','owner','owner');
sql.prepare("UPDATE organization_member_access SET department='Satın alma' WHERE user_id='depo'").run();
let n=0;const rid=()=>`req-zincir-${++n}`;
const call=async(route,user,path,method='GET',body,org='a',params)=>{const r=await route[method](req(user,path,method,body,org),params);const type=r.headers.get('content-type')||'';return {status:r.status,...(type.includes('json')?await r.json():{text:await r.text()})};};
const act=(user,body,org)=>call(api.jobs,user,'/api/service/jobs','POST',body,org);
const create=(body,user='boss',org='a')=>act(user,{action:'create',...body},org);
const row=(id)=>({...sql.prepare('SELECT s.*,w.order_number,w.customer_name,w.location FROM service_jobs s JOIN work_orders w ON w.id=s.id WHERE s.id=?').get(id)});
const notes=(user,job)=>sql.prepare('SELECT title FROM notifications WHERE user_id=? AND entity_id=? ORDER BY rowid').all(user,job).map(r=>r.title);
const line=(quantity,unitCents)=>[{kind:'item',label:'Kompresör',quantity,unitCents}];
const customer=async(token,method='GET',body)=>{const r=await api.approval[method](new Request('https://test.local/x',{method,headers:{Authorization:'Bearer '+token,Origin:'https://test.local','Content-Type':'application/json'},body:body&&JSON.stringify(body)}));return {status:r.status,...await r.json()};};
const quoteAndShare=async(id,extra)=>{const q=await act('boss',{action:'quote-revise',id,version:row(id).version,lines:line(1,1_000_000),reason:'Yeni teklif',...extra});assert.equal(q.status,200,q.error);const s=await act('boss',{action:'share',id,version:row(id).version,purpose:'quote'});assert.equal(s.status,200,s.error);return s.path.split('token=')[1];};
const YEAR=api.tr.todayTr().slice(0,4),addDays=(d)=>new Date(Date.parse(api.tr.todayTr()+'T00:00:00Z')+d*864e5).toISOString().slice(0,10);

await test('iş numarası sıralıdır; eşzamanlı talepler aynı numarayı almaz, çift gönderim numara harcamaz, firmalar ayrı sayar',async()=>{
  const made=await Promise.all(['A','B','C','D'].map(title=>create({title})));
  assert.deepEqual(made.map(m=>row(m.id).order_number).sort(),[1,2,3,4].map(i=>`İŞ-${YEAR}-000${i}`));
  const again=await create({title:'A'});assert.equal(again.duplicate,true);
  assert.equal(row((await create({title:'E'})).id).order_number,`İŞ-${YEAR}-0005`);
  sql.prepare("INSERT INTO work_orders(id,organization_id,order_number,title) VALUES('eski','b',?,'Eski kayıt')").run(`İŞ-${YEAR}-0041`);
  assert.equal(row((await create({title:'A'},'rival','b')).id).order_number,`İŞ-${YEAR}-0042`,'sayaç var olan numaradan devam eder');
});

await test('iş müşteri kaydına bağlanır: seçim, ad eşleşmesi, yeni kart; başka firmanın müşterisi reddedilir',async()=>{
  const c=await call(api.customers,'boss','/api/customers','POST',{name:'Karşıyaka Diş Kliniği',phone:'0532 111 22 33',email:'k@ornek.test',address:'Karşıyaka',taxNumber:'1234567890',taxOffice:'Karşıyaka'});
  const other=await call(api.customers,'rival','/api/customers','POST',{name:'Gizli Müşteri'},'b');
  assert.equal((await call(api.customers,'boss','/api/customers','POST',{name:'x',taxNumber:'12'})).status,400);
  const byId=row((await create({title:'M1',customerId:c.id})).id);assert.equal(byId.customer_id,c.id);assert.equal(byId.customer_name,'Karşıyaka Diş Kliniği');assert.equal(byId.location,'Karşıyaka');
  assert.equal(row((await create({title:'M2',customerName:'Karşıyaka Diş Kliniği'})).id).customer_id,c.id);
  assert.equal((await create({title:'M3',customerId:other.id})).status,400);
  const fresh=row((await create({title:'M4',customerName:'Yeni Kafe',newCustomer:true,customerPhone:'0555 000 11 22',priority:'critical',channel:'whatsapp'})).id);
  assert.equal(sql.prepare('SELECT phone FROM customers WHERE id=?').get(fresh.customer_id).phone,'0555 000 11 22');assert.equal(fresh.channel,'whatsapp');
  assert.equal(row((await create({title:'M5',customerName:'Kart istenmeyen'})).id).customer_id,null);
  const list=await call(api.jobs,'boss','/api/service/jobs');assert.equal(list.jobs.find(j=>j.id===byId.id).customer_phone,'0532 111 22 33');
  assert.equal(api.phone.internationalPhone('0532 111 22 33'),'905321112233');assert.equal(api.phone.internationalPhone('+49 30 1234567'),'49301234567');assert.equal(api.phone.internationalPhone('123'),null);
});

await test('KDV seçimi zorunlu: 10.000 + KDV müşteride 12.000 görünür, tahsil edilir ve faturada 2.000 KDV yazar',async()=>{
  const c=sql.prepare("SELECT id FROM customers WHERE name='Karşıyaka Diş Kliniği'").get().id;
  const {id}=await create({title:'KDV işi',customerId:c});
  for(const wrong of [{},{vatMode:'exclusive'},{vatRate:20},{vatMode:'exclusive',vatRate:18},{vatMode:'belirsiz',vatRate:20}])assert.equal((await act('boss',{action:'quote-revise',id,version:1,lines:line(1,1_000_000),...wrong})).status,400);
  assert.equal((await act('boss',{action:'quote-revise',id,version:1,lines:line(1,1_000_000),vatMode:'exclusive',vatRate:20,validUntil:addDays(-1)})).status,400);
  const token=await quoteAndShare(id,{vatMode:'exclusive',vatRate:20,validUntil:addDays(10)});
  assert.equal(row(id).quote_cents,1_200_000);
  const seen=await customer(token);assert.deepEqual([seen.quote,seen.net,seen.vat,seen.vatRate,seen.vatMode,seen.validUntil],[12000,10000,2000,20,'exclusive',addDays(10)]);
  const ok=await customer(token,'POST',{name:'Müşteri',consent:true});assert.equal(ok.status,200);
  // Onayla birlikte müşteri takip bağlantısı alır; firmanın sonradan ürettiği bağlantı onu bozmaz.
  const code=ok.trackingPath.split('kod=')[1];
  const track=async(value)=>{const r=await api.tracking.GET(new Request('https://test.local/api/service/tracking?code='+value));return {...await r.json(),status:r.status};};
  assert.equal((await track(code)).totalCents,1_200_000);
  assert.equal((await call(api.tracking,'boss','/api/service/tracking','POST',{jobId:id})).status,200);assert.equal((await track(code)).status,200);
  assert.equal(sql.prepare('SELECT count(*) n FROM service_customer_links WHERE code_hash=?').get(code).n,0,'kodun kendisi saklanmaz');
  sql.prepare("UPDATE service_jobs SET stage='accepted',paid_cents=200000 WHERE id=?").run(id);
  const xml=(await call(api.invoice,'boss',`/api/service/invoice?id=${id}&vat=10&vatMode=exclusive`)).text;
  assert.match(xml,/<cbc:TaxableAmount currencyID="TRY">10000\.00</);assert.match(xml,/<cbc:TaxAmount currencyID="TRY">2000\.00</);assert.match(xml,/<cbc:TaxInclusiveAmount currencyID="TRY">12000\.00</);assert.match(xml,/<cbc:PayableAmount currencyID="TRY">10000\.00</);
  assert.match(xml,/1234567890/);assert.match(xml,/KDV hariç verildi/);assert.match(xml,/<cbc:Name>Kompresör</);
});

await test('fatura satırları matraha kuruşu kuruşuna eşit; KDV hariç teklif geri hesapta kaymaz',async()=>{
  for(const [mode,rate,prices] of [['inclusive',20,[333,333,333]],['exclusive',10,[12345,1,999]],['exclusive',1,[49,50,51]],['inclusive',1,[1,1,1]]]){
    const {id}=await create({title:`Yuvarlama ${mode}${rate}`});
    assert.equal((await act('boss',{action:'quote-revise',id,version:1,vatMode:mode,vatRate:rate,lines:prices.map((unitCents,i)=>({kind:'item',label:'k'+i,quantity:3,unitCents}))})).status,200);
    const v={...sql.prepare('SELECT * FROM service_quote_versions WHERE job_id=?').get(id)};assert.equal(v.net_cents+v.vat_cents,v.total_cents);
    sql.prepare("UPDATE service_jobs SET stage='accepted' WHERE id=?").run(id);
    const xml=(await call(api.invoice,'boss',`/api/service/invoice?id=${id}`)).text;
    const amounts=(tag)=>[...xml.matchAll(new RegExp(`<cbc:${tag} currencyID="TRY">([\\d.]+)<`,'g'))].map(m=>Math.round(Number(m[1])*100));
    const [total,...rows]=amounts('LineExtensionAmount');assert.equal(total,v.net_cents);assert.equal(rows.reduce((a,b)=>a+b,0),total);assert.equal(amounts('TaxInclusiveAmount')[0],v.total_cents);
  }
});

await test('KDV seçimsiz eski teklif müşteriye gönderilemez; süresi geçen teklif onaylanamaz',async()=>{
  const {id}=await create({title:'Eski teklif'});
  assert.equal((await act('boss',{action:'update',id,version:1,stage:'quoted',quote:500})).status,200);
  assert.match((await act('boss',{action:'share',id,version:2,purpose:'quote'})).error,/KDV/);
  const token=await quoteAndShare(id,{vatMode:'inclusive',vatRate:20,validUntil:addDays(1)});
  sql.prepare('UPDATE service_jobs SET quote_valid_until=? WHERE id=?').run(addDays(-1),id);
  assert.equal((await customer(token)).expired,true);
  assert.equal((await customer(token,'POST',{name:'M',consent:true})).status,410);assert.equal(row(id).stage,'quoted');
});

await test('ret gerekçesi işte durur, yanıtlanan bağlantı tarihini söyler, onayda gerekçe kalkar',async()=>{
  const {id}=await create({title:'Ret işi'});const token=await quoteAndShare(id,{vatMode:'inclusive',vatRate:20});
  assert.equal((await customer(token,'POST',{action:'reject',name:'Ayşe',reason:'Fiyat yüksek'})).status,200);
  assert.equal(row(id).reject_reason,'Fiyat yüksek');assert.equal(row(id).rejected_by,'Ayşe');
  assert.match((await customer(token)).error,/ret yanıtı verildi/);
  const next=await quoteAndShare(id,{vatMode:'inclusive',vatRate:20});
  const twice=await Promise.all([1,2].map(()=>customer(next,'POST',{name:'Ayşe',consent:true})));assert.deepEqual(twice.map(r=>r.status),[200,200]);
  assert.equal(row(id).reject_reason,null);assert.equal(sql.prepare('SELECT count(*) n FROM service_customer_links WHERE job_id=?').get(id).n,1);
  assert.equal(notes('boss',id).filter(t=>t.startsWith('Teklif onaylandı')).length,1);
});

await test('atama, tarih değişikliği, devir ve iptal yalnız ilgili kişiye bildirilir',async()=>{
  const {id}=await create({title:'Bildirim işi',assignedUserId:'tech',scheduledDate:addDays(1)});
  assert.deepEqual(notes('tech',id),['Size iş atandı: Bildirim işi']);assert.deepEqual(notes('boss',id),[]);
  const plan=(body)=>act('boss',{action:'schedule',id,version:row(id).version,...body});
  assert.equal((await plan({scheduledDate:addDays(2)})).status,200);assert.equal((await plan({scheduledDate:addDays(2)})).status,200);
  assert.deepEqual(notes('tech',id).slice(1),['İş tarihi değişti: Bildirim işi'],'değişmeyen plan bildirim üretmez');
  const race=await Promise.all([1,2].map(()=>act('boss',{action:'schedule',id,version:row(id).version,scheduledDate:addDays(3),assignedUserId:'tech2'})));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(notes('tech2',id),['Size iş atandı: Bildirim işi']);assert.equal(notes('tech',id).at(-1),'İş başka bir çalışana aktarıldı: Bildirim işi');
  assert.equal((await act('boss',{action:'update',id,version:row(id).version,stage:'cancelled'})).status,200);
  assert.equal(notes('tech2',id).at(-1),'İş iptal edildi: Bildirim işi');assert.equal(sql.prepare("SELECT count(*) n FROM notifications WHERE user_id='rival' AND entity_id=?").get(id).n,0);
});

await test('bakım planı vadesinde bir kez iş açar; iş bitince plan bir kez ilerler; iptalde dönem atlanır',async()=>{
  const c=sql.prepare("SELECT id FROM customers WHERE name='Karşıyaka Diş Kliniği'").get().id;
  const bad=sql.prepare("SELECT id FROM customers WHERE organization_id='b'").get().id;
  assert.equal((await call(api.assets,'boss','/api/assets','POST',{name:'X',customerId:bad})).status,404);
  const asset=await call(api.assets,'boss','/api/assets','POST',{name:'24.000 BTU klima',customerId:c,location:'2. kat'});
  assert.equal((await call(api.maintenance,'boss','/api/maintenance','POST',{assetId:asset.id,title:'B',assignedUserId:'rival'})).status,404);
  const plan=await call(api.maintenance,'boss','/api/maintenance','POST',{assetId:asset.id,title:'Aylık bakım',frequencyType:'month',frequencyValue:1,nextDueDate:addDays(-3),assignedUserId:'tech',leadDays:5});
  await call(api.maintenance,'boss','/api/maintenance','POST',{assetId:asset.id,title:'Uzak bakım',nextDueDate:addDays(20),leadDays:5});
  const opened=await Promise.all([1,2,3].map(()=>api.planLib.openDueMaintenanceJobs('a')));
  assert.equal(opened.reduce((a,b)=>a+b,0),1);assert.equal(await api.planLib.openDueMaintenanceJobs('a'),0);
  assert.equal(await api.planLib.openDueMaintenanceJobs('b'),0);
  const links=sql.prepare('SELECT job_id FROM maintenance_jobs WHERE plan_id=?').all(plan.id);assert.equal(links.length,1);
  const id=links[0].job_id,job=row(id);assert.equal(job.customer_id,c);assert.equal(job.assigned_user_id,'tech');assert.equal(job.maintenance_due,addDays(-3));assert.match(job.order_number,/^İŞ-\d{4}-\d{4}$/);
  assert.deepEqual(notes('tech',id),['Bakım işi size atandı: Aylık bakım']);
  assert.equal((await call(api.plan,'boss','/x','PUT',{action:'complete'},'a',ctx(plan.id))).status,409,'açık iş varken plan elle kapatılmaz');
  const due=()=>sql.prepare('SELECT next_due_date,last_completed_at FROM maintenance_plans WHERE id=?').get(plan.id);
  sql.prepare("UPDATE service_jobs SET stage='in_progress' WHERE id=?").run(id);
  const finish=()=>act('tech',{action:'update',id,version:row(id).version,stage:'completed',outcome:'Filtre temizlendi'});
  assert.equal((await finish()).status,200);const first=due();assert.equal(first.last_completed_at,api.tr.todayTr());assert.equal(first.next_due_date,api.planLib.nextMaintenanceDate(api.tr.todayTr(),'month',1));
  assert.equal((await act('boss',{action:'update',id,version:row(id).version,stage:'in_progress'})).status,200);assert.equal((await finish()).status,200);
  assert.deepEqual({...due()},{...first},'ikinci tamamlama planı ikinci kez ilerletmez');
  sql.prepare('UPDATE maintenance_plans SET next_due_date=? WHERE id=?').run(addDays(-100),plan.id);
  assert.equal(await api.planLib.openDueMaintenanceJobs('a'),1);const skipped=sql.prepare('SELECT job_id FROM maintenance_jobs WHERE plan_id=? AND due_date=?').get(plan.id,addDays(-100)).job_id;
  assert.equal((await act('boss',{action:'update',id:skipped,version:1,stage:'cancelled'})).status,200);
  assert.ok(due().next_due_date>api.tr.todayTr());assert.equal(due().last_completed_at,first.last_completed_at);
  assert.equal(api.planLib.nextMaintenanceDate('2026-01-31','month',1),'2026-02-28');assert.equal(api.planLib.nextMaintenanceDate('2028-02-29','year',1),'2029-02-28');assert.equal(api.planLib.nextMaintenanceDate('2026-12-27','week',2),'2027-01-10');
});

await test('QR: teknisyen kısıtlı ekipman bilgisini ve yalnız kendi işini görür; başka firma göremez',async()=>{
  const asset=sql.prepare("SELECT id FROM assets WHERE name='24.000 BTU klima'").get().id;
  const seen=await call(api.jobs,'tech2','/api/service/jobs?asset='+asset);assert.equal(seen.qrAsset.name,'24.000 BTU klima');assert.equal(seen.qrAsset.customer_name,'Karşıyaka Diş Kliniği');assert.equal(seen.qrAsset.notes,undefined);
  assert.ok(seen.jobs.every(j=>j.assigned_user_id==='tech2'));assert.equal((await call(api.jobs,'rival','/api/service/jobs?asset='+asset,'GET',undefined,'b')).qrAsset,null);
});

await test('saha ekibi süzgeci: ofis ve depo çalışanı listelenmez; yönetici seçimi önceliklidir',async()=>{
  const field=async()=>(await call(api.jobs,'boss','/api/service/jobs')).members.filter(m=>m.field).map(m=>m.id).sort();
  assert.deepEqual(await field(),['tech','tech2']);
  assert.equal((await call(api.userRoute,'tech','/x','PATCH',{action:'field-staff',field:true},'a',ctx('boss'))).status,403);
  assert.equal((await call(api.userRoute,'boss','/x','PATCH',{action:'field-staff',field:true},'a',ctx('boss'))).status,200);assert.deepEqual(await field(),['boss','tech','tech2']);
  assert.equal((await call(api.userRoute,'boss','/x','PATCH',{action:'field-staff',field:true},'a',ctx('rival'))).status,404);
});

await test('depo birimi stok yönetir; ondalık miktar birime göre kabul edilir ve kayan nokta artığı birikmez',async()=>{
  const parts=(user,body)=>call(api.parts,user,'/api/service/parts','POST',{requestId:rid(),...body});
  assert.equal((await call(api.parts,'depo','/api/service/parts')).status,200);assert.equal((await call(api.parts,'tech','/api/service/parts')).status,403);
  const gas=await parts('depo',{action:'part-create',code:'R32',name:'R32 gaz',unitCostCents:10_000,unit:'kg'});assert.equal(gas.status,201);
  const filter=await parts('depo',{action:'part-create',code:'FLT',name:'Filtre',unitCostCents:500});
  assert.equal((await parts('depo',{action:'part-create',code:'Z',name:'Z',unitCostCents:1,unit:'varil'})).status,400);
  for(const quantity of ['2,5',0.1,0.2])assert.equal((await parts('depo',{action:'part-receive',partId:gas.id,quantity})).status,200);
  const stock=(id)=>sql.prepare('SELECT on_hand FROM service_parts WHERE id=?').get(id).on_hand;assert.equal(stock(gas.id),2.8);
  for(const quantity of [0,-1,'1,2345',10001,'abc'])assert.equal((await parts('depo',{action:'part-receive',partId:gas.id,quantity})).status,400,String(quantity));
  assert.equal((await parts('depo',{action:'part-receive',partId:filter.id,quantity:1.5})).status,400);
  assert.equal((await parts('depo',{action:'part-update',partId:gas.id,name:'R32',unitCostCents:10000,salePriceCents:0,criticalLevel:'0,5',unit:'adet'})).status,409);
  const {id}=await create({title:'Gaz dolumu',assignedUserId:'tech'});sql.prepare("UPDATE service_jobs SET stage='in_progress',quote_cents=100000 WHERE id=?").run(id);
  const reserve=(user,quantity=0.3)=>parts(user,{action:'part-reserve',jobId:id,partId:gas.id,quantity});
  assert.equal((await reserve('tech')).status,403,'firma izin vermediyse teknisyen ayıramaz');assert.equal((await reserve('depo')).status,404,'depo yetkisi iş yetkisi vermez');
  assert.equal((await call(api.flow,'tech','/x','POST',{action:'settings',staffPayments:true,staffReserve:true})).status,403);
  assert.equal((await call(api.flow,'boss','/x','POST',{action:'settings',staffPayments:true,staffReserve:true})).status,200);
  assert.equal((await reserve('tech')).status,200);assert.equal((await reserve('tech2')).status,404);assert.equal(stock(gas.id),2.5);
  assert.equal((await parts('tech',{action:'part-consume',jobId:id,partId:gas.id,quantity:'0,3'})).status,200);assert.equal(row(id).parts_cents,3000);
  const view=await call(api.parts,'tech','/api/service/parts?jobId='+id);assert.equal(view.mayReserve,true);assert.ok(view.stock.every(p=>p.unit_cost_cents===undefined));
  // Tahsilat: yalnız kendi işinde ve yalnız ekleme.
  const pay=(user,body)=>call(api.payments,user,'/api/service/payments','POST',{jobId:id,version:row(id).version,requestId:rid(),method:'nakit',amountCents:40000,...body});
  assert.equal((await pay('tech2',{action:'payment-add'})).status,404);assert.equal((await pay('tech',{action:'payment-add'})).status,200);
  assert.equal((await pay('tech',{action:'payment-refund',reason:'x'})).status,403);assert.equal((await pay('tech',{action:'payment-add',amountCents:70000})).status,400);
  assert.equal(row(id).paid_cents,40000);
});

await test('kasa günü Türkiye saatine göredir: gece yarısından sonraki tahsilat doğru güne yazılır',async()=>{
  const id=sql.prepare("SELECT id FROM work_orders WHERE title='Gaz dolumu'").get().id;
  sql.prepare("INSERT INTO service_payments(id,organization_id,job_id,kind,amount_cents,method,request_id,actor_id,created_at) VALUES('gece','a',?,'payment',1500,'kart','gece-1','boss','2026-03-09 21:30:00')").run(id);
  const day=async(d)=>(await call(api.cash,'boss',`/api/service/cash?donem=ozel&baslangic=${d}&bitis=${d}`)).collectedCents;
  assert.equal(await day('2026-03-10'),1500);assert.equal(await day('2026-03-09'),0);
});
