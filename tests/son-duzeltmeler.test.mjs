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
      export * as moneyInput from './lib/money-input.ts';
      export * as service from './lib/service.ts';
      export * as nav from './lib/navigation.ts';
      export * as rules from './lib/access-rules.ts';
      export * as hakedis from './app/api/hakedis/route.ts';
      export * as hakedisId from './app/api/hakedis/[id]/route.ts';
    `,
    resolveDir: process.cwd(),
  },
  outfile: 'tests/.tmp/son-duzeltmeler.mjs',
  bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
  external: ['@aws-sdk/client-s3', 'exceljs'],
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

const api = await import('./.tmp/son-duzeltmeler.mjs');
await api.database.ensureSchema();

for (const id of ['owner1', 'owner2']) {
  const p = await api.auth.hashPassword('Test-password-123!');
  sql.prepare('INSERT INTO users(id,username,email,full_name,password_hash,password_salt,role) VALUES(?,?,?,?,?,?,?)').run(id, id, id + '@example.test', id, p.hash, p.salt, 'user');
}
sql.prepare("INSERT INTO organizations(id,name,slug) VALUES('org1','Firma Bir','firma-bir')").run();
sql.prepare("INSERT INTO organizations(id,name,slug) VALUES('org2','Firma İki','firma-iki')").run();
sql.prepare("INSERT INTO organization_members(organization_id,user_id,role) VALUES('org1','owner1','owner')").run();
sql.prepare("INSERT INTO organization_member_access(organization_id,user_id,access_profile) VALUES('org1','owner1','owner')").run();
sql.prepare("INSERT INTO organization_members(organization_id,user_id,role) VALUES('org2','owner2','owner')").run();
sql.prepare("INSERT INTO organization_member_access(organization_id,user_id,access_profile) VALUES('org2','owner2','owner')").run();

const tok1 = await api.auth.createSession('owner1');
const tok2 = await api.auth.createSession('owner2');
const req = (tok, orgId, path, method = 'GET', body) => new Request('https://test.local' + path, {
  method,
  headers: { Cookie: 'teksanor_session=' + tok, 'X-Organization-Id': orgId, 'Content-Type': 'application/json', Origin: 'https://test.local' },
  body: body ? JSON.stringify(body) : undefined,
});

await test('Tutar ayrıştırma: "10.000" 10.000 TL (1.000.000 kuruş) olarak kaydedilir, 10 TL olmaz', () => {
  assert.equal(api.moneyInput.moneyToCents('10.000'), 1_000_000);
  assert.equal(api.moneyInput.moneyToCents('10.000,50'), 1_000_050);
  assert.equal(api.service.cents('10.000'), 1_000_000);
  assert.equal(api.service.cents('1.250.000,75'), 125_000_075);
});

await test('Müdür menüsü: ana sayfası /panel olmayan müdürde iki farklı "Ana sayfa" görünmez', () => {
  const srvManager = { profile: 'manager', department: 'Servis Operasyon', viewModules: api.rules.accessRules.manager.view, canManage: false, platformAdmin: false };
  assert.equal(api.nav.homeHref(srvManager), '/servis/plan');
  const srvItems = api.nav.navigationFor(srvManager).flatMap((g) => g.items);
  assert.equal(srvItems.filter((i) => i.label === 'Ana sayfa').length, 0);
  assert.equal(srvItems.find((i) => i.href === '/panel')?.label, 'Genel bakış');

  const ownerCtx = { profile: 'owner', department: null, viewModules: api.rules.accessRules.owner.view, canManage: true, platformAdmin: false };
  assert.equal(api.nav.homeHref(ownerCtx), '/panel');
  const ownerItems = api.nav.navigationFor(ownerCtx).flatMap((g) => g.items);
  assert.equal(ownerItems.filter((i) => i.label === 'Ana sayfa').length, 1);
});

await test('Hak ediş: aynı sözleşme numarası reddedilir (409) ve taslak silinince hak ediş numarası atlamaz', async () => {
  const c1 = await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', {
    action: 'create_contract',
    contractNo: 'SOZ-2026-100',
    title: 'Mekanik Tesisat',
    employerName: 'Örnek İşveren A.Ş.',
    contractAmountCents: 1_000_000,
  }));
  assert.equal(c1.status, 201);
  const { id: contractId } = await c1.json();

  // Aynı firmada aynı sözleşme numarası (büyük/küçük harf farkıyla bile) 409 döner
  const dup = await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', {
    action: 'create_contract',
    contractNo: ' soz-2026-100 ',
    title: 'İkinci Sözleşme',
    employerName: 'Örnek İşveren A.Ş.',
    contractAmountCents: 500_000,
  }));
  assert.equal(dup.status, 409);

  // Farklı firmada aynı sözleşme numarası açılabilir
  const otherOrg = await api.hakedis.POST(req(tok2, 'org2', '/api/hakedis', 'POST', {
    action: 'create_contract',
    contractNo: 'SOZ-2026-100',
    title: 'Başka Firma İşi',
    employerName: 'Diğer İşveren A.Ş.',
    contractAmountCents: 500_000,
  }));
  assert.equal(otherOrg.status, 201);

  // 3 taslak aç: #1, #2, #3
  const r1 = await (await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', { action: 'create_report', contractId, periodStart: '2026-01-01', periodEnd: '2026-01-31' }))).json();
  const r2 = await (await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', { action: 'create_report', contractId, periodStart: '2026-02-01', periodEnd: '2026-02-28' }))).json();
  const r3 = await (await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', { action: 'create_report', contractId, periodStart: '2026-03-01', periodEnd: '2026-03-31' }))).json();
  assert.equal(r1.hakedisNo, 1);
  assert.equal(r2.hakedisNo, 2);
  assert.equal(r3.hakedisNo, 3);

  // Ortadaki #2 taslağını sil -> yeni açılan taslak #4 değil #2 olmalı (numara atlamaz!)
  const del2 = await api.hakedisId.DELETE(req(tok1, 'org1', `/api/hakedis/${r2.id}`, 'DELETE'), { params: Promise.resolve({ id: r2.id }) });
  assert.equal(del2.status, 200);
  const r2Again = await (await api.hakedis.POST(req(tok1, 'org1', '/api/hakedis', 'POST', { action: 'create_report', contractId, periodStart: '2026-02-01', periodEnd: '2026-02-28' }))).json();
  assert.equal(r2Again.hakedisNo, 2);
});
