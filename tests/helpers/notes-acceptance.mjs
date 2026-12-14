// Test harness only: copied into a disposable generated project, never shipped by the recipe.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { configureApplication } from '../dist/configure-app.js';
import { hashPassword } from '../dist/auth/password.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import pg from 'pg';
import { AppModule } from '../dist/app.module.js';
import { PrincipalProvider as principalToken } from '../dist/notes/principal.provider.js';
const ownerId = randomUUID();
let subject = ownerId;
let app, base, client, sql;
async function start(override = true) {
  const builder = Test.createTestingModule({ imports: [AppModule] });
  if (override && principalToken) builder.overrideProvider(principalToken).useValue({ requireSubject: () => subject });
  const module = await builder.compile();
  const server = module.createNestApplication({ logger: false });
  configureApplication(server);
  await server.listen(0, '127.0.0.1');
  return server;
}
async function post(body) {
  return fetch(`${base}/api/v1/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
before(async () => {
  client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  sql = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await client.user.create({ data: { id: ownerId, email: `${ownerId}@test.invalid`, passwordHash: await hashPassword('external-harness-only-password'), role: 'user', disabled: false } });
  app = await start(); base = await app.getUrl();
});
after(async () => { await app?.close(); await client?.$disconnect(); await sql?.end(); });

test('schema_and_migration_are_backed_by_postgresql', async t => {
  const version = (await sql.query('SELECT version(), current_database(), current_schema()')).rows[0];
  assert.match(version.version, /^PostgreSQL 17\./);
  assert.match(version.current_database, /^bk_[a-f0-9]{32}$/);
  assert.equal(version.current_schema, 'public');
  const migrations = (await sql.query('SELECT migration_name, finished_at IS NOT NULL AS finished FROM "_prisma_migrations"')).rows;
  assert.deepEqual(migrations, [{ migration_name: '20261117000000_initial', finished: true }]);
  const constraints = (await sql.query("SELECT conname, confdeltype FROM pg_constraint WHERE conname='Note_ownerId_fkey'")).rows;
  assert.deepEqual(constraints, [{ conname: 'Note_ownerId_fkey', confdeltype: 'r' }]);
  const columns = (await sql.query("SELECT column_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='Note' ORDER BY ordinal_position")).rows;
  assert.deepEqual(columns, [
    { column_name: 'id', is_nullable: 'NO', data_type: 'uuid' },
    { column_name: 'title', is_nullable: 'NO', data_type: 'text' },
    { column_name: 'body', is_nullable: 'NO', data_type: 'text' },
    { column_name: 'ownerId', is_nullable: 'NO', data_type: 'uuid' },
  ]);
  t.diagnostic(JSON.stringify({ ...version, migrations, constraints, columns }));
});

test('creates_note_and_reads_persisted_record', async () => {
  const created = await post({ title: 'Persisted title', body: 'PostgreSQL body' });
  assert.equal(created.status, 201);
  const note = await created.json();
  assert.match(note.id, /^[a-f0-9-]{36}$/);
  // Independent SQL connection, not a service mock or the HTTP response.
  const persisted = await sql.query('SELECT "id", "title", "body", "ownerId" FROM "Note" WHERE "id"=$1', [note.id]);
  assert.deepEqual(persisted.rows, [{ id: note.id, title: 'Persisted title', body: 'PostgreSQL body', ownerId }]);
  await app.close(); await client.$disconnect();
  // Reopen application/client to prove data outlives the application instance and its connections.
  app = await start(); base = await app.getUrl();
  const read = await fetch(`${base}/api/v1/notes/${note.id}`);
  assert.equal(read.status, 200); assert.deepEqual(await read.json(), note);
});
test('owner_relation_is_required', async () => {
  const created = await post({ title: 'Owned', body: 'Required owner' });
  assert.equal(created.status, 201);
  await assert.rejects(sql.query('INSERT INTO "Note" ("id", "title", "body") VALUES ($1,$2,$3)', [randomUUID(), 'orphan', 'x']), e => e.code === '23502');
  await assert.rejects(client.note.create({ data: { title: 'orphan', body: 'x', ownerId: randomUUID() } }), e => e.code === 'P2003');
  await assert.rejects(client.user.delete({ where: { id: ownerId } }), e => e.code === 'P2003');
  subject = randomUUID();
  try { assert.equal((await post({ title: 'Unknown owner', body: 'x' })).status, 401); }
  finally { subject = ownerId; }
  assert.equal((await post({ title: 'Spoofed', body: 'x', ownerId: randomUUID() })).status, 400);
});
test('rejects_invalid_title', async () => {
  for (const title of ['', '   ', 123, null, 'x'.repeat(201)]) {
    const response = await post({ title, body: 'x' }); assert.equal(response.status, 400);
  }
  assert.equal((await post({ body: 'x' })).status, 400);
  assert.equal((await post({ title: 'valid', body: 123 })).status, 400);
  assert.equal((await post({ title: 'valid', body: 'x', passwordHash: 'injected' })).status, 400);
  assert.equal(await client.note.count({ where: { ownerId } }), 0);
});
test('does_not_return_internal_fields', async () => {
  const response = await post({ title: 'Public shape', body: 'x' }); assert.equal(response.status, 201);
  const note = await response.json();
  assert.deepEqual(Object.keys(note).sort(), ['body', 'id', 'title']);
  const read = await fetch(`${base}/api/v1/notes/${note.id}`);
  assert.deepEqual(await read.json(), note);
  assert.ok(!JSON.stringify(note).includes('passwordHash'));
  assert.ok(!JSON.stringify(note).includes(ownerId));
});
test('production_routes_are_closed_without_a_test_DI_override', async () => {
  const production = await start(false);
  try {
    const url = await production.getUrl();
    const response = await fetch(`${url}/api/v1/notes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': ownerId, authorization: 'Bearer test' }, body: JSON.stringify({ title: 'Forbidden', body: 'x' }) });
    assert.equal(response.status, 401);
    assert.equal((await fetch(`${url}/api/v1/notes/${randomUUID()}`)).status, 401);
  } finally { await production.close(); }
});
test('read_is_owner_scoped_and_missing_or_invalid_ids_are_safe', async () => {
  const response = await post({ title: 'Private', body: 'x' }); assert.equal(response.status, 201);
  const note = await response.json(); subject = randomUUID();
  await client.user.create({ data: { id: subject, email: `${subject}@test.invalid`, passwordHash: await hashPassword('external-harness-only-password'), role: 'user', disabled: false } });
  try { assert.equal((await fetch(`${base}/api/v1/notes/${note.id}`)).status, 404); }
  finally { subject = ownerId; }
  assert.equal((await fetch(`${base}/api/v1/notes/${randomUUID()}`)).status, 404);
  assert.equal((await fetch(`${base}/api/v1/notes/not-a-uuid`)).status, 400);
});
