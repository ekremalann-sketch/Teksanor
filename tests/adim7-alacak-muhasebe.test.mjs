import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';

const sql = new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
function statement(query, values = []) {
  return {
    query, values,
    bind(...v) { return statement(query, v); },
    async first() { return sql.prepare(query).get(...values) ?? null; },
    async all() { return { results: sql.prepare(query).all(...values) }; },
    async run() { const r = sql.prepare(query).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
  };
}
const db = {
  prepare: statement,
  async exec(q) { sql.exec(q); },
  async batch(statements) {
    sql.exec('BEGIN');
    try {
      const out = statements.map((s) => {
        const stmt = sql.prepare(s.query);
        return stmt.columns().length ? { results: stmt.all(...s.values), success: true } : { success: true, meta: { changes: Number(stmt.run(...s.values).changes) } };
      });
      sql.exec('COMMIT');
      return out;
    } catch (e) { sql.exec('ROLLBACK'); throw e; }
  },
};
globalThis.__teksanorTestEnv = { DB: db, UPLOADS: { head: async () => null } };
await mkdir('tests/.tmp', { recursive: true });
await build({
  stdin: {
    contents: `
      export * as auth from './lib/auth.ts';
      export * as database from './lib/db.ts';
      export * as hakedisLib from './lib/hakedis.ts';
      export * as receivables from './app/api/receivables/route.ts';
      export * as serviceJobs from './app/api/service/jobs/route.ts';
      export * as serviceInvoice from './app/api/service/invoice/route.ts';
      export * as financeInvoice from './app/api/receivables/invoice/route.ts';
      export * as moneyInput from './lib/money-input.ts';
    `,
    resolveDir: process.cwd(),
  },
  outfile: 'tests/.tmp/adim7-alacak-muhasebe.mjs',
  bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
  define: { __TEKSANOR_COMMIT__: '"test-sha"' },
  plugins: [{
    name: 'runtime',
    setup(b) {
      b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'runtime', namespace: 'mock' }));
      b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const env=globalThis.__teksanorTestEnv' }));
      b.onResolve({ filter: /^next\/server$/ }, () => ({ path: 'response', namespace: 'response' }));
      b.onLoad({ filter: /.*/, namespace: 'response' }, () => ({ contents: 'export class NextResponse extends Response {static json(data,init){return Response.json(data,init)}}' }));
    },
  }],
});

const api = await import('./.tmp/adim7-alacak-muhasebe.mjs');
await api.database.ensureSchema();

for (const id of ['boss', 'finance', 'tech']) {
  const p = await api.auth.hashPassword('Test-password-123!');
  sql.prepare('INSERT INTO users(id,username,email,full_name,password_hash,password_salt,role) VALUES(?,?,?,?,?,?,?)').run(id, id, id + '@example.test', id, p.hash, p.salt, 'user');
}
sql.prepare("INSERT INTO organizations(id,name,slug) VALUES('org1','Örnek Firma','ornek-firma')").run();
for (const [id, role, profile] of [['boss', 'owner', 'owner'], ['finance', 'member', 'finance'], ['tech', 'member', 'technician']]) {
  sql.prepare("INSERT INTO organization_members(organization_id,user_id,role) VALUES('org1',?,?)").run(id, role);
  sql.prepare("INSERT INTO organization_member_access(organization_id,user_id,access_profile) VALUES('org1',?,?)").run(id, profile);
}
const tokens = {};
for (const id of ['boss', 'finance', 'tech']) tokens[id] = await api.auth.createSession(id);
const req = (user, path, method = 'GET', body) => new Request('https://test.local' + path, {
  method,
  headers: { Cookie: 'teksanor_session=' + tokens[user], 'X-Organization-Id': 'org1', 'Content-Type': 'application/json', Origin: 'https://test.local' },
  body: body ? JSON.stringify(body) : undefined,
});

