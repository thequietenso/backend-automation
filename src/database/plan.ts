import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BackendSpec } from '../contracts/spec.js';
import type { WorkspaceContext } from '../contracts/recipe.js';
import type { MigrationPlan } from '../contracts/database.js';
import { validateSpec } from '../spec/validate.js';
import { canonicalJson } from '../spec/render.js';
import { generateResources } from '../generation/resources.js';
import { prismaSchema } from '../recipes/postgres-stable/prisma.js';
import { sha256 } from '../generation/target.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { fdPath, openExecutionDirectory } from '../execution/storage.js';
import { disposableConnection, startDisposablePostgres } from '../verification/postgres.js';
import { connect, databaseIdentity, historyDDL, historyInsert, migrationHistory, schemaFingerprint } from './state.js';
import { completedSchemas, migrationDigest, preparedPlans, recipeKey } from './policy.js';

export async function migrationInputs(spec: BackendSpec) {
  const files = generateResources(spec).filter(file => file.path.startsWith('prisma/migrations/'));
  const inputDigests = Object.fromEntries(files.map(file => [file.path, sha256(file.type === 'create' ? file.content : '')]));
  inputDigests['prisma/schema.prisma'] = sha256(prismaSchema(spec));
  const operations = files.filter(file => file.path.endsWith('/migration.sql')).map(file => {
    if (file.type !== 'create') throw new Error('Unsupported migration recipe');
    return { path: file.path, name: file.path.split('/')[2]!, sql: file.content,
      sqlDigest: sha256(file.content), prismaChecksum: createHash('sha256').update(file.content).digest('hex') };
  });
  return { inputDigests, operations };
}
export async function assertMigrationInputs(root: string, inputDigests: Record<string, string>): Promise<void> {
  if (!await inputsMatch(root, inputDigests)) throw new Error('Schema or SQL changed: custom/destructive SQL needs separate explicit approval and a supported reviewed recipe; v1 blocks it');
  const directory = await openExecutionDirectory(root, join(root, 'prisma/migrations'));
  try {
    const expected = [...new Set(Object.keys(inputDigests).filter(path => path.startsWith('prisma/migrations/')).map(path => path.split('/')[2]!))].sort();
    if (canonicalJson((await readdir(fdPath(directory))).sort()) !== canonicalJson(expected)) throw new Error('Migration history files changed; baseline/shadow review required');
    for (const name of expected.filter(name => name !== 'migration_lock.toml')) {
      const child = await openExecutionDirectory(root, join(root, 'prisma/migrations', name));
      try { if (canonicalJson(await readdir(fdPath(child))) !== canonicalJson(['migration.sql'])) throw new Error('Unknown migration files require review'); }
      finally { await child.close(); }
    }
  } finally { await directory.close(); }
}
async function expectedCompletedSchema(plan: MigrationPlan, spec: BackendSpec): Promise<string> {
  const key = recipeKey(plan), known = completedSchemas.get(key);
  if (known) return known;
  // Existing histories need an independently replayed shadow. Provision a new helper-owned
  // database, NEVER borrow a user's shadow URL; its mutations pass through the SAME policy.
  const shadowRoot = await mkdtemp(join(await realpath(tmpdir()), 'backend-kit-shadow-'));
  let db;
  try {
    db = await startDisposablePostgres();
    // Replay evidence must not write into the intended read-only workspace either.
    // Copy only trusted recipe bytes, not target configuration or executable files.
    const shadowSpec = validateSpec({ ...spec, targetRoot: shadowRoot });
    const files = generateResources(shadowSpec).filter(file => file.path.startsWith('prisma/migrations/'));
    files.push({ type: 'create', path: 'prisma/schema.prisma', content: prismaSchema(shadowSpec) });
    for (const file of files) {
      if (file.type !== 'create') throw new Error('Unsupported shadow recipe');
      const path = join(shadowRoot, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.content, { flag: 'wx', mode: 0o600 });
    }
    const shadow = await prepareMigration(shadowSpec, { canonicalApprovedRoot: shadowRoot,
      trustApproval: true, isolationApproval: false, baselineInputDigests: {}, allowedOperations: ['read', 'execute'],
      environmentClassification: 'disposable', disposableDatabase: db });
    const { approveMigration } = await import('./approval.js');
    const { executeMigration } = await import('./execute.js');
    const result = await executeMigration(shadow, approveMigration(shadow, 'disposable'));
    if (result.status !== 'passed' || !completedSchemas.has(key)) throw new Error('Shadow replay blocked; obtain manual baseline review');
    return completedSchemas.get(key)!;
  } finally { try { await db?.cleanup(); } finally { await rm(shadowRoot, { recursive: true, force: true }); } }
}
/** Read-only on the intended target. Never invokes target config, scripts or target binaries.
 * Only registered initial recipe SQL is supported, including its reviewed auth trigger. */
