import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startDisposablePostgres, migrateDisposablePostgres, type DisposableDatabase } from '../../src/verification/postgres.js';
import { planCreate } from '../../src/generation/plan.js';
import { applyChangeSet } from '../../src/generation/apply.js';
import { postgresStableRecipe } from '../../src/recipes/postgres-stable/index.js';
import { validateSpec } from '../../src/spec/validate.js';
import { approveSpec } from '../../src/spec/approval.js';
import { redact } from '../../src/execution/redact.js';
const exec = promisify(execFile);
let db: DisposableDatabase | undefined, root: string | undefined;
let env: NodeJS.ProcessEnv;
const evidence = resolve('.acceptance/notes-evidence');
const cases = ['schema_and_migration_are_backed_by_postgresql', 'creates_note_and_reads_persisted_record', 'owner_relation_is_required', 'rejects_invalid_title',
  'does_not_return_internal_fields', 'production_routes_are_closed_without_a_test_DI_override',
  'read_is_owner_scoped_and_missing_or_invalid_ids_are_safe'];
beforeAll(async () => {
  await mkdir(evidence, { recursive: true });
  root = await mkdtemp(resolve('.acceptance/notes-'));
  const fixture = JSON.parse(await readFile('fixtures/specs/notes.json', 'utf8'));
  const spec = validateSpec({ ...fixture, targetRoot: root });
  const plan = await planCreate(spec, postgresStableRecipe);
  await applyChangeSet(plan, approveSpec(spec, 'implement'), { canonicalApprovedRoot: root,
    trustApproval: true, isolationApproval: false, baselineInputDigests: {}, allowedOperations: ['read', 'create', 'execute'], environmentClassification: 'disposable' });
  const npm = await realpath(process.env.npm_execpath!);
  const run = async (args: string[]) => exec(process.execPath, [npm, ...args], {
    cwd: root, env: { PATH: process.env.PATH }, timeout: 180_000, maxBuffer: 1024 * 1024 });
  const install = await run(['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
  // Test-only framework installed solely in the disposable harness, never in the generated recipe.
  await run(['install', '--no-save', '--package-lock=false', '--ignore-scripts', '--no-audit', '--no-fund', '@nestjs/testing@12.5.1']);
  const build = await run(['run', 'build']);
  await writeFile(`${evidence}/notes-build.log`, redact(install.stdout + build.stdout, []));
  await writeFile(`${root}/tests/notes-acceptance.mjs`, await readFile('tests/helpers/notes-acceptance.mjs', 'utf8'));
  db = await startDisposablePostgres();
  await writeFile(`${evidence}/notes-database.json`, JSON.stringify({ identity: db.identity, running: await db.isRunning() }, null, 2));
  const projectConfig = await readFile(`${root}/prisma.config.ts`, 'utf8');
  await writeFile(`${root}/prisma.config.ts`, "throw new Error('Target configuration must never execute during a helper-only migration');\n");
  try {
    await migrateDisposablePostgres(db, root, spec);
    // Reapplying a deploy must be non-destructive/idempotent on this helper-owned database.
    await migrateDisposablePostgres(db, root, spec);
    expect((await readdir(root)).filter(name => name.startsWith('.backend-kit-disposable-'))).toEqual([]);
  } finally { await writeFile(`${root}/prisma.config.ts`, projectConfig); }
  env = { PATH: process.env.PATH, DATABASE_URL: db.connectionUrl,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex') };
}, 420_000);
afterAll(async () => {
  try {
    if (db) { await db.cleanup(); expect(await db.isRunning()).toBe(false);
      await writeFile(`${evidence}/notes-cleanup.json`, JSON.stringify({ identity: db.identity, running: false, cleanup: 'confirmed' }, null, 2)); }
  } finally { if (root) await rm(root, { recursive: true, force: true }); }
}, 180_000);
for (const name of cases) it(name, async () => {
  let output = '', error: unknown;
  try {
    const result = await exec(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=^${name}$`, 'tests/notes-acceptance.mjs'], {
      cwd: root, env, timeout: 60_000, maxBuffer: 512 * 1024 });
    output = result.stdout + result.stderr;
  } catch (e) { const result = e as { stdout?: string; stderr?: string }; output = (result.stdout ?? '') + (result.stderr ?? ''); error = e; }
  output = redact(output, Object.values(env).filter((v): v is string => Boolean(v)));
  await writeFile(`${evidence}/${name}.log`, output);
  expect(error ? output : undefined).toBeUndefined();
  expect(output).toContain('# pass 1'); expect(output).toContain('# fail 0');
}, 90_000);