await test('B01 & B06: muhasebe hak ediş alacağını görür, tahsilat kaydeder, çift istekte tek kayıt açar, fazla ödemeyi reddeder; teknisyen 403 alır', async () => {
  sql.prepare(`INSERT INTO receivables(id,organization_id,source_type,source_id,debtor_name,description,currency,amount_cents,paid_cents,due_date,created_by)
    VALUES('rec-1','org1','hakedis','hk-1','Örnek İşveren A.Ş.','SÖZ-2026-01 · 1 No.lu Hak Ediş','TRY',100000,0,'2026-12-31','boss')`).run();

  // Teknisyen alacak ekranına erişemez (403)
  assert.equal((await api.receivables.GET(req('tech', '/api/receivables'))).status, 403);
  assert.equal((await api.receivables.POST(req('tech', '/api/receivables', 'POST', { receivable_id: 'rec-1', amount_cents: 10000, method: 'havale' }))).status, 403);

  // Muhasebe alacağı görür
  const listRes = await api.receivables.GET(req('finance', '/api/receivables'));
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.receivables.length, 1);
  assert.equal(list.receivables[0].remaining_cents, 100000);

  // Eşzamanlı aynı request_id ile çift tahsilat -> tek kayıt, paid_cents yalnız 40000 artar
  const payload = { receivable_id: 'rec-1', amount_cents: 40000, method: 'havale', paid_on: '2026-12-27', note: '1. taksit', request_id: 'req-dup-1' };
  const [p1, p2] = await Promise.all([
    api.receivables.POST(req('finance', '/api/receivables', 'POST', payload)),
    api.receivables.POST(req('finance', '/api/receivables', 'POST', payload)),
  ]);
  assert.equal(p1.status, 200);
  assert.equal(p2.status, 200);
  assert.equal(sql.prepare("SELECT paid_cents FROM receivables WHERE id='rec-1'").get().paid_cents, 40000);
  assert.equal(sql.prepare("SELECT count(*) n FROM receivable_payments WHERE receivable_id='rec-1'").get().n, 1);

  // Kalan alacağı (60000) aşan tahsilat reddedilir (409)
  const overRes = await api.receivables.POST(req('finance', '/api/receivables', 'POST', {
    receivable_id: 'rec-1', amount_cents: 70000, method: 'eft', paid_on: '2026-12-27', request_id: 'req-over-1',
  }));
  assert.equal(overRes.status, 409);

  // Kalan tutar tam ödenir -> status 'odendi'
  const finRes = await api.receivables.POST(req('finance', '/api/receivables', 'POST', {
    receivable_id: 'rec-1', amount_cents: 60000, method: 'eft', paid_on: '2026-12-27', request_id: 'req-fin-1',
  }));
  assert.equal(finRes.status, 200);
  const after = await (await api.receivables.GET(req('finance', '/api/receivables'))).json();
  assert.equal(after.receivables[0].status, 'odendi');
  assert.equal(after.summary.remaining_cents, 0);
});

await test('B06: muhasebe servis işlerini ve fatura taslağını salt okur görür, teknik servis işi değiştiremez', async () => {
  // Yönetici bir servis işi açar
  const createRes = await api.serviceJobs.POST(req('boss', '/api/service/jobs', 'POST', {
    action: 'create', title: 'Kombi bakımı', customer_name: 'Örnek Müşteri', location: 'Ankara',
  }));
  assert.equal(createRes.status, 201);
  const jobId = (await createRes.json()).id;
  sql.prepare("UPDATE service_jobs SET stage='accepted', quote_cents=280000, paid_cents=280000 WHERE id=?").run(jobId);

  // En az yetki: servis masası (saha notu, maliyet, belgeler) finansa kapalı kalır.
  assert.equal((await api.serviceJobs.GET(req('finance', '/api/service/jobs'))).status, 403);
  assert.equal((await api.serviceInvoice.GET(req('finance', `/api/service/invoice?id=${jobId}`))).status, 403);
  // Muhasebe ekranı, onaylı işin yalnız fatura alanlarını verir ve taslağı indirir.
  const jobsData = await (await api.receivables.GET(req('finance', '/api/receivables'))).json();
  const listed = jobsData.serviceInvoices.find((j) => j.id === jobId);
  assert.equal(listed.quote_cents, 280000);
  assert.deepEqual(Object.keys(listed).sort(), ['customer_name', 'id', 'order_number', 'paid_cents', 'quote_cents', 'stage', 'title', 'updated_at']);
  assert.equal((await api.financeInvoice.GET(req('tech', `/api/receivables/invoice?id=${jobId}`))).status, 403);

  const invRes = await api.financeInvoice.GET(req('finance', `/api/receivables/invoice?id=${jobId}`));
  assert.equal(invRes.status, 200);
  const xml = await invRes.text();
  assert.match(xml, /<Invoice/);

  // Muhasebe yeni servis işi oluşturamaz (403)
  const mutRes = await api.serviceJobs.POST(req('finance', '/api/service/jobs', 'POST', {
    action: 'create', title: 'Yetkisiz iş', customer_name: 'X',
  }));
  assert.equal(mutRes.status, 403);
});

const pay = (user, body) => api.receivables.POST(req(user, '/api/receivables', 'POST', { method: 'havale', paid_on: '2026-12-01', ...body }));
const addReceivable = (id, amount) => sql.prepare(`INSERT INTO receivables(id,organization_id,source_type,source_id,debtor_name,description,amount_cents) VALUES(?,'org1','hakedis',?,'Liman Yapı','2 No.lu Hak Ediş',?)`).run(id, 'hk-' + id, amount);
const ledger = (id) => sql.prepare('SELECT COALESCE(SUM(amount_cents),0) total, count(*) n FROM receivable_payments WHERE receivable_id=?').get(id);