export async function prepareMigration(input: BackendSpec, context: WorkspaceContext): Promise<MigrationPlan> {
  const spec = validateSpec(input), classification = context.environmentClassification;
  if (!['disposable', 'development'].includes(classification)) throw new Error('Database environment classification is blocked; only explicit development or helper disposable is supported');
  const fixture = classification === 'disposable';
  if (!fixture && spec.database.environment !== 'development') throw new Error('Specification and database environment classification disagree');
  if (spec.targetRoot !== context.canonicalApprovedRoot || !context.allowedOperations.includes('read')) throw new Error('Migration preparation requires approved canonical read scope');
  if (spec.database.schema !== 'public') throw new Error('Unsupported schema: public recipe only; obtain separate schema/baseline review');
  const db = context.disposableDatabase;
  if (fixture && !db) throw new Error('Disposable classification needs helper-owned fixture authority, not a connection string');
  const url = fixture ? () => disposableConnection(db!) : async () => {
    const value = process.env[spec.environment.databaseUrl];
    if (!value) throw new Error('Runtime database connection missing');
    return value;
  };
  const { inputDigests, operations } = await migrationInputs(spec);
  await assertMigrationInputs(spec.targetRoot, inputDigests);
  let client;
  try {
    const value = await url(); client = await connect(value);
    await client.query('BEGIN READ ONLY');
    const databaseFingerprint = await databaseIdentity(client, value);
    const state = await schemaFingerprint(client, value), history = await migrationHistory(client);
    await client.query('COMMIT');
    const plan: MigrationPlan = { version: 1, recipeId: 'postgres-stable-initial-v1', specDigest: sha256(canonicalJson(spec)),
      targetRoot: spec.targetRoot, classification: classification as 'disposable' | 'development', databaseFingerprint,
      schema: 'public', sourceSchemaDigest: inputDigests['prisma/schema.prisma']!, baselineFingerprint: state.fingerprint,
      migrationHistory: history, operations, tracking: { createTableSql: historyDDL, insertSql: historyInsert },
      destructive: false, mode: state.empty ? 'fresh' : 'already-applied', digest: '' };
    let completedFingerprint: string | undefined;
    if (!state.empty) {
      if (canonicalJson(history) !== canonicalJson(operations.map(op => ({ name: op.name, checksum: op.prismaChecksum })))) {
        throw new Error('Existing baseline or migration history is unsupported; review/baseline manually using a separately approved shadow (never reset/push/force)');
      }
      completedFingerprint = await expectedCompletedSchema(plan, spec);
      if (state.fingerprint !== completedFingerprint) throw new Error('Schema drift requires baseline review; no mutation attempted');
    }
    plan.digest = migrationDigest(plan);
    // Frozen exact SQL is reviewable, but no runtime connection is serializable in this plan.
    for (const operation of operations) Object.freeze(operation);
    for (const item of history) Object.freeze(item);
    Object.freeze(operations); Object.freeze(history); Object.freeze(plan.tracking); Object.freeze(plan);
    preparedPlans.set(plan, { spec, inputDigests, url, fixture, ...(completedFingerprint ? { completedFingerprint } : {}),
      stillAllowed: () => context.environmentClassification === classification && context.canonicalApprovedRoot === spec.targetRoot
        && context.allowedOperations.includes('execute') && (context.trustApproval || context.isolationApproval) });
    return plan;
  } catch {
    throw new Error('Migration preparation blocked: drift/baseline/history or connection/schema inspection/shadow replay requires review. Check PostgreSQL 17/pg_dump 17, public-only schema, completed matching history and helper Docker availability; unsupported baselines need separate manual review, never reset/push/force (raw diagnostics withheld)');
  } finally { await client?.end().catch(() => undefined); }
}
