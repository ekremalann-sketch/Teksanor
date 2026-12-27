import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
const sql=new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
function statement(query,values=[]){return {query,values,bind(...v){return statement(query,v)},async first(){return sql.prepare(query).get(...values)??null},async all(){return {results:sql.prepare(query).all(...values)}},async run(){const r=sql.prepare(query).run(...values);return {success:true,meta:{changes:Number(r.changes)}}}};}
const db={prepare:statement,async exec(q){sql.exec(q)},async batch(statements){sql.exec('BEGIN');try{const out=statements.map(s=>{const stmt=sql.prepare(s.query);return stmt.columns().length?{results:stmt.all(...s.values),success:true}:{success:true,meta:{changes:Number(stmt.run(...s.values).changes)}}});sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
globalThis.__teksanorTestEnv={DB:db,UPLOADS:{head:async()=>null}};
await mkdir('tests/.tmp',{recursive:true});
await build({stdin:{contents:`export * as units from './app/api/department-workflows/route.ts'; export * as unitLogic from './lib/department-workflows.ts'; export * as tasksApi from './app/api/tasks/route.ts'; export * as taskById from './app/api/tasks/[id]/route.ts'; export * as auth from './lib/auth.ts'; export * as database from './lib/db.ts'; export * as tenancy from './lib/tenancy.ts'; export * as access from './lib/access.ts'; export * as jobs from './app/api/service/jobs/route.ts';export * as approval from './app/api/service/approval/route.ts';export * as chat from './app/api/agents/chat/route.ts';export * as dashboard from './app/api/dashboard/route.ts';export * as workorder from './app/api/work-orders/[id]/route.ts';export * as payments from './app/api/payments/route.ts';export * as mfa from './lib/mfa.ts';export * as recovery from './app/api/auth/recovery/route.ts';export * as account from './lib/account-tokens.ts';export * as health from './app/api/health/route.ts';`,resolveDir:process.cwd()},outfile:'tests/.tmp/integration.mjs',bundle:true,platform:'node',format:'esm',define:{__TEKSANOR_COMMIT__:'"test-sha"'},plugins:[{name:'runtime',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'runtime',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const env=globalThis.__teksanorTestEnv'}));b.onResolve({filter:/^next\/server$/},()=>({path:'response',namespace:'response'}));b.onLoad({filter:/.*/,namespace:'response'},()=>({contents:'export class NextResponse extends Response {static json(data,init){return Response.json(data,init)}}'}));}}]});
const api=await import('./.tmp/integration.mjs');
await api.database.ensureSchema();
for(const id of ['boss','employee','finance','outsider']){
 const p=await api.auth.hashPassword('Test-password-123!');
 sql.prepare('INSERT INTO users(id,username,email,full_name,password_hash,password_salt,role) VALUES(?,?,?,?,?,?,?)').run(id,id,id+'@example.test',id,p.hash,p.salt,'user');
}
for(const id of ['a','b'])sql.prepare('INSERT INTO organizations(id,name,slug) VALUES(?,?,?)').run(id,id,id);
for(const [id,org,role,profile] of [['boss','a','owner','owner'],['employee','a','member','employee'],['finance','a','member','finance'],['outsider','b','owner','owner']]){
 sql.prepare('INSERT INTO organization_members(organization_id,user_id,role) VALUES(?,?,?)').run(org,id,role);
 sql.prepare('INSERT INTO organization_member_access(organization_id,user_id,access_profile) VALUES(?,?,?)').run(org,id,profile);
}
sql.prepare("INSERT INTO user_security(user_id,mfa_enabled) VALUES('boss',1),('outsider',1)").run();
const tokens={};for(const id of ['boss','employee','finance','outsider'])tokens[id]=await api.auth.createSession(id);
function req(user,path,method='GET',body,org='a'){return new Request('https://test.local'+path,{method,headers:{Cookie:'teksanor_session='+tokens[user],'X-Organization-Id':org,'Content-Type':'application/json',Origin:'https://test.local'},body:body?JSON.stringify(body):undefined});}
async function json(response){return response.json()}
let job;
await test('schema initializes on a fresh database and includes project, service, MFA and access tables',()=>{for(const table of ['projects','service_jobs','user_security','organization_member_access'])assert.ok(sql.prepare("SELECT name FROM sqlite_master WHERE name=?").get(table));});
await test('cross-company organization selection never grants the foreign company',async()=>{const u=await api.auth.getCurrentUser(req('outsider','/api/work-orders'));const ctx=await api.tenancy.requireOrganization(req('outsider','/api/work-orders'),u);assert.equal(ctx.organization.id,'b');assert.ok(!ctx.organizations.some(o=>o.id==='a'));await assert.rejects(()=>api.tenancy.requireOrganization(req('outsider','/api/work-orders','POST',{}),u));});
await test('employee cannot call finance, HR or assistant APIs directly',async()=>{const u=await api.auth.getCurrentUser(req('employee','/api/agents/chat'));for(const path of ['treasury','payments','employees','agents/chat'])await assert.rejects(()=>api.tenancy.requireOrganization(req('employee','/api/'+path),u));});
await test('employee dashboard never returns financial summaries or other audit details',async()=>{sql.prepare("INSERT INTO organization_period_summaries(id,organization_id,period,total_debt) VALUES('sum','a','now',987654)").run();const d=await json(await api.dashboard.GET(req('employee','/api/dashboard')));assert.deepEqual(d.summaries,[]);assert.deepEqual(d.activity,[]);});
await test('service creation validates foreign assets and assigned users',async()=>{const r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'create',title:'x',assignedUserId:'outsider'}));assert.notEqual(r.status,201);});
await test('manager creates a service assigned to employee',async()=>{const r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'create',title:'Pompa bakımı',customerName:'Demo müşteri',assignedUserId:'employee'}));assert.equal(r.status,201);job=(await json(r)).id;});
await test('employee cannot create an arbitrary service',async()=>{assert.equal((await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'create',title:'Forbidden'}))).status,403)});
await test('employee list excludes private cost fields',async()=>{const d=await json(await api.jobs.GET(req('employee','/api/service/jobs')));assert.equal(d.jobs.length,1);assert.equal(d.jobs[0].labor_cents,undefined);});
await test('quote must be approved before work starts',async()=>{const r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:1,stage:'in_progress'}));assert.equal(r.status,400);});
await test('price is validated and stale version rejected',async()=>{let r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:1,stage:'quoted',quote:1000,vatMode:'inclusive',vatRate:20,labor:100,parts:200,travel:50}));assert.equal(r.status,200);r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:1,stage:'quoted'}));assert.equal(r.status,409);});
let approvalToken;
await test('onay link contains scoped quote but never internal costs',async()=>{const r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'share',id:job,version:2,purpose:'quote'}));assert.equal(r.status,200);approvalToken=new URLSearchParams((await json(r)).path.split('#')[1]).get('token');const d=await json(await api.approval.GET(new Request('https://test.local/api/service/approval',{headers:{Authorization:'Bearer '+approvalToken}})));assert.equal(d.quote,1000);assert.equal(d.labor_cents,undefined);});
await test('customer consent required; valid consent atomically advances stage',async()=>{const r=await api.approval.POST(new Request('https://test.local/api/service/approval',{method:'POST',headers:{Authorization:'Bearer '+approvalToken,Origin:'https://test.local','Content-Type':'application/json'},body:JSON.stringify({name:'Demo müşteri',consent:true})}));assert.equal(r.status,200);assert.equal(sql.prepare('SELECT stage FROM service_jobs WHERE id=?').get(job).stage,'quote_approved');});
await test('approved quote cannot be changed',async()=>{const r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:3,quote:2500}));assert.equal(r.status,400);});
await test('old work-order API cannot bypass service approvals',async()=>{const r=await api.workorder.PUT(req('boss','/api/work-orders/'+job,'PUT',{status:'completed'}),{params:Promise.resolve({id:job})});assert.equal(r.status,409)});
await test('assigned employee may record work without editing internal costs',async()=>{const r=await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'update',id:job,version:3,stage:'in_progress',outcome:'Pompa kontrol edildi.',labor:999999}));assert.equal(r.status,200);assert.equal(sql.prepare('SELECT labor_cents FROM service_jobs WHERE id=?').get(job).labor_cents,10000);});
await test('empty completion reports rejected',async()=>{const r=await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'update',id:job,version:4,stage:'completed',outcome:''}));assert.equal(r.status,400)});
await test('assistant without a model does not invent a reply or save a fake conversation',async()=>{const before=sql.prepare("SELECT COUNT(*) AS value FROM agent_chats WHERE agent_name='Yönetim'").get().value;const r=await api.chat.POST(req('boss','/api/agents/chat','POST',{agentName:'Yönetim',message:'Özet'}));assert.equal(r.status,503);const d=await json(r);assert.match(d.error,/bağlantısı etkin değil/);assert.equal(d.reply,undefined);const after=sql.prepare("SELECT COUNT(*) AS value FROM agent_chats WHERE agent_name='Yönetim'").get().value;assert.equal(after,before);});
await test('Turkish finance input preserves thousands and marks missing values',async()=>{const r=await api.payments.POST(req('boss','/api/payments','POST',{period:'Eylül 2026',ownerName:'Ekrem',bankName:'Test',accountName:'Kart',totalDebt:'1.000',paidAmount:'',monthlyPayment:''}));assert.equal(r.status,201);const row=sql.prepare("SELECT total_debt,paid_amount,missing_fields FROM payment_records WHERE bank_name='Test'").get();assert.equal(row.total_debt,1000);assert.equal(row.paid_amount,0);assert.deepEqual(JSON.parse(row.missing_fields).sort(),['interestDebt','interestRate','minimumPayment','monthlyPayment','nextInstallment','overdraftDebt','overdraftLimit','paidAmount','restructuring','totalLimit'].sort());});
await test('chat is isolated per user and permission scope',async()=>{const scope=api.access.accessRules.owner.view.slice().sort().join(',');sql.prepare("INSERT INTO agent_chats(id,organization_id,agent_name,user_id,role,content,access_scope) VALUES('secret','a','Yönetim','outsider','user','PRIVATE OTHER CHAT',?)").run(scope);const d=await json(await api.chat.GET(req('boss','/api/agents/chat?agent=Y%C3%B6netim')));assert.ok(!JSON.stringify(d).includes('PRIVATE OTHER CHAT'));});
await test('MFA challenge has an attempt limit and cannot create a session on invalid codes',async()=>{const token=await api.mfa.beginMfaChallenge('boss');for(let i=0;i<7;i++)assert.equal(await api.mfa.consumeMfaChallenge(token,'000000'),null);assert.equal(sql.prepare('SELECT attempts FROM mfa_challenges WHERE user_id=?').get('boss').attempts,5)});
await test('ISO session expiry compares actual datetime rather than lexical text',async()=>{sql.prepare("UPDATE sessions SET expires_at=? WHERE user_id='finance'").run(new Date(Date.now()-60000).toISOString());assert.equal(await api.auth.getCurrentUser(req('finance','/api/dashboard')),null)});
await test('expired and replayed reset links cannot reset passwords',async()=>{await api.account.ensureAccountTokens();const token='a'.repeat(64),hash=await api.account.tokenDigest(token);sql.prepare("INSERT INTO account_tokens(token_hash,user_id,purpose,email,expires_at) VALUES(?,'boss','reset','boss@example.test',datetime('now','-1 minute'))").run(hash);const r=await api.recovery.POST(req('boss','/api/auth/recovery','POST',{action:'reset',token,password:'another-password-123'}));assert.equal(r.status,400)});
await test('bootstrap admin secret rotation restores access and revokes old sessions',async()=>{
 const old=await api.auth.hashPassword('Old-password-123!');
 sql.prepare("INSERT INTO users(id,username,email,full_name,password_hash,password_salt,role) VALUES('admin-reset','admin1','admin1@internal.teksanor','Admin',?,?,'admin')").run(old.hash,old.salt);
 await api.auth.createSession('admin-reset');
 globalThis.__teksanorTestEnv.ADMIN1_PASSWORD='New-password-456!';
 const user=await api.auth.loginWithUsername({username:'admin1',password:'New-password-456!'});
 assert.equal(user.id,'admin-reset');
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id='admin-reset'").get().n,0);
 const saved=sql.prepare("SELECT password_hash,password_salt FROM users WHERE id='admin-reset'").get();
 assert.ok(await api.auth.verifyPassword('New-password-456!',saved.password_salt,saved.password_hash));
});
await test('health allows disabled optional storage but rejects broken configured storage',async()=>{assert.equal((await api.health.GET()).status,200);globalThis.__teksanorTestEnv.UPLOADS=undefined;const response=await api.health.GET();assert.equal(response.status,200);const health=await response.json();assert.equal(health.ok,true);assert.equal(health.version,"test-sha");assert.equal(health.capabilities.storage,"disabled");assert.ok(health.checkedAt);assert.equal(health.warnings.length,1);globalThis.__teksanorTestEnv.UPLOADS={head:async()=>{throw new Error('Storage unavailable')}};assert.equal((await api.health.GET()).status,503);globalThis.__teksanorTestEnv.UPLOADS={head:async()=>null}});
await test('work completion, customer acceptance and final collection finish the full service lifecycle',async()=>{
 let r=await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'update',id:job,version:4,stage:'completed',outcome:'Pompa kontrol edildi. Bağlantı sıkıldı.'}));assert.equal(r.status,200);
 r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'share',id:job,version:5,purpose:'completion'}));const t=new URLSearchParams((await json(r)).path.split('#')[1]).get('token');
 const consent=(yes)=>new Request('https://test.local/api/service/approval',{method:'POST',headers:{Authorization:'Bearer '+t,Origin:'https://test.local','Content-Type':'application/json'},body:JSON.stringify({name:'Demo müşteri',consent:yes})});
 assert.equal((await api.approval.POST(consent(false))).status,400);
 assert.equal((await api.approval.POST(consent(true))).status,200);
 assert.equal((await api.approval.POST(consent(true))).status,200);
 r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:6,stage:'collected',paid:500}));assert.equal(r.status,400);
 r=await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id:job,version:6,stage:'collected',paid:1000}));assert.equal(r.status,200);assert.equal(sql.prepare('SELECT stage FROM service_jobs WHERE id=?').get(job).stage,'collected');
});
await test('changing a draft invalidates previously issued approval links',async()=>{
 const created=await json(await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'create',title:'İkinci servis'})));const id=created.id;
 await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id,version:1,stage:'quoted',quote:500,vatMode:'inclusive',vatRate:20}));
 const share=await json(await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'share',id,version:2})));const t=new URLSearchParams(share.path.split('#')[1]).get('token');
 await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'update',id,version:2,quote:600}));
 assert.equal((await api.approval.GET(new Request('https://test.local/api/service/approval',{headers:{Authorization:'Bearer '+t}}))).status,410);
});
await test('valid password recovery is single use and keeps MFA setting',async()=>{
 const token='b'.repeat(64),hash=await api.account.tokenDigest(token);await api.account.ensureAccountTokens();
 sql.prepare("INSERT INTO user_security(user_id,mfa_enabled) VALUES('employee',1) ON CONFLICT(user_id) DO UPDATE SET mfa_enabled=1").run();
 sql.prepare("INSERT INTO account_tokens(token_hash,user_id,purpose,email,expires_at) VALUES(?,'employee','reset','employee@example.test',datetime('now','+10 minutes'))").run(hash);
 const request=()=>req('employee','/api/auth/recovery','POST',{action:'reset',token,password:'recovered-password-123!'});
 assert.equal((await api.recovery.POST(request())).status,200);assert.equal((await api.recovery.POST(request())).status,400);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id='employee'").get().n,0);assert.equal(sql.prepare("SELECT mfa_enabled FROM user_security WHERE user_id='employee'").get().mfa_enabled,1);
 const password=sql.prepare("SELECT password_salt,password_hash FROM users WHERE id='employee'").get();assert.ok(await api.auth.verifyPassword('recovered-password-123!',password.password_salt,password.password_hash));
});
await test('MFA uses authenticated encryption and rejects ciphertext tampering',async()=>{
 globalThis.__teksanorTestEnv.MFA_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64url');
 const secret=api.mfa.createTotpSecret();const encrypted=await api.mfa.encryptTotpSecret(secret);assert.notEqual(encrypted,secret);assert.equal(await api.mfa.decryptTotpSecret(encrypted),secret);
 const pieces=encrypted.split('.');const bytes=Buffer.from(pieces[2],'base64url');bytes[0]^=1;pieces[2]=bytes.toString('base64url');await assert.rejects(()=>api.mfa.decryptTotpSecret(pieces.join('.')));
 // RFC 6238 SHA-1 vector at 59 seconds: 94287082, truncated to 6 digits.
 assert.ok(await api.mfa.verifyTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ','287082',59000));
});
await test('database roundtrip preserves service records and foreign keys in an isolated restore',()=>{
 const copy=new DatabaseSync(':memory:');
 const tables=sql.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
 for(const t of tables){copy.exec(t.sql);const rows=sql.prepare(`SELECT * FROM ${t.name}`).all();for(const row of rows){const cols=Object.keys(row);copy.prepare(`INSERT INTO ${t.name}(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`).run(...Object.values(row));}}
 assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(copy.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM service_jobs').get().n,2);copy.close();
});
await test('platform admin cannot enumerate or manage unjoined tenants', async()=>{
 sql.prepare("UPDATE users SET role='admin' WHERE id='outsider'").run();
 const u={id:'outsider',role:'admin',username:'outsider',active:1,mfa_enabled:1};
 const orgs=await api.tenancy.listOrganizations(u);
 assert.deepEqual(orgs.map(o=>o.id),['b']);
 // Üye olunmayan firma istenince kendi firmasına (b) düşer; a asla açılmaz.
 assert.equal((await api.tenancy.requireOrganization(req('outsider','/api/dashboard'),u)).organization.id,'b');
 // Firma gözünden görünüm yalnız açıkça başlatılmış çerezle, yalnız okuma için açılır; değişiklik reddedilir.
 const viewAs=(path,method='GET',org='a',cookieOrg='a')=>{const r=req('outsider',path,method,undefined,org);const h=new Headers(r.headers);h.set('Cookie',h.get('Cookie')+'; tk_view_as='+cookieOrg);return new Request(r.url,{method,headers:h});};
 const ctx=await api.tenancy.requireOrganization(viewAs('/api/dashboard'),u);
 assert.equal(ctx.organization.id,'a'); assert.equal(ctx.organization.view_as,true);
 const acc=await api.access.getMemberAccess(u,ctx.organization); assert.deepEqual(acc.editModules,[]);
 await assert.rejects(()=>api.tenancy.requireOrganization(viewAs('/api/tasks','POST'),u),/salt okunur/);
 const mismatched=await api.tenancy.requireOrganization(viewAs('/api/dashboard','GET','a','b'),u);assert.equal(mismatched.organization.id,'b');assert.ok(!mismatched.organization.view_as);
 // İsteğe bağlı modda MFA kurulumu firma gözünden görünümü kilitlemez.
 assert.equal((await api.tenancy.requireOrganization(viewAs('/api/dashboard'),{...u,mfa_enabled:0})).organization.view_as,true);
 globalThis.__teksanorTestEnv.MFA_MODE='required';
 await assert.rejects(()=>api.tenancy.requireOrganization(viewAs('/api/dashboard'),{...u,mfa_enabled:0}),/iki aşamalı/);
 delete globalThis.__teksanorTestEnv.MFA_MODE;
 sql.prepare("UPDATE users SET role='user' WHERE id='outsider'").run();
 const plain=await api.tenancy.requireOrganization(viewAs('/api/dashboard'),{...u,role:'user'});assert.equal(plain.organization.id,'b');assert.ok(!plain.organization.view_as);
});
await test('account login attempt limit cannot be bypassed by switching IP', async()=>{
 for(let i=0;i<15;i++) await api.auth.enforceAuthRateLimit(new Request('https://test.local',{headers:{'cf-connecting-ip':'192.0.2.1'}}),'login','victim');
 await assert.rejects(()=>api.auth.enforceAuthRateLimit(new Request('https://test.local',{headers:{'cf-connecting-ip':'192.0.2.1'}}),'login','victim'));
 await assert.rejects(()=>api.auth.enforceAuthRateLimit(new Request('https://test.local',{headers:{'cf-connecting-ip':'192.0.2.2'}}),'login','victim'));
 await api.auth.enforceAuthRateLimit(new Request('https://test.local',{headers:{'cf-connecting-ip':'192.0.2.2'}}),'login','different-account');
});
await test('approved payment cannot be overwritten by a finance importer', async()=>{
 sql.prepare("UPDATE sessions SET expires_at=datetime('now','+1 day') WHERE user_id='finance'").run();
 const body={period:'Audit period',ownerName:'Demo',bankName:'AuditBank',accountName:'Card',totalDebt:1000};
 assert.equal((await api.payments.POST(req('boss','/api/payments','POST',body))).status,201);
 const r=await api.payments.POST(req('finance','/api/payments','POST',{...body,totalDebt:1,upsert:true}));
 assert.equal(r.status,403);
 assert.equal(sql.prepare("SELECT total_debt FROM payment_records WHERE bank_name='AuditBank'").get().total_debt,1000);
});
await test('finance dates are calendar-validated and normalized before storage', async()=>{
 const b={period:'Date test',ownerName:'Demo',bankName:'DateBank',accountName:'Card',totalDebt:100,dueDate:'30.09.2026'};
 assert.equal((await api.payments.POST(req('boss','/api/payments','POST',b))).status,201);
 assert.equal(sql.prepare("SELECT due_date FROM payment_records WHERE bank_name='DateBank'").get().due_date,'2026-09-30');
 for(const value of ['31.02.2026','abc','x'.repeat(5000)]) assert.equal((await api.payments.POST(req('boss','/api/payments','POST',{...b,dueDate:value}))).status,400);
});
await test('consumed bootstrap secret does not remain an alternative password', async()=>{
 const next=await api.auth.hashPassword('After-recovery-789!');
 sql.prepare("UPDATE users SET password_hash=?,password_salt=? WHERE id='admin-reset'").run(next.hash,next.salt);
 await assert.rejects(()=>api.auth.loginWithUsername({username:'admin1',password:'New-password-456!'}));
 assert.equal((await api.auth.loginWithUsername({username:'admin1',password:'After-recovery-789!'})).id,'admin-reset');
});

await test('finance importer snapshot is retained in the same transaction as update',async()=>{
 const b={period:'Snapshot',ownerName:'Demo',bankName:'HistoryBank',accountName:'Card',totalDebt:100};
 await api.payments.POST(req('boss','/api/payments','POST',b));
 const r=await api.payments.POST(req('boss','/api/payments','POST',{...b,totalDebt:200,upsert:true}));assert.equal(r.status,200);
 const row=sql.prepare("SELECT details FROM audit_logs WHERE action='payment_snapshot' AND details LIKE '%Snapshot%'").get();assert.equal(JSON.parse(row.details).totalDebt,100);
});
await test('assigned technician can issue only a short-lived completion link',async()=>{
 tokens.employee=await api.auth.createSession('employee'); tokens.outsider=await api.auth.createSession('outsider');
 const created=await json(await api.jobs.POST(req('boss','/api/service/jobs','POST',{action:'create',title:'Yerinde onay testi',assignedUserId:'employee'})));const id=created.id;
 sql.prepare("UPDATE service_jobs SET stage='quoted' WHERE id=?").run(id);
 assert.equal((await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'share',id,version:1,purpose:'quote'}))).status,403);
 sql.prepare("UPDATE service_jobs SET stage='completed',outcome='Kontrol yapıldı.' WHERE id=?").run(id);
 assert.equal((await api.jobs.POST(req('employee','/api/service/jobs','POST',{action:'share',id,version:1,purpose:'completion'}))).status,200);
 const minutes=sql.prepare("SELECT (julianday(expires_at)-julianday('now'))*1440 AS minutes FROM service_approvals WHERE job_id=?").get(id).minutes;assert.ok(minutes>58&&minutes<=60);
 assert.equal((await api.jobs.POST(req('outsider','/api/service/jobs','POST',{action:'share',id,version:1,purpose:'completion'}))).status,403);
});