await test('eşzamanlı iki farklı tahsilat kalanı aşarsa ikincisi ne bakiyeye ne harekete yazılır', async () => {
  addReceivable('rec-race', 100000);
  const answers = await Promise.all(['race-1', 'race-2'].map((request_id) => pay('finance', { receivable_id: 'rec-race', amount_cents: 60000, request_id })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409]);
  assert.equal(sql.prepare("SELECT paid_cents FROM receivables WHERE id='rec-race'").get().paid_cents, 60000);
  assert.deepEqual({ ...ledger('rec-race') }, { total: 60000, n: 1 }, 'hareket toplamı bakiyeyle aynı olmalı');
  assert.equal(sql.prepare("SELECT count(*) n FROM audit_logs WHERE entity_type='receivable_payment' AND details LIKE 'Liman Yapı%'").get().n, 1);
});

await test('aynı istek kimliği başka tutarla gelirse başarı sayılmaz; kimliksiz, geçersiz ve ileri tarihli kayıt reddedilir', async () => {
  addReceivable('rec-id', 100000);
  assert.equal((await pay('finance', { receivable_id: 'rec-id', amount_cents: 1000, request_id: 'same-1' })).status, 200);
  assert.equal((await pay('finance', { receivable_id: 'rec-id', amount_cents: 2000, request_id: 'same-1' })).status, 409);
  for (const wrong of [{ request_id: undefined }, { paid_on: '2026-02-30' }, { paid_on: '2099-01-01' }, { amount_cents: 10.5 }, { amount_cents: '1000' }, { amount_cents: -5 }, { method: 'kripto' }]) {
    assert.equal((await pay('finance', { receivable_id: 'rec-id', amount_cents: 1000, request_id: 'wrong-1', ...wrong })).status, 422, JSON.stringify(wrong));
  }
  assert.equal(ledger('rec-id').n, 1);
});

await test('hatalı tahsilat gerekçeyle bir kez iptal edilir; bakiye geri gelir', async () => {
  addReceivable('rec-void', 50000);
  const { id } = await (await pay('finance', { receivable_id: 'rec-void', amount_cents: 50000, request_id: 'void-src' })).json();
  assert.equal((await pay('finance', { action: 'void', payment_id: id, reason: '' })).status, 422);
  assert.equal((await pay('tech', { action: 'void', payment_id: id, reason: 'Yanlış müşteri' })).status, 403);
  const answers = await Promise.all([1, 2].map(() => pay('finance', { action: 'void', payment_id: id, reason: 'Yanlış müşteri' })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409]);
  assert.equal(sql.prepare("SELECT paid_cents FROM receivables WHERE id='rec-void'").get().paid_cents, 0);
  assert.deepEqual({ ...ledger('rec-void') }, { total: 0, n: 2 });
});

await test('başka firmanın alacağı listelenmez, tahsil ve iptal edilemez', async () => {
  sql.prepare("INSERT INTO organizations(id,name,slug) VALUES('org2','Komşu Servis','komsu')").run();
  sql.prepare("INSERT INTO receivables(id,organization_id,source_type,source_id,debtor_name,description,amount_cents,paid_cents) VALUES('rec-other','org2','hakedis','hk-o','Gizli Borçlu','x',90000,1000)").run();
  sql.prepare("INSERT INTO receivable_payments(id,organization_id,receivable_id,amount_cents,method,paid_on,request_id,actor_id) VALUES('pay-other','org2','rec-other',1000,'eft','2026-12-01','o-1','boss')").run();
  assert.doesNotMatch(await (await api.receivables.GET(req('finance', '/api/receivables'))).text(), /Gizli Borçlu/);
  assert.equal((await pay('finance', { receivable_id: 'rec-other', amount_cents: 1000, request_id: 'cross-1' })).status, 404);
  assert.equal((await pay('finance', { action: 'void', payment_id: 'pay-other', reason: 'Deneme iptali' })).status, 404);
  assert.equal(sql.prepare("SELECT paid_cents FROM receivables WHERE id='rec-other'").get().paid_cents, 1000);
});

await test('Türkçe tutar girişi: 10.000 on bin liradır', () => {
  const { moneyToCents, centsToInput } = api.moneyInput;
  for (const [text, cents] of [['10.000', 1_000_000], ['10.000,50', 1_000_050], ['10000,5', 1_000_050], ['1234.56', 123_456], ['1.234.567', 123_456_700], ['0,07', 7], ['12 500 TL', 1_250_000]]) assert.equal(moneyToCents(text), cents, text);
  for (const text of ['', '-5', '1,234.56', '10.00.0', 'on lira', '1,555']) assert.equal(moneyToCents(text), null, text);
  assert.equal(moneyToCents(centsToInput(123_456_789)), 123_456_789);
});
