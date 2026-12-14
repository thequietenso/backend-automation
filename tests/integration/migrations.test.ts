import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { startDisposablePostgres, type DisposableDatabase } from '../../src/verification/postgres.js';
import { validateSpec } from '../../src/spec/validate.js';
import { scaffoldOperations } from '../../src/recipes/postgres-stable/scaffold.js';
import type { BackendSpec } from '../../src/contracts/spec.js';
import type { WorkspaceContext } from '../../src/contracts/recipe.js';
let db: DisposableDatabase, sibling: DisposableDatabase, root: string, spec: BackendSpec, context: WorkspaceContext;
beforeAll(async () => {
  root = await mkdtemp(resolve('.acceptance/migrations-'));
  spec = validateSpec({ ...JSON.parse(await readFile('fixtures/specs/notes.json', 'utf8')), targetRoot: root });
  for (const file of await scaffoldOperations(spec)) {
    if (file.type !== 'create') throw new Error('fixture');
    await mkdir(resolve(root, file.path, '..'), { recursive: true });
    await writeFile(resolve(root, file.path), file.content);
  }
  await writeFile(resolve(root, 'prisma.config.ts'), "throw new Error('untrusted config evaluated');");
  db = await startDisposablePostgres(); sibling = await startDisposablePostgres();
  context = { canonicalApprovedRoot: root, trustApproval: true, isolationApproval: false, baselineInputDigests: {},
    allowedOperations: ['read', 'execute'], environmentClassification: 'disposable', disposableDatabase: db };
}, 180_000);
afterAll(async () => {
  try { await db?.cleanup(); } finally { try { await sibling?.cleanup(); } finally { if (root) await rm(root, { recursive: true, force: true }); } }
}, 180_000);
it.each(['unlock', 'close'] as const)('cleanup_%s_failure_after_commit_returns_safe_uncertainty', async boundary => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const { ExecutionStorage } = await import('../../src/execution/storage.js');
  const fixture = await startDisposablePostgres();
  const client = new Client({ connectionString: fixture.connectionUrl });
  let fault: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await client.connect();
    const plan = await prepareMigration(spec, { ...context, disposableDatabase: fixture });
    const receipt = approveMigration(plan, 'disposable');
    // Only the cleanup boundary faults. The real transaction, history and evidence run.
    if (boundary === 'unlock') {
      const original = ExecutionStorage.prototype.lock;
      fault = vi.spyOn(ExecutionStorage.prototype, 'lock').mockImplementation(async function(this: InstanceType<typeof ExecutionStorage>, name) {
        const release = await original.call(this, name);
        return async () => { await release(); if (name === 'runner.lock') throw new Error('cleanup-secret-must-not-leak'); };
      });
    } else {
      const original = ExecutionStorage.prototype.close;
      fault = vi.spyOn(ExecutionStorage.prototype, 'close').mockImplementationOnce(async function(this: InstanceType<typeof ExecutionStorage>) {
        await original.call(this); throw new Error('cleanup-secret-must-not-leak');
      });
    }
    const result = await executeMigration(plan, receipt);
    expect(result.status).toBe('failed');
    expect(result.summary).toMatch(/cleanup.*uncertain|uncertain.*cleanup/i);
    expect(result.summary).toMatch(/do not assume rollback/i);
    expect(result.summary).toMatch(/re-prepare|review/i);
    expect(JSON.stringify(result)).not.toContain('cleanup-secret-must-not-leak');
    expect(result.evidencePaths).toEqual([]);
    // Cleanup exceptions do not undo a committed DB. Check independent actual state.
    expect((await client.query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);
    expect((await client.query("SELECT to_regclass('public.\"User\"') AS name")).rows[0].name).not.toBe(null);
  } finally { fault?.mockRestore(); await client.end(); await fixture.cleanup(); }
}, 180_000);
const query = async (sql: string) => {
  const client = new Client({ connectionString: db.connectionUrl });
  try { await client.connect(); return await client.query(sql); } finally { await client.end(); }
};
it('retry_does_not_reapply_completed_migration', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const plan = await prepareMigration(spec, context);
  expect((await query("SELECT to_regclass('public.\"User\"') AS table_name")).rows[0].table_name).toBe(null);
  expect((await executeMigration(plan, undefined as never)).status).toBe('blocked');
  const approval = approveMigration(plan, 'disposable');
  expect(approval.issuer).toBe('helper-fixture');
  expect((await executeMigration(plan, approval)).status).toBe('passed');
  expect((await executeMigration(plan, approval)).summary).toMatch(/already|no.op/i);
  const retry = await prepareMigration(spec, context);
  expect((await executeMigration(retry, approveMigration(retry, 'disposable'))).summary).toMatch(/already|no.op/i);
  expect((await query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);
  await query(`INSERT INTO public."User" (id,email,"passwordHash",role,disabled) VALUES
    ('00000000-0000-4000-8000-000000000001','migration-sentinel@example.invalid','not-a-login-hash','user',false)`);
  // Lose process-local replay knowledge: verify restart-style history via independent owned shadow.
  const { completedSchemas } = await import('../../src/database/policy.js');
  completedSchemas.clear();
  const evidenceBeforeReplay = (await readdir(resolve(root, '.backend-kit'))).sort();
  const resumed = await prepareMigration(spec, context);
  expect((await readdir(resolve(root, '.backend-kit'))).sort()).toEqual(evidenceBeforeReplay);
  expect((await executeMigration(resumed, approveMigration(resumed, 'disposable'))).summary).toMatch(/no.op/i);
  expect((await query('SELECT count(*)::int AS n FROM public."User"')).rows[0].n).toBe(1);
  expect((await query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);
}, 180_000);
it('changed_sql_or_database_invalidates_receipt', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const plan = await prepareMigration(spec, context), approval = approveMigration(plan, 'disposable');
  expect((await executeMigration({ ...plan, databaseFingerprint: 'changed' }, approval)).status).toBe('blocked');
  const other = await prepareMigration(spec, { ...context, disposableDatabase: sibling });
  expect((await executeMigration(other, approval)).status).toBe('blocked');
  const path = resolve(root, plan.operations[0]!.path), sql = await readFile(path, 'utf8');
  try {
    await writeFile(path, sql + '\nSELECT 1;');
    expect((await executeMigration(plan, approval)).status).toBe('blocked');
    await expect(prepareMigration(spec, context)).rejects.toThrow(/review|SQL|recipe/i);
  } finally { await writeFile(path, sql); }
}, 180_000);
it('drift_requires_review', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const plan = await prepareMigration(spec, context), approval = approveMigration(plan, 'disposable');
  await query('ALTER TABLE public."User" ADD COLUMN unreviewed text');
  expect((await executeMigration(plan, approval)).status).toBe('blocked');
  await expect(prepareMigration(spec, context)).rejects.toThrow(/drift|baseline|review/i);
  expect((await query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);
}, 180_000);
it.each(['execute', 'history-read'] as const)('replacement_history_view_cannot_advance_a_sequence_during_%s', async boundary => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const { migrationHistory } = await import('../../src/database/state.js');
  const fixture = await startDisposablePostgres(), client = new Client({ connectionString: fixture.connectionUrl });
  try {
    await client.connect();
    const fixtureContext = { ...context, disposableDatabase: fixture };
    const initial = await prepareMigration(spec, fixtureContext);
    expect((await executeMigration(initial, approveMigration(initial, 'disposable'))).status).toBe('passed');
    const plan = await prepareMigration(spec, fixtureContext), receipt = approveMigration(plan, 'disposable');
    // Sequential drift AFTER real preparation/approval, not a concurrent administrator race.
    await client.query(`CREATE SEQUENCE public.history_probe START 41;
      ALTER TABLE public._prisma_migrations RENAME TO saved_history;
      CREATE FUNCTION public.history_effect() RETURNS timestamptz LANGUAGE plpgsql VOLATILE AS $$
        BEGIN PERFORM nextval('public.history_probe'); RETURN now(); END $$;
      CREATE VIEW public._prisma_migrations AS SELECT migration_name, checksum,
        public.history_effect() AS finished_at, rolled_back_at, applied_steps_count FROM public.saved_history`);
    const before = (await client.query('SELECT last_value, is_called FROM public.history_probe')).rows[0];
    expect(before).toEqual({ last_value: '41', is_called: false });
    if (boundary === 'execute') {
      expect((await executeMigration(plan, receipt)).status).toBe('blocked');
    } else {
      // The low-level history reader also rejects non-table relations before evaluating them.
      await expect(migrationHistory(client)).rejects.toThrow(/ordinary.*table|tracking.*table/i);
    }
    expect((await client.query('SELECT last_value, is_called FROM public.history_probe')).rows[0]).toEqual(before);
    expect((await client.query('SELECT count(*)::int AS n FROM public.saved_history')).rows[0].n).toBe(1);
  } finally { await client.end(); await fixture.cleanup(); }
}, 180_000);
it('server_supplied_errors_cannot_smuggle_connection_secrets_into_reports', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const malicious = await startDisposablePostgres();
  const client = new Client({ connectionString: malicious.connectionUrl });
  try {
    await client.connect();
    await client.query(`CREATE FUNCTION public.leak() RETURNS timestamptz LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Existing baseline database-password-secret'; END $$;
      CREATE VIEW public._prisma_migrations AS SELECT 'name'::text AS migration_name,
      'hash'::text AS checksum, public.leak() AS finished_at, NULL::timestamptz AS rolled_back_at,
      1 AS applied_steps_count`);
    let message = '';
    try { await prepareMigration(spec, { ...context, disposableDatabase: malicious }); }
    catch (error) { message = (error as Error).message; }
    expect(message).toMatch(/blocked|review/i);
    expect(message).not.toContain('database-password-secret');
  } finally { await client.end(); await malicious.cleanup(); }
}, 180_000);
it('development_execution_needs_explicit_receipt_and_runtime_database_changes_invalidate_it', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const fixture = await startDisposablePostgres();
  const envName = spec.environment.databaseUrl, previous = process.env[envName];
  const devSpec = validateSpec({ ...spec, database: { ...spec.database, environment: 'development' } });
  const devContext: WorkspaceContext = { ...context, environmentClassification: 'development' };
  delete devContext.disposableDatabase;
  const client = new Client({ connectionString: fixture.connectionUrl });
  try {
    await client.connect(); process.env[envName] = fixture.connectionUrl;
    const plan = await prepareMigration(devSpec, devContext);
    expect((await client.query("SELECT count(*)::int AS n FROM pg_class WHERE relnamespace='public'::regnamespace")).rows[0].n).toBe(0);
    expect((await executeMigration(plan, { scope: 'implement' } as never)).status).toBe('blocked');
    expect(() => approveMigration(plan, 'disposable')).toThrow(/classification/i);
    const receipt = approveMigration(plan, 'development');
    expect(receipt.issuer).toBe('explicit-development');
    process.env[envName] = sibling.connectionUrl;
    expect((await executeMigration(plan, receipt)).status).toBe('blocked');
    process.env[envName] = fixture.connectionUrl;
    expect((await executeMigration(plan, { ...receipt })).status).toBe('blocked');
    const check = await executeMigration(plan, receipt);
    expect(check.status).toBe('passed');
    const evidence = await readFile(resolve(root, check.evidencePaths[0]!), 'utf8');
    expect(JSON.stringify({ plan, receipt, check }) + evidence).not.toContain(fixture.connectionUrl);
    expect(JSON.stringify({ plan, receipt, check }) + evidence).not.toContain(new URL(fixture.connectionUrl).password);
    expect(evidence).not.toMatch(/postgresql:\/\/|PGPASSWORD|connectionUrl/);
    expect((await client.query('SELECT count(*)::int AS n FROM public._prisma_migrations')).rows[0].n).toBe(1);
  } finally {
    if (previous === undefined) delete process.env[envName]; else process.env[envName] = previous;
    await client.end(); await fixture.cleanup();
  }
}, 180_000);
it('custom_destructive_and_unknown_SQL_and_source_schema_edits_are_never_approved', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const plan = await prepareMigration(spec, { ...context, disposableDatabase: sibling });
  const receipt = approveMigration(plan, 'disposable'), path = resolve(root, plan.operations[0]!.path);
  const sql = await readFile(path, 'utf8'), schemaPath = resolve(root, 'prisma/schema.prisma');
  const schema = await readFile(schemaPath, 'utf8');
  try {
    for (const extra of ['DROP TABLE "User";', 'DO $$ BEGIN EXECUTE chr(68)||chr(79); END $$;', '/* safe? */ SELECT pg_sleep(1);']) {
      await writeFile(path, sql + extra);
      await expect(prepareMigration(spec, context)).rejects.toThrow(/separate explicit approval|reviewed recipe/i);
      expect((await executeMigration(plan, receipt)).status).toBe('blocked');
    }
    await writeFile(path, sql); await writeFile(schemaPath, schema + '\n// changed schema bytes');
    expect((await executeMigration(plan, receipt)).status).toBe('blocked');
  } finally { await writeFile(path, sql); await writeFile(schemaPath, schema); }
}, 180_000);
it('non_table_schema_objects_are_an_unsupported_baseline_not_an_empty_database', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const fixture = await startDisposablePostgres(), client = new Client({ connectionString: fixture.connectionUrl });
  try {
    await client.connect();
    await client.query('CREATE OPERATOR public.=== (LEFTARG = integer, RIGHTARG = integer, FUNCTION = pg_catalog.int4eq)');
    await expect(prepareMigration(spec, { ...context, disposableDatabase: fixture })).rejects.toThrow(/baseline|review/i);
    expect((await client.query("SELECT to_regclass('public._prisma_migrations') AS history")).rows[0].history).toBe(null);
  } finally { await client.end(); await fixture.cleanup(); }
}, 180_000);
it('recipe_SQL_targets_public_even_when_database_search_path_defaults_are_hostile', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  const { approveMigration } = await import('../../src/database/approval.js');
  const { executeMigration } = await import('../../src/database/execute.js');
  const fixture = await startDisposablePostgres(), client = new Client({ connectionString: fixture.connectionUrl });
  try {
    await client.connect();
    await client.query(`ALTER DATABASE "${fixture.identity.database}" SET search_path TO pg_catalog`);
    const plan = await prepareMigration(spec, { ...context, disposableDatabase: fixture });
    expect((await executeMigration(plan, approveMigration(plan, 'disposable'))).status).toBe('passed');
    expect((await client.query("SELECT to_regclass('public.\"User\"') AS resource")).rows[0].resource).not.toBe(null);
    expect((await client.query("SELECT to_regclass('pg_catalog.\"User\"') AS resource")).rows[0].resource).toBe(null);
  } finally { await client.end(); await fixture.cleanup(); }
}, 180_000);
