import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { realpath, type FileHandle } from 'node:fs/promises';
import type { CheckDefinition, CheckResult, ExecutionState } from '../contracts/evidence.js';
import type { WorkspaceContext } from '../contracts/recipe.js';
import { checkIdPattern, inputsMatch, loadCheckpoint, saveCheckpoint } from './checkpoint.js';
import { redact } from './redact.js';
import { registeredIntent, toolIdentity } from './manifest.js';
import { ExecutionStorage, fdPath, openExecutionDirectory, STORAGE_DIRECTORY } from './storage.js';

const MAX_OUTPUT_BYTES = 256 * 1024; // combined stdout + stderr, in memory only until redacted
const MAX_TIMEOUT_MS = 60 * 60 * 1000;

/** Semantic command intent, including cwd, env names, bounds and lifecycle permission category.
 * Trusted callers obtain confirmation BEFORE putting this digest in executionApproval.
 */
export function checkDigest(check: CheckDefinition): string {
  return createHash('sha256').update(JSON.stringify({
    id: check.id, executable: check.executable, argv: check.argv, workingDirectory: check.workingDirectory,
    environmentAllowlist: check.environmentAllowlist, timeoutMs: check.timeoutMs, required: check.required,
    dependencyLifecycleScripts: check.dependencyLifecycleScripts ?? false,
  })).digest('hex');
}

function approved(check: CheckDefinition, context: WorkspaceContext): boolean {
  return checkIdPattern.test(check.id) && isAbsolute(check.executable) && !check.executable.includes('\0')
    && Array.isArray(check.argv) && check.argv.every(arg => typeof arg === 'string' && !arg.includes('\0'))
    && Buffer.byteLength(check.argv.join('')) <= 128 * 1024
    && Array.isArray(check.environmentAllowlist) && check.environmentAllowlist.length <= 1024
    && check.environmentAllowlist.every(name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    && Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 && check.timeoutMs <= MAX_TIMEOUT_MS
    && typeof check.required === 'boolean'
    && typeof check.dependencyLifecycleScripts === 'boolean'
    && ['read', 'create', 'execute'].every(operation => context.allowedOperations.includes(operation as 'read' | 'create' | 'execute'))
    && (context.trustApproval === true || context.isolationApproval === true)
    && ['disposable', 'development', 'test'].includes(context.environmentClassification)
    && context.executionApproval?.scope === 'implement'
    && Object.hasOwn(context.executionApproval.checkDigests, check.id)
    && context.executionApproval.checkDigests[check.id] === checkDigest(check)
    && (!check.dependencyLifecycleScripts || context.executionApproval.allowDependencyLifecycleScripts === true);
}

interface Outcome { code: number | null; summary: string; passed: boolean; stdout: string; stderr: string; }

/** Real children only. A timeout/output breach kills the POSIX process group with SIGKILL.
 * This also bounds inherited pipes; intentionally detached descendants require external isolation.
 */
async function execute(check: CheckDefinition, cwd: FileHandle, env: NodeJS.ProcessEnv): Promise<Outcome> {
  return new Promise(resolve => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(check.executable, check.argv, { cwd: fdPath(cwd), env, shell: false,
        detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ code: null, summary: 'Child process could not start', passed: false, stdout: '', stderr: '' });
      return;
    }
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let bytes = 0, finished = false, failure: string | undefined;
    let forced: ReturnType<typeof setTimeout> | undefined;
    const kill = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* Already reaped. */ } }
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(forced);
      // A signal can interrupt output mid-credential even below the byte bound.
      if (signal || failure) { stdout.length = 0; stderr.length = 0; }
      kill();
      child.stdout?.destroy(); child.stderr?.destroy();
      resolve({ code, passed: !failure && code === 0 && signal === null,
        summary: failure ?? (signal ? 'Child terminated by signal' : code === 0 ? 'Check passed' : 'Child process failed'),
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    };
    const stop = (reason: string) => {
      if (finished || failure) return;
      failure = reason;
      // Never persist a cut prefix of a secret, including timeout-truncated output.
      stdout.length = 0; stderr.length = 0;
      kill();
      forced = setTimeout(() => finish(null, 'SIGKILL'), 250);
    };
    const collect = (chunks: Buffer[], data: Buffer) => {
      if (finished || failure) return;
      bytes += data.length;
      if (bytes > MAX_OUTPUT_BYTES) stop('Output limit exceeded; output withheld');
      else chunks.push(data);
    };
    const timer = setTimeout(() => stop('Check timeout exceeded; output withheld'), check.timeoutMs);
    child.stdout?.on('data', (data: Buffer) => collect(stdout, data));
    child.stderr?.on('data', (data: Buffer) => collect(stderr, data));
    child.on('error', () => { failure = 'Child process could not start'; finish(null, null); });
    child.on('close', finish);
  });
}

/** No CLI exposure yet. Approval/context/definitions come only from trusted orchestration,
 * never from inventory or arbitrary BackendSpec command strings. This is NOT a sandbox.
 */
