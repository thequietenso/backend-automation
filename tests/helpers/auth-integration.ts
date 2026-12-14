import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import type { BackendSpec } from '../../src/contracts/spec.js';
import { redact } from '../../src/execution/redact.js';
const exec = promisify(execFile);
export function authIntegration(cases: string[], profile: string, amend?: (spec: BackendSpec) => void,
  options: { fixture?: string; harness?: string; evidence?: string; toolOwnedHarness?:boolean } = {}): void {
  describe(profile, () => {
    let db: DisposableDatabase | undefined, root: string | undefined;
    let env: NodeJS.ProcessEnv;
    const evidence = resolve(options.evidence ?? '.acceptance/auth-evidence', profile);
    beforeAll(async () => {
      await mkdir(evidence, { recursive: true });
      root = await mkdtemp(resolve('.acceptance/auth-'));
      const fixture = JSON.parse(await readFile(options.fixture ?? 'fixtures/specs/notes.json', 'utf8'));
      const spec = validateSpec({ ...fixture, targetRoot: root });
      if (amend) { amend(spec); spec.revision++; }
      validateSpec(spec);
      const plan = await planCreate(spec, postgresStableRecipe);
      await applyChangeSet(plan, approveSpec(spec, 'implement'), { canonicalApprovedRoot: root,
        trustApproval: true, isolationApproval: false, baselineInputDigests: {}, allowedOperations: ['read', 'create', 'execute'], environmentClassification: 'disposable' });
      const npm = await realpath(process.env.npm_execpath!);
      const run = async (args: string[]) => {
        try { return await exec(process.execPath, [npm, ...args], {
          cwd: root, env: { PATH: process.env.PATH }, timeout: 180_000, maxBuffer: 1024 * 1024 }); }
        catch (e) {
          const result = e as { stdout?: string; stderr?: string };
          const safe = redact((result.stdout ?? '') + (result.stderr ?? ''), []);
          await writeFile(`${evidence}/setup-failure.log`, safe);
          throw new Error(safe);
        }
      };
      const install = await run(['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
      const build = await run(['run', 'build']);
      await writeFile(`${evidence}/auth-build.log`, redact(install.stdout + build.stdout, []));
      let harness=await readFile(options.harness ?? 'tests/helpers/auth-acceptance.mjs', 'utf8');
      if(options.toolOwnedHarness)harness=harness.replace('__SCOPED_TOOL__',JSON.stringify(resolve('dist/verification/scoped-check.js'))).replace('__SCOPED_SPEC__',JSON.stringify(spec));
      await writeFile(`${root}/tests/auth-acceptance.mjs`,harness);
      db = await startDisposablePostgres();
      await writeFile(`${evidence}/auth-database.json`, JSON.stringify({ identity: db.identity, running: await db.isRunning() }, null, 2));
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
          await writeFile(`${evidence}/auth-cleanup.json`, JSON.stringify({ identity: db.identity, running: false, cleanup: 'confirmed' }, null, 2)); }
      } finally { if (root) await rm(root, { recursive: true, force: true }); }
    }, 180_000);
    for (const name of cases) it(name, async () => {
      let output = '', error: unknown;
      try {
        const result = await exec(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=^${name}$`, 'tests/auth-acceptance.mjs'], {
          cwd: root, env, timeout: 60_000, maxBuffer: 512 * 1024 });
        output = result.stdout + result.stderr;
      } catch (e) { const result = e as { stdout?: string; stderr?: string }; output = (result.stdout ?? '') + (result.stderr ?? ''); error = e; }
      const credentialLeak = /passwordHash|tokenHash|\b[a-f0-9]{64}\b|\$argon2id\$|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}/.test(output)
        || ['acceptance-only-Strong-password-456!', 'new-password-Strong-987!', ...Object.values(env).filter((v): v is string => Boolean(v) && v !== process.env.PATH)].some(value => output.includes(value));
      output = redact(output, [...Object.values(env).filter((v): v is string => Boolean(v)), 'acceptance-only-Strong-password-456!', 'new-password-Strong-987!']);
      output = output.replace(/\b[a-f0-9]{64}\b/g, '[REDACTED_DIGEST]').replace(/\$argon2id\$[^\s"']+/g, '[REDACTED_HASH]').replace(/[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}/g, '[REDACTED_REFRESH]');
      output = output.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
      await writeFile(`${evidence}/${name}.log`, output);
      expect(credentialLeak, 'Acceptance process emitted a credential; sanitized evidence retained').toBe(false);
      expect(error ? output : undefined).toBeUndefined();
      expect(output).toContain('# pass 1'); expect(output).toContain('# fail 0');
    }, 90_000);

  });
}