await test('department workspace enforces module privacy, approval gates, versions and generic-task isolation',async()=>{
 tokens.boss=await api.auth.createSession('boss');tokens.employee=await api.auth.createSession('employee');tokens.outsider=await api.auth.createSession('outsider');
 const read=()=>req('boss','/api/department-workflows?unit=hr');
 assert.equal((await api.units.GET(req('employee','/api/department-workflows?unit=hr'))).status,403);
 // Başka firma kimliğiyle okuma: kendi firmasına (b) düşer; a firmasının birim kayıtları dönmez.
 const foreignUnits=await api.units.GET(req('outsider','/api/department-workflows?unit=hr'));const ownUnits=await api.units.GET(req('outsider','/api/department-workflows?unit=hr','GET',undefined,'b'));assert.equal(foreignUnits.status,ownUnits.status);assert.equal(await foreignUnits.text(),await ownUnits.text());
 const create={unit:'hr',action:'create',process:'İzin',title:'İzin planı',owner:'İK sorumlusu',approver:'boss',note:'İzin kapsamı',dueDate:'2026-11-01'};
 assert.equal((await api.units.POST(req('boss','/api/department-workflows','POST',{...create,approver:'outsider'}))).status,400);
 const response=await api.units.POST(req('boss','/api/department-workflows','POST',create));assert.equal(response.status,200);const {id}=await response.json();
 let record=(await (await api.units.GET(read())).json()).items[0];assert.equal(record.workflow.stage,0);
 const advance=(version,action)=>api.units.POST(req('boss','/api/department-workflows','POST',{unit:'hr',id,version,action,note:'Kontrol sonucu kaydedildi.'}));
 assert.equal((await advance(1,'advance')).status,200);assert.equal((await advance(1,'advance')).status,409);assert.equal((await advance(2,'advance')).status,200);assert.equal((await advance(3,'advance')).status,400);assert.equal((await advance(3,'approve')).status,200);
 const generic=await api.tasksApi.GET(req('employee','/api/tasks'));assert.ok(!(await generic.json()).tasks.some(t=>t.id===id));
 assert.equal((await api.taskById.PUT(req('boss','/api/tasks/'+id,'PUT',{status:'done'}),{params:Promise.resolve({id})})).status,403);
 assert.equal((await api.taskById.DELETE(req('boss','/api/tasks/'+id,'DELETE'),{params:Promise.resolve({id})})).status,404);
 assert.equal((await advance(4,'advance')).status,200);assert.equal((await advance(5,'advance')).status,400);
});
await test('a different manager cannot decide the assigned unit approval',()=>{
 const record={unit:'rd',process:'Deney',stage:2,note:'Deney planı',approver:'boss',history:[]};
 assert.throws(()=>api.unitLogic.advanceUnitRecord(record,'approve','employee',false,'Sonuç'),/atanmış/);
 assert.throws(()=>api.unitLogic.advanceUnitRecord(record,'approve','other-manager',true,'Sonuç'),/atanmış/);
 const rejected=api.unitLogic.advanceUnitRecord(record,'reject','boss',true,'Başarı ölçütü eksik');assert.equal(rejected.stage,0);
});