export async function runCheck(definition: CheckDefinition, workspace: WorkspaceContext): Promise<CheckResult> {
  const startedAt = new Date().toISOString();
  const result: CheckResult = { id: 'withheld-check', required: true, status: 'blocked', startedAt,
    finishedAt: startedAt, evidencePaths: [], summary: 'Execution not approved or unsafe' };
  let storage: ExecutionStorage | undefined, cwd: FileHandle | undefined, unlock: (() => Promise<void>) | undefined;
  try {
    // Snapshot before the first await: approval cannot race caller mutations of executable intent.
    const registered = registeredIntent(definition);
    const check = structuredClone(definition), context = structuredClone(workspace);
    const env: NodeJS.ProcessEnv = Object.create(null) as NodeJS.ProcessEnv;
    const source = context.executionEnvironment ?? process.env;
    for (const name of check.environmentAllowlist) if (Object.hasOwn(source, name)) env[name] = source[name];
    const secrets = [...Object.values(env).filter((value): value is string => !!value), ...context.executionSecrets ?? []];
    if (Buffer.byteLength(secrets.join('')) > 1024 * 1024) return result;
    if (checkIdPattern.test(check.id) && redact(check.id, secrets) === check.id) result.id = check.id;
    result.required = check.required === true;
    if (!approved(check, context) || result.id === 'withheld-check'
      || [context.canonicalApprovedRoot, ...Object.keys(context.baselineInputDigests)].some(value => redact(value, secrets) !== value)) return result;
    cwd = await openExecutionDirectory(context.canonicalApprovedRoot, check.workingDirectory);
    if (!await inputsMatch(context.canonicalApprovedRoot, context.baselineInputDigests)) return result;
    storage = await ExecutionStorage.open(context.canonicalApprovedRoot, true);
    if (!storage) return result;
    unlock = await storage.lock('runner.lock');
    const tool = await toolIdentity();
    const filename = `check-${randomUUID()}.json`;
    const manifestName = `manifest-${randomUUID()}.json`;
    const evidencePaths = [`${STORAGE_DIRECTORY}/${filename}`];
    const manifest = {version:1,recordedAt:startedAt,id:check.id,definitionDigest:checkDigest(check),
      command:registered?.command??'withheld-unregistered',canonicalSpecDigest:registered?.specDigest??null,
      baselineInputDigests:context.baselineInputDigests,tool,
      environment:{names:[...check.environmentAllowlist].sort(),classification:context.environmentClassification},
      evidencePath:evidencePaths[0]};
    const manifestText=JSON.stringify(manifest)+'\n';
    // Exact known-secret check, not a heuristic excuse to persist arbitrary legacy argv.
    if(secrets.some(secret=>manifestText.includes(secret)))throw new Error();
    await storage.atomicWrite(manifestName,manifestText,false);
    result.executionManifestPath=`${STORAGE_DIRECTORY}/${manifestName}`;
    result.executionManifestDigest=createHash('sha256').update(manifestText).digest('hex');
    const previous = await loadCheckpoint(context.canonicalApprovedRoot);
    const sameInputs = JSON.stringify(Object.entries(previous.inputDigests).sort()) === JSON.stringify(Object.entries(context.baselineInputDigests).sort());
    const state: ExecutionState = { version: 1, root: context.canonicalApprovedRoot, inputDigests: context.baselineInputDigests,
      checks: sameInputs && !previous.invalidated ? previous.checks : {}, invalidated: false };
    state.checks[check.id] = { definitionDigest: checkDigest(check), status: 'running' };
    await saveCheckpoint(state);
    await storage.verify();
    if (await realpath(fdPath(cwd)) !== check.workingDirectory) throw new Error();
    const outcome = await execute(check, cwd, env);
    if((await toolIdentity()).digest!==tool.digest)throw new Error();
    await storage.verify();
    if (!await inputsMatch(context.canonicalApprovedRoot, context.baselineInputDigests)) throw new Error();
    result.finishedAt = new Date().toISOString();
    result.status = outcome.passed ? 'passed' : 'failed';
    result.summary = outcome.summary;
    if (outcome.code !== null) result.exitCode = outcome.code;
    const outputRedactions = [...secrets, context.canonicalApprovedRoot, homedir()];
    const sanitized = { stdout: redact(outcome.stdout, outputRedactions), stderr: redact(outcome.stderr, outputRedactions) };
    if (Buffer.byteLength(sanitized.stdout) + Buffer.byteLength(sanitized.stderr) > MAX_OUTPUT_BYTES) {
      sanitized.stdout = ''; sanitized.stderr = '[Sanitized output exceeded persistence bound; withheld]';
    }
    // Immutable check -> immutable manifest -> definition/spec/source/input associations.
    await storage.atomicWrite(filename, JSON.stringify({ ...result, evidencePaths, ...sanitized }) + '\n', false);
    result.evidencePaths = evidencePaths;
    state.checks[check.id] = { definitionDigest: checkDigest(check), status: result.status,
      executionManifestPath:result.executionManifestPath,executionManifestDigest:result.executionManifestDigest,evidencePath:evidencePaths[0] };
    await saveCheckpoint(state);
  } catch {
    result.status = 'blocked'; result.summary = 'Execution storage, input, or permission gate failed; inspect any retained evidence';
    if (!result.evidencePaths.length) delete result.exitCode;
  } finally {
    const cleanupFailed = () => {
      // A post-child cleanup fault must not erase already persisted sanitized evidence.
      result.status = 'blocked'; result.summary = 'Execution storage cleanup failed; inspect retained evidence';
    };
    try { await unlock?.(); } catch { cleanupFailed(); }
    try { await cwd?.close(); } catch { cleanupFailed(); }
    try { await storage?.close(); } catch { cleanupFailed(); }
    result.finishedAt = new Date().toISOString();
  }
  return result;
}
