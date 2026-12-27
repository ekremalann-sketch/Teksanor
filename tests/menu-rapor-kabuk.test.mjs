// Tek menü kaynağı, kabuk ucu, servis raporu, müşteri kartı ve eski veri tabanından yükseltme (gerçek rotalar, sentetik veri).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {createHarness} from './helpers/harness.mjs';
const h=await createHarness('menu-rapor',{nav:'./lib/navigation.ts',rules:'./lib/access-rules.ts',shell:'./app/api/shell/route.ts',report:'./app/api/service/report/route.ts',form:'./app/api/service/form/route.ts',customer:'./app/api/customers/[id]/route.ts',export:'./lib/hakedis-export.ts',calc:'./lib/hakedis-calc.ts',links:'./lib/service-ui.ts'});
const {sql,api,req,ctx}=h;
for(const [id,role,profile] of [['boss','owner','owner'],['mgr','member','manager'],['fin','member','finance'],['tech','member','employee'],['ik','member','hr']])await h.user(id,'a',role,profile);await h.user('rival','b','owner','owner');
const hrefs=(profile,extra={})=>api.nav.navigationFor({profile,viewModules:api.rules.accessRules[profile].view,canManage:['owner','company_admin'].includes(profile),platformAdmin:false,...extra}).flatMap(g=>g.items.map(i=>i.href));
const get=async(route,user,path,org='a',params)=>{const r=await route.GET(req(user,path,'GET',undefined,org),params);return {status:r.status,...await r.json()};};

test('menü role göre süzülür: kimse yetkisi olmayan ekranın bağlantısını görmez',()=>{
  const tech=hrefs('employee');assert.ok(tech.includes('/servis')&&tech.includes('/hesap-guvenligi'));
  for(const no of ['/hakedis','/muhasebe','/servis/kasa','/servis/stok','/servis/akis','/servis/sablonlar','/kullanicilar','/veri-yonetimi','/panel#panel=reports'])assert.ok(!tech.includes(no),no);
  assert.ok(hrefs('employee',{department:'Satın alma ve depo'}).includes('/servis/stok'));
  const fin=hrefs('finance');for(const yes of ['/muhasebe','/hakedis','/servis/kasa','/panel#panel=reports'])assert.ok(fin.includes(yes),yes);
  for(const no of ['/servis','/servis/plan','/servis/stok','/kullanicilar'])assert.ok(!fin.includes(no),no);
  const mgr=hrefs('manager');assert.ok(!mgr.includes('/hakedis')&&!mgr.includes('/muhasebe')&&mgr.includes('/servis/kasa'));
  assert.ok(!hrefs('hr').includes('/panel#panel=reports'));
  assert.ok(!hrefs('owner',{viewAs:true}).includes('/kullanicilar'));
  for(const p of Object.keys(api.rules.accessRules)){const list=hrefs(p);assert.equal(new Set(list).size,list.length,`${p}: aynı bağlantı iki kez`);}
  assert.equal(api.nav.homeHref({profile:'finance'}),'/muhasebe');assert.equal(api.nav.homeHref({profile:'owner'}),'/panel');
});
test('kabuk ucu kendi firmasının bilgisini verir; oturumsuz istek 401',async()=>{
  const s=await get(api.shell,'fin','/api/shell');assert.equal(s.access.profile,'finance');assert.equal(s.home,'/muhasebe');assert.equal(s.canManage,false);assert.equal(s.organization.id,'a');
  assert.equal((await api.shell.GET(new Request('https://test.local/api/shell'))).status,401);
});

