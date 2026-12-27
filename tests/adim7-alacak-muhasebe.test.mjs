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

  // Muhasebe servis işlerini okur (200) ve fatura taslağını indirir (200)
  const jobsRes = await api.serviceJobs.GET(req('finance', '/api/service/jobs'));
  assert.equal(jobsRes.status, 200);
  const jobsData = await jobsRes.json();
  assert.ok(jobsData.jobs.some((j) => j.id === jobId && j.quote_cents === 280000));

  const invRes = await api.serviceInvoice.GET(req('finance', `/api/service/invoice?id=${jobId}`));
  assert.equal(invRes.status, 200);
  const xml = await invRes.text();
  assert.match(xml, /<Invoice/);

  // Muhasebe yeni servis işi oluşturamaz (403)
  const mutRes = await api.serviceJobs.POST(req('finance', '/api/service/jobs', 'POST', {
    action: 'create', title: 'Yetkisiz iş', customer_name: 'X',
  }));
  assert.equal(mutRes.status, 403);
});
