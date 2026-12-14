import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile, realpath } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { approveSpec } from '../../src/spec/approval.js';
import { validateSpec } from '../../src/spec/validate.js';
import { runCheck, checkDigest } from '../../src/execution/runner.js';
import type { WorkspaceContext } from '../../src/contracts/recipe.js';
import type { CheckDefinition } from '../../src/contracts/evidence.js';

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/specs/notes.json', import.meta.url), 'utf8'));
const roots: string[] = [];
async function setup() {
  await mkdir('.acceptance', { recursive: true });
  const root = await mkdtemp(resolve('.acceptance/scaffold-')); roots.push(root);
  const spec = validateSpec({ ...fixture, targetRoot: root });
  const context: WorkspaceContext = { canonicalApprovedRoot: root, trustApproval: true, isolationApproval: false,
    baselineInputDigests: {}, allowedOperations: ['read', 'create', 'execute'], environmentClassification: 'disposable' };
  const { planCreate } = await import('../../src/generation/plan.js');
  const { applyChangeSet } = await import('../../src/generation/apply.js');
  const { postgresStableRecipe: recipe } = await import('../../src/recipes/postgres-stable/index.js');
  return { root, spec, context, recipe, planCreate, applyChangeSet, approval: approveSpec(spec, 'implement') };
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe('safe create scaffold (real filesystem and generated processes)', () => {
  it('records npm as toolchain metadata without recursively installing npm itself', async () => {
    const { packageManifest } = await import('../../src/recipes/postgres-stable/scaffold.js');
    const manifest = JSON.parse(packageManifest(fixture.runtime));
    expect(manifest.packageManager).toBe('npm@12.2.2');
    expect(manifest.devDependencies.npm).toBeUndefined();
    expect(manifest.dependencies.npm).toBeUndefined();
  });
  it.each(['^12.2.2', '~12.2.2', '12.2.2'])('emits only the approved compatible narrow runtime ranges: %s', async npm => {
    const s = await setup();
    const spec = { ...s.spec, runtime: { node: '^26.7.0', npm } };
    const plan = await s.planCreate(spec, s.recipe);
    const content = (path: string) => JSON.parse(plan.operations.find(op => op.path === path)!.content);
    expect(content('package.json').engines).toEqual(spec.runtime);
    expect(content('package.json').packageManager).toBe('npm@12.2.2');
    expect(content('package-lock.json').packages[''].engines).toEqual(spec.runtime);
  });
  it.each(['prepare', 'planCreate'])('rejects an envelope-subset runtime excluding the npm pin before %s returns', async entry => {
    const s = await setup();
    const spec = { ...s.spec, runtime: { ...s.spec.runtime, npm: '^12.3.0' } };
    const original = structuredClone(spec);
    await expect(entry === 'prepare' ? s.recipe.prepare(spec) : s.planCreate(spec, s.recipe))
      .rejects.toThrow(/runtime\/dependency intent/i);
    expect(spec).toEqual(original);
    expect(await readdir(s.root)).toEqual([]);
  });
  it('rejects an approved legacy plan excluding the npm pin before application writes', async () => {
    const s = await setup();
    const spec = { ...s.spec, runtime: { ...s.spec.runtime, npm: '^12.3.0' } };
    const { scaffoldOperations } = await import('../../src/recipes/postgres-stable/scaffold.js');
    const { digestSpec } = await import('../../src/spec/render.js');
    // Reproduce the contradictory plan formerly emitted, with a matching fixture receipt.
    const operations = await scaffoldOperations(spec);
    const plan = { sourceSpec: spec, recipeId: s.recipe.id, specDigest: digestSpec(spec), targetRoot: s.root,
      operations, expectedInputDigests: {}, affectedPaths: operations.map(op => op.path) };
    const original = structuredClone(plan);
    await expect(s.applyChangeSet(plan, approveSpec(spec, 'implement'), s.context))
      .rejects.toThrow(/runtime\/dependency intent/i);
    expect(plan).toEqual(original);
    expect(await readdir(s.root)).toEqual([]);
  });
  it('rejects_nonempty_target', async () => {
    const s = await setup();
    await writeFile(`${s.root}/keep.txt`, 'keep');
    await expect(s.planCreate(s.spec, s.recipe)).rejects.toThrow(/nonempty/i);
    expect(await readdir(s.root)).toEqual(['keep.txt']);
  });
  it('rejects_symlinked_output', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await symlink('elsewhere', `${s.root}/src`);
    await expect(s.applyChangeSet(plan, s.approval, s.context)).rejects.toThrow();
    expect(await readdir(s.root)).toEqual(['src']);
    const alias = `${s.root}-alias`; roots.push(alias); await symlink(s.root, alias);
    await expect(s.planCreate({ ...s.spec, targetRoot: alias }, s.recipe)).rejects.toThrow();
  });
  it('refuses_changed_input_digest', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await s.applyChangeSet(plan, s.approval, s.context);
    await writeFile(`${s.root}/src/app.module.ts`, '// user edit\n');
    await expect(s.applyChangeSet(plan, s.approval, s.context)).rejects.toThrow(/input|checkpoint/i);
    expect(await readFile(`${s.root}/src/app.module.ts`, 'utf8')).toBe('// user edit\n');
  });
  it('preserves_existing_env', async () => {
    const s = await setup(); const value = '# private sentinel, never serialized\nDATABASE_URL=\n';
    await writeFile(`${s.root}/.env`, value, { mode: 0o600 });
    const plan = await s.planCreate(s.spec, s.recipe);
    expect(JSON.stringify(plan)).not.toContain('private sentinel');
    await s.applyChangeSet(plan, s.approval, s.context);
    expect(await readFile(`${s.root}/.env`, 'utf8')).toBe(value);
    expect(plan.affectedPaths).not.toContain('.env');
  });
  it('rerun_does_not_duplicate_modules', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    const first = await s.applyChangeSet(plan, s.approval, s.context);
    expect(first.files).toEqual(plan.affectedPaths);
    expect(first.checkpoint.status).toBe('applied');
    const module = await readFile(`${s.root}/src/app.module.ts`, 'utf8');
    const second = await s.applyChangeSet(plan, s.approval, s.context);
    expect(second.files).toEqual([]); expect(second.checkpoint.status).toBe('unchanged');
    expect(await readFile(`${s.root}/src/app.module.ts`, 'utf8')).toBe(module);
    expect(module.match(/imports: \[PrismaModule, AuthModule, ResourcesModule\]/g)).toHaveLength(1);
  });
  it('generated_project_builds', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await s.applyChangeSet(plan, s.approval, s.context);
    const digests = Object.fromEntries(plan.operations.map(op => [op.path, hash(op.type === 'create' ? op.content : op.after)]));
    const install: CheckDefinition = { id: 'scaffold-install', executable: process.execPath,
      argv: [await realpath(process.env.npm_execpath!), 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      workingDirectory: s.root, environmentAllowlist: ['PATH'], timeoutMs: 180_000, required: true, dependencyLifecycleScripts: true };
    const checks = [install, ...s.recipe.checks(s.spec)];
    const context = { ...s.context, baselineInputDigests: digests,
      executionApproval: { scope: 'implement' as const, checkDigests: Object.fromEntries(checks.map(c => [c.id, checkDigest(c)])), allowDependencyLifecycleScripts: true } };
    // Synthetic test receipts authorize this disposable fixture only, not a user's backend.
    for (const check of checks) {
      const result = await runCheck(check, context);
      expect(result.status, `${check.id}: ${JSON.stringify(result)}`).toBe('passed');
    }
    expect(await readFile(`${s.root}/dist/generated/prisma/client.js`, 'utf8')).toContain('PrismaClient');
    const evidence = JSON.parse(await readFile(`${s.root}/.backend-kit/checkpoint.json`, 'utf8'));
    expect(evidence.checks['scaffold-build'].status).toBe('passed');
    // The verification engine executes its own current approved definitions on this real backend.
    // Historical scaffold-test/build status is not substituted for acceptance criteria.
    const { backendChecks, verifyBackend } = await import('../../src/verification/checks.js');
    const { renderCompletion } = await import('../../src/verification/report.js');
    const verification = backendChecks(s.spec);
    const verified = await verifyBackend(s.spec, { ...context, executionApproval: {
      scope: 'implement', checkDigests: Object.fromEntries(verification.map(c => [c.id, checkDigest(c)])),
      allowDependencyLifecycleScripts: true,
    } });
    expect(verified.find(c=>c.id==='spec-valid')).toMatchObject({status:'passed',exitCode:0});
    expect(verified.find(c=>c.id==='build')).toMatchObject({status:'passed',exitCode:0});
    expect(verified.find(c=>c.id==='auth-session')).toMatchObject({required:true,status:'blocked'});
    expect(renderCompletion(verified).complete).toBe(false);
    expect(await readFile(`${s.root}/${verified[0]!.completionReportPath}`, 'utf8')).toContain('# Backend incomplete');
    // Exact startup executable without loading .env; required values must fail before listen/connect.
    const missing: CheckDefinition = { ...install, id: 'missing-env', argv: ['dist/main.js'], dependencyLifecycleScripts: false, timeoutMs: 15_000, environmentAllowlist: [] };
    context.executionApproval.checkDigests[missing.id] = checkDigest(missing);
    const result = await runCheck(missing, context);
    expect(result.status).toBe('failed'); expect(result.exitCode).toBe(1);
    const output = JSON.parse(await readFile(`${s.root}/${result.evidencePaths[0]}`, 'utf8'));
    expect(output.stderr).toContain('Required runtime configuration is missing or invalid');
    expect(output.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
    // A valid configuration with an actual bind failure must not be called invalid configuration.
    const held = createServer();
    await new Promise<void>((resolve, reject) => { held.once('error', error => {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') resolve(); else reject(error);
    }); held.listen(3000, '127.0.0.1', resolve); });
    const secrets = { DATABASE_URL: `postgresql://diagnostic:${randomBytes(32).toString('hex')}@127.0.0.1:1/unused`,
      JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex') };
    try {
      let failure: { code?: number; stdout?: string; stderr?: string } | undefined;
      try { await promisify(execFile)(process.execPath, ['dist/main.js'], { cwd: s.root,
        env: { PATH: process.env.PATH, ...secrets }, timeout: 15_000 }); }
      catch (error) { failure = error as typeof failure; }
      expect(failure?.code).toBe(1);
      expect(failure?.stderr).toContain('Backend initialization or listen failed; startup refused');
      expect(failure?.stderr).not.toContain('configuration is missing or invalid');
      for (const value of Object.values(secrets)) expect((failure?.stdout ?? '') + (failure?.stderr ?? '')).not.toContain(value);
      expect(failure?.stderr).not.toContain('EADDRINUSE');
    } finally { if (held.listening) await new Promise<void>((resolve, reject) => held.close(error => error ? reject(error) : resolve())); }
  }, 240_000);
  it('rejects stale approvals, operation tampering and discovery authority', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    for (const approval of [{ ...s.approval, revision: s.approval.revision + 1 }, { ...s.approval, scope: 'dependency-upgrade' as const }]) {
      await expect(s.applyChangeSet(plan, approval, s.context)).rejects.toThrow(/approval|stale/i);
    }
    const tampered = structuredClone(plan); tampered.operations[0]!.content += '\n// injected';
    await expect(s.applyChangeSet(tampered, s.approval, s.context)).rejects.toThrow(/intent|plan|recipe/i);
    await expect(s.applyChangeSet(plan, s.approval, { ...s.context, allowedOperations: ['read'] })).rejects.toThrow(/authority|approv/i);
    expect(await readdir(s.root)).toEqual([]);
  });
  it('refuses new files introduced after planning without touching them', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await writeFile(`${s.root}/new.txt`, 'user work');
    await expect(s.applyChangeSet(plan, s.approval, s.context)).rejects.toThrow(/nonempty/i);
    expect(await readdir(s.root)).toEqual(['new.txt']);
  });
  it.each(['symlink', 'hardlink'])('rejects unsafe preserved .env: %s', async kind => {
    const s = await setup(); const outside = `${s.root}-outside`; roots.push(outside);
    await writeFile(outside, 'private data');
    if (kind === 'symlink') await symlink(outside, `${s.root}/.env`);
    else { const { link } = await import('node:fs/promises'); await link(outside, `${s.root}/.env`); }
    await expect(s.planCreate(s.spec, s.recipe)).rejects.toThrow();
    expect(await readFile(outside, 'utf8')).toBe('private data');
  });
  it('refuses changed checkpoint intent, interrupted apply, and new input baselines', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await expect(s.applyChangeSet(plan, s.approval, { ...s.context, baselineInputDigests: { 'new.txt': 'a'.repeat(64) } })).rejects.toThrow(/input/i);
    await s.applyChangeSet(plan, s.approval, s.context);
    const path = `${s.root}/.backend-kit/create-checkpoint.json`;
    const checkpoint = JSON.parse(await readFile(path, 'utf8'));
    for (const change of [{ status: 'applying' }, { specDigest: 'a'.repeat(64) }, { planDigest: 'a'.repeat(64) }]) {
      await writeFile(path, JSON.stringify({ ...checkpoint, ...change }), { mode: 0o600 });
      await expect(s.applyChangeSet(plan, s.approval, s.context)).rejects.toThrow(/checkpoint/i);
    }
  });
  it('rejects create authority outside the exact non-production root and trust grant', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    for (const change of [{ canonicalApprovedRoot: `${s.root}-other` }, { environmentClassification: 'production' as const },
      { trustApproval: false, isolationApproval: false }]) {
      await expect(s.applyChangeSet(plan, s.approval, { ...s.context, ...change })).rejects.toThrow(/authority|approv/i);
    }
    expect(await readdir(s.root)).toEqual([]);
  });
  it('rejects changed resource/package intent with the old receipt before writing', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    for (const change of [(p: typeof plan) => { p.sourceSpec.resources[0]!.fields[1]!.validation!.maxLength = 201; },
      (p: typeof plan) => { p.sourceSpec.dependencySelection.packages[0]!.version = '99.0.0'; }]) {
      const changed = structuredClone(plan); change(changed);
      await expect(s.applyChangeSet(changed, s.approval, s.context)).rejects.toThrow(/approval|stale/i);
    }
    expect(await readdir(s.root)).toEqual([]);
  });
  it('does not adopt lookalike files without its checkpoint', async () => {
    const s = await setup(); const plan = await s.planCreate(s.spec, s.recipe);
    await s.applyChangeSet(plan, s.approval, s.context);
    await rm(`${s.root}/.backend-kit/create-checkpoint.json`);
    await expect(s.applyChangeSet(plan, s.approval, s.context)).rejects.toThrow(/nonempty|checkpoint/i);
  });
});