const now=`datetime('now')`;
sql.prepare("INSERT INTO customers(id,organization_id,name) VALUES('c1','a','Klinik')").run();sql.prepare("INSERT INTO customers(id,organization_id,name) VALUES('c2','b','Gizli')").run();
const job=(id,org,stage,quote,paid,who,extra='')=>{sql.exec(`INSERT INTO work_orders(id,organization_id,order_number,title) VALUES('${id}','${org}','${id}','${id}')`);sql.exec(`INSERT INTO service_jobs(id,organization_id,stage,quote_cents,paid_cents,assigned_user_id,customer_id,completed_at,labor_cents) VALUES('${id}','${org}','${stage}',${quote},${paid},'${who}','${org==='a'?'c1':'c2'}',${stage==='in_progress'?'NULL':now},7777)`);if(extra)sql.exec(extra);};
job('j1','a','accepted',100000,40000,'tech',`INSERT INTO service_approvals(id,organization_id,job_id,token_hash,purpose,job_version,expires_at,approved_at,created_by) VALUES('ap1','a','j1','h1','completion',1,${now},datetime('now','-45 days'),'boss')`);
job('j2','a','collected',50000,50000,'tech');job('j3','a','in_progress',0,0,'tech');job('j4','a','collected',1000,1000,'tech');sql.exec("UPDATE service_jobs SET previous_job_id='j2' WHERE id='j4'");job('x1','b','accepted',999900,0,'rival');
for(const [id,kind,amount,j,org] of [['p1','payment',90000,'j1','a'],['p2','refund',5000,'j1','a'],['p3','payment',777700,'x1','b']])sql.prepare("INSERT INTO service_payments(id,organization_id,job_id,kind,amount_cents,method,request_id,actor_id) VALUES(?,?,?,?,?,'nakit',?,'boss')").run(id,org,j,kind,amount,id);
for(const [j,rev,total] of [['j1',1,90000],['j1',2,100000],['j2',1,50000]])sql.prepare("INSERT INTO service_quote_versions(organization_id,job_id,job_version,revision,lines,total_cents,reason,actor_id) VALUES('a',?,?,?,'[]',?,'','boss')").run(j,rev,rev,total);
sql.exec(`INSERT INTO service_approvals(id,organization_id,job_id,token_hash,purpose,job_version,expires_at,approved_at,created_by) VALUES('ap2','a','j1','h2','quote',1,${now},${now},'boss')`);
sql.exec("INSERT INTO service_expenses(id,organization_id,spent_on,description,amount_cents,method,request_id,actor_id) VALUES('e1','a',date('now','+3 hours'),'Yakıt',12000,'nakit','e1','boss')");
test('servis raporu gerçek kayıtlardan hesaplanır, iki firmanın tutarı karışmaz, saha ve İK göremez',async()=>{
  const r=await get(api.report,'fin','/api/service/report?donem=gun');assert.equal(r.status,200,r.error);
  assert.deepEqual([r.money.serviceCents,r.money.expenseCents,r.money.netCents],[85000,12000,73000]);
  assert.deepEqual([r.jobs.completed,r.jobs.firstTime,r.jobs.open],[3,2,1],'tekrar servisi açılan iş ilk seferde çözülmüş sayılmaz');
  assert.deepEqual([r.quotes.sent,r.quotes.accepted,r.quotes.totalCents],[2,1,150000],'revizyonlar ayrı teklif sayılmaz');
  assert.deepEqual(r.aging.map(a=>[a.bucket,a.cents,a.n]),[['g60',60000,1]]);assert.deepEqual(r.people.map(p=>[p.name,p.completed]),[['tech',3]]);
  assert.equal((await get(api.report,'tech','/api/service/report')).status,403);assert.equal((await get(api.report,'ik','/api/service/report')).status,403);
  assert.equal((await get(api.report,'boss','/api/service/report?donem=ozel&baslangic=2020-01-01&bitis=2026-01-01')).status,400);
});
test('servis formu yalnız sorumluya ve yöneticiye açılır, iç maliyet taşımaz; müşteri kartı kendi işlerini gösterir',async()=>{
  const f=await get(api.form,'tech','/api/service/form?id=j1');assert.equal(f.status,200);assert.ok(!JSON.stringify(f).includes('7777'));
  assert.equal((await get(api.form,'rival','/api/service/form?id=j1','b')).status,404);assert.equal((await get(api.form,'fin','/api/service/form?id=j1')).status,403);
  const c=await get(api.customer,'mgr','/api/customers/c1','a',ctx('c1'));assert.deepEqual(c.jobs.map(j=>j.id).sort(),['j1','j2','j3','j4']);assert.equal(c.jobs.find(j=>j.id==='j3').stage_label,'Sahada');
  assert.equal((await get(api.customer,'mgr','/api/customers/c2','a',ctx('c2'))).status,404);
});
test('paylaşım bağlantısı müşterinin numarasına ve e-postasına gider',()=>{
  const s=api.links.shareLinks('https://x','Firma','İş','quote',{phone:'0532 111 22 33',email:'a@b.test'});assert.match(s.whatsapp,/^https:\/\/wa\.me\/905321112233\?text=/);assert.match(s.email,/^mailto:a@b\.test\?subject=/);
  assert.match(api.links.shareLinks('https://x','Firma','İş','quote').whatsapp,/^https:\/\/wa\.me\/\?text=/);
});
test('hak ediş Excel tutarları formüldür ve kayıtlı sonuç hesapla aynıdır; reddeden kişi onaylayan görünmez',async()=>{
  const {calculateHakedis,documentSigners}=api.calc;const {default:ExcelJS}=await import('exceljs');
  const m=[{boq_item_id:'1',poz_no:'1',description:'=1+1',unit:'m2',contract_qty_milli:100000,prev_qty_milli:20000,current_qty_milli:33333,cumulative_qty_milli:53333,unit_price_cents:12345,prev_amount_cents:246900,current_amount_cents:411496,cumulative_amount_cents:658396}];
  const totals=calculateHakedis({contractAmountCents:1234500,lines:[{boqItemId:'1',prevQtyMilli:20000,currentQtyMilli:33333,unitPriceCents:12345,prevAmountCentsOverride:246900}],priceDiffCents:1000,advanceDeductionCents:5000,retentionBps:500,penaltyDeductionCents:100,stampRateMpct:948,withholdingRateMpct:5000,vatRate:20,tevkifatNum:4});
  const report={hakedis_no:2,period_start:'2026-12-01',period_end:'2026-12-31',status:'reddedildi',prepared_by:'a',submitted_by:'a',prepared_by_name:'Hazırlayan',submitted_by_name:'Hazırlayan',decided_by_name:'Reddeden',tax_source:null,notes:null};
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(Buffer.from(await api.export.buildHakedisWorkbook({report,contract:{contract_no:'S1',title:'İş',employer_name:'X',currency:'TRY',contract_amount_cents:1234500},measurements:m,totals,branding:{}})));
  const icmal=wb.getWorksheet('İcmal');const row=(n)=>icmal.getRow(4+n);
  assert.equal(row(16).getCell(4).value.formula,'D10+D13+D19');assert.equal(Math.round(row(16).getCell(4).result*100),totals.netPayableCents);
  assert.equal(Math.round(row(12).getCell(4).result*100),-totals.stampTaxCents);assert.equal(row(13).getCell(3).value,0.05);
  assert.ok(wb.getWorksheet('Metraj').getRow(3).getCell(6).value.formula.startsWith('ROUND('));
  assert.deepEqual(documentSigners(report,{}),{prepared:'Hazırlayan',checked:'',approved:''});
});
test('eski kurulum: eksik sütun ve tablolar ilk açılışta eklenir, var olan kayıt korunur',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'tk-')),file=join(dir,'eski.sqlite');
  try{
    const first=await createHarness('yukseltme-1',{},{file});await first.user('boss','a','owner','owner');
    first.sql.exec("INSERT INTO work_orders(id,organization_id,order_number,title) VALUES('w','a','SRV-1','Eski iş');INSERT INTO service_jobs(id,organization_id,quote_cents) VALUES('w','a',5000)");
    for(const c of ['customer_id','vat_mode','vat_rate','reject_reason'])first.sql.exec(`ALTER TABLE service_jobs DROP COLUMN ${c}`);
    first.sql.exec("ALTER TABLE service_parts DROP COLUMN unit;DROP TABLE service_counters;DROP TABLE maintenance_jobs;UPDATE app_metadata SET value='2026-12-27-v1' WHERE key='acceptance_package'");first.sql.close();
    const second=await createHarness('yukseltme-2',{},{file});
    const cols=second.sql.prepare('PRAGMA table_info(service_jobs)').all().map(c=>c.name);for(const c of ['customer_id','vat_mode','vat_rate','reject_reason'])assert.ok(cols.includes(c),c);
    assert.equal(second.sql.prepare("SELECT quote_cents q FROM service_jobs WHERE id='w'").get().q,5000);assert.equal(second.sql.prepare('SELECT count(*) n FROM service_counters').get().n,0);second.sql.close();
    const plain=new DatabaseSync(file);const {readFileSync}=await import('node:fs');for(let i=0;i<2;i++)plain.exec(readFileSync('db/migrations/20261227_kabul_duzeltmeleri.sql','utf8'));plain.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
