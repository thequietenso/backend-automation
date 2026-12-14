import { createHash } from 'node:crypto';
import { access, lstat, link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runCheck, checkDigest } from '../../src/execution/runner.js';
import { redact } from '../../src/execution/redact.js';
import { loadCheckpoint, saveCheckpoint } from '../../src/execution/checkpoint.js';
import { backendChecks } from '../../src/verification/checks.js';
import { validateSpec } from '../../src/spec/validate.js';
import { registeredIntent } from '../../src/execution/manifest.js';
import { postgresStableRecipe } from '../../src/recipes/postgres-stable/index.js';
import { openWorkspace } from '../../src/discovery/workspace.js';
import type { CheckDefinition, ExecutionState } from '../../src/contracts/evidence.js';
import type { WorkspaceContext } from '../../src/contracts/recipe.js';

const roots: string[] = [];
const envNames = ['EXECUTION_TEST_SECRET', 'EXECUTION_TEST_UNLISTED', 'DATABASE_URL'];
afterEach(async () => {
  for (const name of envNames) delete process.env[name];
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'execution-'));
  roots.push(dir);
  const root = join(dir, 'target');
  await mkdir(root);
  const context: WorkspaceContext = { ...await openWorkspace(root), allowedOperations: ['read', 'create', 'execute'],
    trustApproval: true, environmentClassification: 'test' };
  return { dir, root, context };
}
function check(root: string, source = "console.log('checked')", overrides: Partial<CheckDefinition> = {}): CheckDefinition {
  return { id: 'unit-check', executable: process.execPath, argv: ['-e', source], workingDirectory: root,
    environmentAllowlist: [], timeoutMs: 2000, required: true, dependencyLifecycleScripts: false, ...overrides };
}
function approve(definition: CheckDefinition, context: WorkspaceContext): WorkspaceContext {
  return { ...context, executionApproval: { scope: 'implement', checkDigests: { [definition.id]: checkDigest(definition) },
    allowDependencyLifecycleScripts: false } };
}
async function evidence(root: string, paths: string[]) {
  return (await Promise.all(paths.map(path => readFile(join(root, path), 'utf8')))).join('\n');
}
function state(root: string, inputDigests: Record<string, string> = {}): ExecutionState {
  return { version: 1, root, inputDigests, checks: {}, invalidated: false };
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

// A shell-enabled spawn would expand the argument and create the sentinel.
it('persists immutable per-run manifest associations while withholding unsafe legacy argv', async () => {
  const {root,context}=await setup();
  const first=check(root,"console.log('first')");
  const a=await runCheck(first,approve(first,context));
  const second=check(root,"console.log('second');process.exit(17)");
  const b=await runCheck(second,approve(second,context));
  const get=async(result:typeof a)=>{
    const artifact=JSON.parse(await evidence(root,result.evidencePaths));
    expect(artifact.executionManifestPath).toMatch(/^\.backend-kit\/manifest-/);
    const text=await readFile(join(root,artifact.executionManifestPath),'utf8');
    expect(hash(text)).toBe(artifact.executionManifestDigest);
    const manifest=JSON.parse(text);
    expect(manifest.evidencePath).toBe(result.evidencePaths[0]);
    expect(manifest.environment.classification).toBe('test');
    expect(manifest.command).toBe('withheld-unregistered');
    expect(manifest.tool.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(text).not.toContain(root);
    return {artifact,manifest,text};
  };
  const old=await get(a),latest=await get(b);
  expect(old.manifest.definitionDigest).toBe(checkDigest(first));
  expect(latest.manifest.definitionDigest).toBe(checkDigest(second));
  expect(old.artifact.executionManifestPath).not.toBe(latest.artifact.executionManifestPath);
  expect((await get(a)).text).toBe(old.text);
  expect(b.exitCode).toBe(17);
});
it('registered manifests expose symbolic exact intent and reject broken continuation links', async () => {
  const {root,context}=await setup();
  const spec=validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:root});
  const definition=backendChecks(spec)[0]!;
  const result=await runCheck(definition,approve(definition,context));
  expect(result.status).toBe('passed');
  const manifest=JSON.parse(await readFile(join(root,result.executionManifestPath!),'utf8'));
  expect(manifest.command.executable).toBe('NODE');
  expect(manifest.command.workingDirectory).toBe('TARGET_ROOT');
  expect(manifest.command.argv.join(' ')).toContain('TOOL_ROOT');
  expect(manifest.canonicalSpecDigest).toMatch(/^[a-f0-9]{64}$/);
  expect((await loadCheckpoint(root)).invalidated).toBe(false);
  await writeFile(join(root,result.executionManifestPath!),JSON.stringify({...manifest,definitionDigest:'a'.repeat(64)}));
  expect((await loadCheckpoint(root)).invalidated).toBe(true);
});
it('registered recipe commands retain spec provenance without escaped private target paths',async()=>{
  const spec=validateSpec({...JSON.parse(await readFile('fixtures/specs/notes.json','utf8')),targetRoot:'/srv/PRIVATE_PATH_SENTINEL_"quoted/project'});
  const validator=registeredIntent(backendChecks(spec)[0]!)!;
  expect(JSON.stringify(validator.command)).not.toContain('PRIVATE_PATH_SENTINEL_');
  for(const definition of postgresStableRecipe.checks(spec)){
    const intent=registeredIntent(definition);
    expect(intent).toBeDefined();
    expect(intent!.specDigest).toBe(validator.specDigest);
    expect(intent!.command.workingDirectory).toBe('TARGET_ROOT');
  }
});
it('no_shell_interpolation', async () => {
  const { root, context } = await setup();
  const argument = '$(touch SHELL_EXECUTED); `touch SECOND_EXECUTED` * "quoted"';
  const definition = check(root, 'console.log(process.argv[1])', { argv: ['-e', 'console.log(process.argv[1])', argument] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('passed');
  expect(result.exitCode).toBe(0);
  expect(await evidence(root, result.evidencePaths)).toContain(argument.replaceAll('"', '\\"'));
  await expect(access(join(root, 'SHELL_EXECUTED'))).rejects.toThrow();
  await expect(access(join(root, 'SECOND_EXECUTED'))).rejects.toThrow();
  expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
});
it('blocks_unapproved_execution', async () => {
  const { root, context } = await setup();
  const definition = check(root, "require('fs').writeFileSync('EXECUTED','yes')");
  const approved = approve(definition, context);
  const denied: WorkspaceContext[] = [await openWorkspace(root), context,
    { ...approved, allowedOperations: ['read', 'create'] },
    { ...approved, allowedOperations: ['read', 'execute'] },
    { ...approved, trustApproval: false, isolationApproval: false },
    { ...approved, environmentClassification: 'production' },
    { ...approved, environmentClassification: 'unknown' }];
  for (const workspace of denied) {
    const result = await runCheck(definition, workspace);
    expect(result.status).toBe('blocked');
    expect(result.evidencePaths).toEqual([]);
  }
  expect(await readdir(root)).toEqual([]);
});
it('edited_executable_intent_requires_reapproval', async () => {
  const { root, context } = await setup();
  const definition = check(root);
  const approved = approve(definition, context);
  for (const edited of [{ ...definition, argv: ['-e', 'process.exit(7)'] }, { ...definition, environmentAllowlist: ['DATABASE_URL'] },
    { ...definition, timeoutMs: 3000 }, { ...definition, dependencyLifecycleScripts: true }]) {
    expect((await runCheck(edited, approved)).status).toBe('blocked');
  }
  expect(await readdir(root)).toEqual([]);
});
it('dependency_lifecycle_scripts_require_separate_explicit_permission', async () => {
  const { root, context } = await setup();
  const definition = check(root, "require('fs').writeFileSync('LIFECYCLE','yes')", { dependencyLifecycleScripts: true });
  const approved = approve(definition, context);
  expect((await runCheck(definition, approved)).status).toBe('blocked');
  await expect(access(join(root, 'LIFECYCLE'))).rejects.toThrow();
  const allowed = { ...approved, executionApproval: { ...approved.executionApproval!, allowDependencyLifecycleScripts: true } };
  expect((await runCheck(definition, allowed)).status).toBe('passed');
  expect(await readFile(join(root, 'LIFECYCLE'), 'utf8')).toBe('yes');
});
it('enforces_cwd_and_timeout', async () => {
  const { dir, root, context } = await setup();
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await mkdir(join(root, 'child'));
  await symlink(outside, join(root, 'escape'));
  for (const cwd of [outside, join(root, 'escape'), root + '/child/..', 'relative']) {
    const definition = check(root, "require('fs').writeFileSync('ESCAPED','yes')", { workingDirectory: cwd });
    expect((await runCheck(definition, approve(definition, context))).status).toBe('blocked');
  }
  expect(await readdir(outside)).toEqual([]);
  // Assert the real cwd inside the child; persisted diagnostics must not leak its private root.
  const cwdCheck = check(root, `if(process.cwd()!==${JSON.stringify(join(root, 'child'))})process.exit(42);console.log(process.cwd())`, { workingDirectory: join(root, 'child') });
  const cwdResult = await runCheck(cwdCheck, approve(cwdCheck, context));
  expect(cwdResult).toMatchObject({ status: 'passed', exitCode: 0 });
  const cwdEvidence = JSON.parse(await evidence(root, cwdResult.evidencePaths));
  expect(cwdEvidence.stdout).toBe('[REDACTED]/child\n');
  expect(JSON.stringify(cwdEvidence)).not.toContain(root);
  const hanging = check(root, "process.on('SIGTERM',()=>{}); setInterval(()=>{},10)", { timeoutMs: 150 });
  const start = performance.now();
  const result = await runCheck(hanging, approve(hanging, context));
  expect(result.status).toBe('failed');
  expect(result.summary).toMatch(/timeout/i);
  expect(result.exitCode).not.toBe(0);
  expect(performance.now() - start).toBeLessThan(2500);
});
it('timeout_kills_inherited_process_group', async () => {
  const { root, context } = await setup();
  const grandchild = "setTimeout(()=>require('fs').writeFileSync('SURVIVED','yes'),600)";
  const definition = check(root, `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit'});setInterval(()=>{},10)`, { timeoutMs: 150 });
  expect((await runCheck(definition, approve(definition, context))).status).toBe('failed');
  await new Promise(resolve => setTimeout(resolve, 800));
  await expect(access(join(root, 'SURVIVED'))).rejects.toThrow();
});
it('only_passes_allowlisted_environment_without_persisting_values', async () => {
  const { root, context } = await setup();
  process.env.EXECUTION_TEST_SECRET = 'fake-allowed-value';
  process.env.EXECUTION_TEST_UNLISTED = 'fake-unlisted-value';
  const definition = check(root, "if(process.env.EXECUTION_TEST_SECRET!=='fake-allowed-value'||process.env.EXECUTION_TEST_UNLISTED)process.exit(4);console.log(process.env.EXECUTION_TEST_SECRET)",
    { environmentAllowlist: ['EXECUTION_TEST_SECRET'] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('passed');
  const persisted = await evidence(root, result.evidencePaths);
  expect(persisted).toContain('[REDACTED]');
  expect(persisted + JSON.stringify(result)).not.toContain('fake-allowed-value');
  expect(persisted).not.toContain('fake-unlisted-value');
  expect(persisted).not.toContain('environmentAllowlist');
  expect(result.command).toBeUndefined();
});
it('redacts_credentials_before_disk', async () => {
  const { root, context } = await setup();
  const secret = 'fake-credential-DO-NOT-PERSIST';
  process.env.EXECUTION_TEST_SECRET = secret;
  const definition = check(root, "process.stdout.write(process.env.EXECUTION_TEST_SECRET.slice(0,8));setTimeout(()=>{process.stdout.write(process.env.EXECUTION_TEST_SECRET.slice(8));process.stderr.write('token='+process.env.EXECUTION_TEST_SECRET);process.exit(23)},20)",
    { environmentAllowlist: ['EXECUTION_TEST_SECRET'] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  expect(result.exitCode).toBe(23);
  expect(result.evidencePaths).toHaveLength(1);
  const persisted = await evidence(root, result.evidencePaths);
  expect(persisted).toContain('[REDACTED]');
  expect(persisted + JSON.stringify(result)).not.toContain(secret);
  for (const filename of await readdir(join(root, '.backend-kit'))) {
    const path = join(root, '.backend-kit', filename);
    if ((await lstat(path)).isFile()) expect(await readFile(path, 'utf8')).not.toContain(secret);
  }
  const stat = await lstat(join(root, result.evidencePaths[0]!));
  expect(stat.mode & 0o777).toBe(0o600);
});
it('redacts_database_url_in_stderr', async () => {
  const { root, context } = await setup();
  // Not in the allowlist: structure-aware redaction must still remove this connection string.
  const url = 'postgresql://demo:fake%40password@db.invalid:5432/private?password=extra-fake';
  const definition = check(root, `console.error(${JSON.stringify(url)});process.exit(17)`);
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  expect(result.exitCode).toBe(17);
  const all = await evidence(root, result.evidencePaths) + JSON.stringify(result);
  for (const value of [url, 'fake%40password', 'extra-fake', 'private']) expect(all).not.toContain(value);
  expect(all).toContain('[REDACTED]');
});
it('redacts_known_literals_encoded_values_and_common_credential_forms', () => {
  const secret = 'a+b/c"secret';
  const text = `${secret} ${encodeURIComponent(secret)} ${JSON.stringify(secret)} password="fake pass" Authorization: Bearer fake-bearer\n-----BEGIN PRIVATE KEY-----\nfake key\n-----END PRIVATE KEY-----`;
  const result = redact(text, ['', secret]);
  for (const value of [secret, encodeURIComponent(secret), 'fake pass', 'fake-bearer', 'fake key']) expect(result).not.toContain(value);
  expect(redact('safe output', [])).toBe('safe output');
  expect(result).toContain('[REDACTED]');
});
it.each([
  'prefix password=synthetic-suffix tail',
  'top Bearer synthetic-token tail',
  'prefix https://synthetic.invalid/private tail',
  'prefix -----BEGIN PRIVATE KEY-----\nsynthetic-key\n-----END PRIVATE KEY----- tail',
])('redacts_whole_compound_known_secret_before_structural_patterns: %j', secret => {
  for (const variant of [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]) {
    expect(redact(variant, [secret])).toBe('[REDACTED]');
    expect(redact(`safe start | ${variant} | safe end`, [secret])).toBe('safe start | [REDACTED] | safe end');
  }
});
it('redacts_longest_overlapping_known_secret_before_its_shorter_literal', () => {
  const secret = 'top Bearer synthetic-token tail';
  for (const secrets of [['synthetic-token', secret], [secret, 'synthetic-token']]) {
    expect(redact(`${secret} | synthetic-token`, secrets)).toBe('[REDACTED] | [REDACTED]');
  }
});
it.each([
  ['environment', 'prefix password=synthetic-suffix tail'],
  ['runtime', 'prefix password=synthetic-suffix tail'],
  ['environment', 'top Bearer synthetic-token tail'],
  ['runtime', 'top Bearer synthetic-token tail'],
])('persists_only_whole_masks_for_compound_secrets: %s %s', async (source, secret) => {
  const { root, context } = await setup();
  const child = "const secret=process.env.EXECUTION_TEST_SECRET??process.argv[1];process.stdout.write(secret.slice(0,9));setTimeout(()=>{process.stdout.write(secret.slice(9));process.stderr.write(encodeURIComponent(secret)+'\\n'+JSON.stringify(secret).slice(1,-1),()=>process.exit(23))},20)";
  if (source === 'environment') process.env.EXECUTION_TEST_SECRET = secret;
  else context.executionSecrets = [secret];
  const definition = check(root, child, source === 'environment'
    ? { environmentAllowlist: ['EXECUTION_TEST_SECRET'] }
    : { argv: ['-e', child, secret] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  expect(result.exitCode).toBe(23);
  expect(result.evidencePaths).toHaveLength(1);
  const persisted = await evidence(root, result.evidencePaths);
  expect(JSON.parse(persisted)).toMatchObject({ stdout: '[REDACTED]', stderr: '[REDACTED]\n[REDACTED]' });
  let all = persisted + JSON.stringify(result);
  for (const filename of await readdir(join(root, '.backend-kit'))) {
    const path = join(root, '.backend-kit', filename);
    if ((await lstat(path)).isFile()) all += await readFile(path, 'utf8');
  }
  for (const value of [secret, encodeURIComponent(secret), 'prefix', 'synthetic-suffix', 'tail', 'top', 'synthetic-token']) {
    expect(all).not.toContain(value);
  }
});
const intersectingSecrets = [
  { name: 'Bearer prefix', text: 'Bearer synthetic-token-private-tail', secrets: ['Bearer synthetic-token'],
    expected: '[REDACTED]', fragments: ['synthetic-token', 'private-tail'] },
  { name: 'private-key markers', text: '-----BEGIN PRIVATE KEY-----\nsynthetic-sensitive-body\n-----END PRIVATE KEY-----', secrets: ['PRIVATE KEY'],
    expected: '[REDACTED]', fragments: ['PRIVATE KEY', 'synthetic-sensitive-body'] },
  { name: 'URL prefix', text: 'https://synthetic.invalid/private-tail', secrets: ['https://synthetic.invalid'],
    expected: '[REDACTED]', fragments: ['synthetic.invalid', 'private-tail'] },
  { name: 'assignment prefix', text: 'password=synthetic-value-private-tail', secrets: ['password=synthetic-value'],
    expected: '[REDACTED]', fragments: ['synthetic-value', 'private-tail'] },
  { name: 'Bearer left intersection', text: 'synthetic-prefix Bearer synthetic-token', secrets: ['synthetic-prefix Bearer synthetic'],
    expected: '[REDACTED]', fragments: ['synthetic-prefix', 'synthetic-token'] },
  { name: 'Bearer right intersection', text: 'Bearer synthetic-token synthetic-tail', secrets: ['token synthetic-tail'],
    expected: 'Bearer [REDACTED]', fragments: ['synthetic-token', 'synthetic-tail'] },
];
it.each(intersectingSecrets)('unions_original_structural_and_known_spans: $name', ({ text, secrets, expected }) => {
  expect(redact(text, secrets)).toBe(expected);
  expect(redact(`safe start | ${text} | safe end`, secrets)).toBe(`safe start | ${expected} | safe end`);
});
it.each([
  { text: 'synthetic-abcdefghi', secrets: ['synthetic-abc', 'abcdef', 'defghi'] },
  { text: 'synthetic-abababa', secrets: ['synthetic-aba', 'ababa'] },
  { text: 'synthetic%20value-private-tail', secrets: ['synthetic value', 'value-private-tail'] },
  { text: 'synthetic\\"value-private-tail', secrets: ['synthetic"value', 'value-private-tail'] },
])('unions_crossing_and_repeated_known_literal_or_encoded_spans: $text', ({ text, secrets }) => {
  for (const ordered of [secrets, [...secrets].reverse()]) {
    expect(redact(`safe start | ${text} | safe end`, ordered)).toBe('safe start | [REDACTED] | safe end');
  }
});
it.each(intersectingSecrets.flatMap(fixture => ['environment', 'runtime'].map(source => ({ ...fixture, source }))))(
  'persists_only_unioned_original_spans: $source $name', async ({ text, secrets, expected, fragments, source }) => {
    const { root, context } = await setup();
    if (source === 'environment') process.env.EXECUTION_TEST_SECRET = secrets[0];
    else context.executionSecrets = secrets;
    const child = `const text=${JSON.stringify(text)};process.stdout.write(text.slice(0,9));setTimeout(()=>{process.stdout.write(text.slice(9));process.stderr.write(text,()=>process.exit(23))},20)`;
    const definition = check(root, child, { environmentAllowlist: source === 'environment' ? ['EXECUTION_TEST_SECRET'] : [] });
    const result = await runCheck(definition, approve(definition, context));
    expect(result.status).toBe('failed');
    expect(result.exitCode).toBe(23);
    expect(result.evidencePaths).toHaveLength(1);
    const persisted = await evidence(root, result.evidencePaths);
    expect(JSON.parse(persisted)).toMatchObject({ stdout: expected, stderr: expected });
    let all = persisted + JSON.stringify(result);
    for (const filename of await readdir(join(root, '.backend-kit'))) {
      const path = join(root, '.backend-kit', filename);
      if ((await lstat(path)).isFile()) all += await readFile(path, 'utf8');
    }
    for (const fragment of [...secrets, ...fragments]) expect(all).not.toContain(fragment);
  });
it('bounds_output_without_persisting_a_truncated_secret', async () => {
  const { root, context } = await setup();
  process.env.EXECUTION_TEST_SECRET = 'fake-boundary-secret';
  const definition = check(root, "process.stdout.write('x'.repeat(1024*1024)+process.env.EXECUTION_TEST_SECRET);setInterval(()=>{},10)", { environmentAllowlist: ['EXECUTION_TEST_SECRET'] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  expect(result.summary).toMatch(/output/i);
  const contents = await evidence(root, result.evidencePaths);
  expect(Buffer.byteLength(contents)).toBeLessThan(300_000);
  expect(contents).not.toContain('fake-boundary');
});
it('signal_and_spawn_failure_never_pass', async () => {
  const { root, context } = await setup();
  for (const definition of [check(root, "process.kill(process.pid,'SIGTERM')"), check(root, '', { executable: '/nonexistent/backend-kit-test' })]) {
    const result = await runCheck(definition, approve(definition, context));
    expect(result.status).toBe('failed');
    expect(result.exitCode).not.toBe(0);
    expect(result.summary).not.toContain('/nonexistent');
  }
});
it('rejects_invalid_ids_executables_and_time_limits_without_disk_writes', async () => {
  const { root, context } = await setup();
  for (const overrides of [{ id: '../escape' }, { executable: 'node' }, { argv: ['\0'] }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { timeoutMs: 3_600_001 }]) {
    const definition = check(root, '', overrides);
    expect((await runCheck(definition, approve(definition, context))).status).toBe('blocked');
  }
  expect(await readdir(root)).toEqual([]);
});
it('evidence_directory_symlinks_and_hardlinked_checkpoint_are_rejected', async () => {
  const { dir, root, context } = await setup();
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await symlink(outside, join(root, '.backend-kit'));
  const definition = check(root, "require('fs').writeFileSync('EXECUTED','yes')");
  expect((await runCheck(definition, approve(definition, context))).status).toBe('blocked');
  await expect(saveCheckpoint(state(root))).rejects.toThrow(/storage|safe/i);
  expect(await readdir(outside)).toEqual([]);
  await expect(access(join(root, 'EXECUTED'))).rejects.toThrow();
  await rm(join(root, '.backend-kit'));
  await mkdir(join(root, '.backend-kit'), { mode: 0o700 });
  await writeFile(join(outside, 'valuable'), 'do not replace');
  await link(join(outside, 'valuable'), join(root, '.backend-kit', 'checkpoint.json'));
  await expect(saveCheckpoint(state(root))).rejects.toThrow();
  expect(await readFile(join(outside, 'valuable'), 'utf8')).toBe('do not replace');
});
it('checkpoint_symlinks_never_read_or_overwrite_an_outside_target', async () => {
  const { dir, root } = await setup();
  await mkdir(join(root, '.backend-kit'), { mode: 0o700 });
  const outside = join(dir, 'outside.json');
  await writeFile(outside, 'outside-private-content');
  await symlink(outside, join(root, '.backend-kit', 'checkpoint.json'));
  await expect(loadCheckpoint(root)).rejects.toThrow(/checkpoint|storage|safe/i);
  await expect(saveCheckpoint(state(root))).rejects.toThrow();
  expect(await readFile(outside, 'utf8')).toBe('outside-private-content');
});
it('rebound_root_is_blocked', async () => {
  const { dir, root, context } = await setup();
  const definition = check(root);
  await rename(root, join(dir, 'original'));
  await mkdir(join(dir, 'outside'));
  await symlink(join(dir, 'outside'), root);
  expect((await runCheck(definition, approve(definition, context))).status).toBe('blocked');
  expect(await readdir(join(dir, 'outside'))).toEqual([]);
});
it('interrupted_check_is_not_passed', async () => {
  const { root } = await setup();
  const checkpoint = state(root);
  checkpoint.checks['interrupted'] = { definitionDigest: hash('intent'), status: 'running' };
  checkpoint.checks['finished'] = { definitionDigest: hash('other'), status: 'passed' };
  await saveCheckpoint(checkpoint);
  const loaded = await loadCheckpoint(root);
  expect(loaded.checks['interrupted']?.status).toBe('blocked');
  expect(loaded.checks['finished']?.status).toBe('passed');
});
it('changed_inputs_invalidate_checkpoint', async () => {
  const { root } = await setup();
  await writeFile(join(root, 'input.ts'), 'original');
  const checkpoint = state(root, { 'input.ts': hash('original') });
  checkpoint.checks['finished'] = { definitionDigest: hash('intent'), status: 'passed' };
  await saveCheckpoint(checkpoint);
  expect((await loadCheckpoint(root)).checks['finished']?.status).toBe('passed');
  await writeFile(join(root, 'input.ts'), 'changed');
  expect(await loadCheckpoint(root)).toMatchObject({ invalidated: true, checks: {} });
  await rm(join(root, 'input.ts'));
  expect((await loadCheckpoint(root)).invalidated).toBe(true);
});
it('invalidated_checkpoints_can_be_saved_without_reviving_old_passes', async () => {
  const { root } = await setup();
  await writeFile(join(root, 'input.ts'), 'original');
  const checkpoint = state(root, { 'input.ts': hash('original') });
  checkpoint.checks['finished'] = { definitionDigest: hash('intent'), status: 'passed' };
  await saveCheckpoint(checkpoint);
  await writeFile(join(root, 'input.ts'), 'changed');
  const invalidated = await loadCheckpoint(root);
  expect(invalidated).toMatchObject({ invalidated: true, checks: {} });
  await saveCheckpoint(invalidated);
  await writeFile(join(root, 'input.ts'), 'original');
  expect(await loadCheckpoint(root)).toMatchObject({ invalidated: true, checks: {} });
});
it('unclassified_commands_require_explicit_lifecycle_intent', async () => {
  const { root, context } = await setup();
  const definition = check(root, "require('fs').writeFileSync('UNCLASSIFIED','yes')");
  delete (definition as Partial<CheckDefinition>).dependencyLifecycleScripts;
  expect((await runCheck(definition, approve(definition, context))).status).toBe('blocked');
  await expect(access(join(root, 'UNCLASSIFIED'))).rejects.toThrow();
});
it('signal_truncated_output_is_withheld_instead_of_persisting_a_secret_prefix', async () => {
  const { root, context } = await setup();
  process.env.EXECUTION_TEST_SECRET = 'fake-signal-interrupted-credential';
  const definition = check(root, "process.stderr.write(process.env.EXECUTION_TEST_SECRET.slice(0,20),()=>process.kill(process.pid,'SIGTERM'))", { environmentAllowlist: ['EXECUTION_TEST_SECRET'] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  expect(await evidence(root, result.evidencePaths)).not.toContain('fake-signal');
});
it('checkpoint_input_paths_cannot_escape_or_follow_symlinks', async () => {
  const { dir, root } = await setup();
  await writeFile(join(root, 'safe.ts'), 'safe');
  await saveCheckpoint(state(root, { 'safe.ts': hash('safe') }));
  expect((await loadCheckpoint(root)).inputDigests['safe.ts']).toBe(hash('safe'));
  await writeFile(join(dir, 'outside'), 'private');
  await symlink(join(dir, 'outside'), join(root, 'linked'));
  for (const path of ['../outside', '/outside', 'linked', 'a/../b']) {
    await expect(saveCheckpoint(state(root, { [path]: hash('private') }))).rejects.toThrow();
  }
});
it('atomic_checkpoint_replacement_preserves_previous_state_on_invalid_save', async () => {
  const { root } = await setup();
  const checkpoint = state(root);
  checkpoint.checks['saved'] = { definitionDigest: hash('intent'), status: 'failed' };
  await saveCheckpoint(checkpoint);
  const before = await readFile(join(root, '.backend-kit', 'checkpoint.json'), 'utf8');
  await expect(saveCheckpoint({ ...checkpoint, checks: { unsafe: { definitionDigest: 'not-a-digest', status: 'passed' } } })).rejects.toThrow();
  expect(await readFile(join(root, '.backend-kit', 'checkpoint.json'), 'utf8')).toBe(before);
  expect(await readdir(join(root, '.backend-kit'))).toEqual(['checkpoint.json']);
  expect((await lstat(join(root, '.backend-kit', 'checkpoint.json'))).mode & 0o777).toBe(0o600);
});
it('checkpoint_rejects_unexpected_secret_bearing_fields_and_corrupt_data', async () => {
  const { root } = await setup();
  await expect(saveCheckpoint({ ...state(root), secret: 'fake-checkpoint-secret' } as ExecutionState)).rejects.toThrow();
  await mkdir(join(root, '.backend-kit'), { recursive: true, mode: 0o700 });
  await writeFile(join(root, '.backend-kit', 'checkpoint.json'), '{"secret":"fake-checkpoint-secret"}', { mode: 0o600 });
  await expect(loadCheckpoint(root)).rejects.toThrow(/checkpoint/i);
});
it('runner_checkpoints_real_failures_and_refuses_stale_baseline', async () => {
  const { root, context } = await setup();
  await writeFile(join(root, 'input.ts'), 'original');
  context.baselineInputDigests = { 'input.ts': hash('original') };
  const definition = check(root, 'process.exit(9)');
  expect((await runCheck(definition, approve(definition, context))).status).toBe('failed');
  expect((await loadCheckpoint(root)).checks[definition.id]?.status).toBe('failed');
  await writeFile(join(root, 'input.ts'), 'changed');
  const altered = check(root, "require('fs').writeFileSync('EXECUTED','yes')");
  expect((await runCheck(altered, approve(altered, context))).status).toBe('blocked');
  await expect(access(join(root, 'EXECUTED'))).rejects.toThrow();
});

it('atomic_checkpoint_readers_only_observe_complete_replacements', async () => {
  const { root } = await setup();
  const checkpoint = state(root);
  for (let index = 0; index < 750; index++) checkpoint.checks[`check-${index}`] = { definitionDigest: hash(`intent-${index}`), status: 'failed' };
  await saveCheckpoint(checkpoint);
  const path = join(root, '.backend-kit', 'checkpoint.json');
  const before = await lstat(path);
  let done = false, reads = 0;
  const reader = (async () => {
    while (!done) {
      const observed = JSON.parse(await readFile(path, 'utf8')) as ExecutionState;
      expect(Object.keys(observed.checks)).toHaveLength(750);
      expect(['failed', 'passed']).toContain(observed.checks['check-0']?.status);
      reads++;
    }
  })();
  try {
    for (let index = 0; index < 8; index++) {
      checkpoint.checks['check-0']!.status = index % 2 ? 'failed' : 'passed';
      await saveCheckpoint(checkpoint);
      if (index === 0) expect((await lstat(path)).ino).not.toBe(before.ino);
    }
  } finally { done = true; await reader; }
  expect(reads).toBeGreaterThan(1);
  expect(await readdir(join(root, '.backend-kit'))).toEqual(['checkpoint.json']);
});
it('real_interrupted_runner_cannot_leave_a_passed_checkpoint', async () => {
  const { root, context } = await setup();
  const definition = check(root, "require('fs').writeFileSync('child-pid',String(process.pid));setInterval(()=>{},50)", { timeoutMs: 10_000 });
  const approved = approve(definition, context);
  const module = new URL('../../dist/execution/runner.js', import.meta.url).href;
  const orchestrator = spawn(process.execPath, ['--input-type=module', '-e',
    `import {runCheck} from ${JSON.stringify(module)}; await runCheck(${JSON.stringify(definition)},${JSON.stringify(approved)});`], { stdio: 'ignore' });
  const closed = once(orchestrator, 'close');
  let childPid: number | undefined;
  try {
    const deadline = performance.now() + 3000;
    while (!childPid && performance.now() < deadline) {
      try { childPid = Number(await readFile(join(root, 'child-pid'), 'utf8')); } catch { /* Wait for the real child to start. */ }
      if (!childPid) await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(childPid).toBeGreaterThan(1);
    const stored = JSON.parse(await readFile(join(root, '.backend-kit', 'checkpoint.json'), 'utf8')) as ExecutionState;
    expect(stored.checks[definition.id]?.status).toBe('running');
    orchestrator.kill('SIGKILL');
    await closed;
    expect((await loadCheckpoint(root)).checks[definition.id]?.status).toBe('blocked');
    expect((await runCheck(definition, approved)).status).toBe('blocked'); // Stale runner lock fails closed.
    expect((await readdir(join(root, '.backend-kit'))).some(path => path.startsWith('check-'))).toBe(false);
  } finally {
    orchestrator.kill('SIGKILL'); await closed;
    if (childPid) { try { process.kill(-childPid, 'SIGKILL'); } catch { /* Already reaped. */ } }
  }
});
it('concurrent_runner_lock_never_starts_a_second_child', async () => {
  const { root, context } = await setup();
  const definition = check(root, "require('fs').writeFileSync('STARTED','yes');setTimeout(()=>{},250)");
  const approved = approve(definition, context);
  const first = runCheck(definition, approved);
  const deadline = performance.now() + 1500;
  while (performance.now() < deadline) {
    try { await access(join(root, 'STARTED')); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); }
  }
  await access(join(root, 'STARTED'));
  expect((await runCheck(definition, approved)).status).toBe('blocked');
  expect((await first).status).toBe('passed');
});
it('runtime_secrets_and_encoded_output_are_redacted_without_retaining_argv', async () => {
  const { root, context } = await setup();
  context.executionSecrets = ['fake-explicit-runtime-secret'];
  const definition = check(root, "console.error(encodeURIComponent(process.argv[1]));process.exit(5)", {
    argv: ['-e', "console.error(encodeURIComponent(process.argv[1]));process.exit(5)", context.executionSecrets[0]!] });
  const result = await runCheck(definition, approve(definition, context));
  expect(result.status).toBe('failed');
  const persisted = await evidence(root, result.evidencePaths);
  expect(persisted + JSON.stringify(result)).not.toContain('fake-explicit-runtime-secret');
  expect(persisted).toContain('[REDACTED]');
  expect(result.command).toBeUndefined();
});
it('isolation_approval_does_not_require_trust_but_never_implies_execution_approval', async () => {
  const { root, context } = await setup();
  const isolated = { ...context, trustApproval: false, isolationApproval: true };
  const definition = check(root);
  expect((await runCheck(definition, isolated)).status).toBe('blocked');
  expect((await runCheck(definition, approve(definition, isolated))).status).toBe('passed');
});
