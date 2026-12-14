import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ownershipScope, supportedProductionInputs } from './scope.js';
import type { BackendSpec } from '../contracts/spec.js';
import { checkIds } from '../contracts/spec.js';
import type { CheckDefinition, CheckResult } from '../contracts/evidence.js';
import type { WorkspaceContext } from '../contracts/recipe.js';
import { validateSpec } from '../spec/validate.js';
import { checkDigest, runCheck } from '../execution/runner.js';
import { registerCheck } from '../execution/manifest.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { ExecutionStorage, openExecutionDirectory } from '../execution/storage.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { disposableConnection } from './postgres.js';
import { renderCompletion } from './report.js';

/** The v1 recipe cannot waive these acceptance obligations by deleting a spec entry. */
export const requiredBackendChecks = checkIds;

/** Trusted registry only. No target npm scripts/configuration or spec command strings are read.
 * The caller reviews these exact definitions, then grants execution/lifecycle authority.
 * Auth/ownership use shipped tool assets, never arbitrary target npm tests.
 */
export function backendChecks(input: BackendSpec): CheckDefinition[] {
  const spec = validateSpec(input);
  const validator = new URL('../../dist/spec/validate.js', import.meta.url).href;
  const script = `import {validateSpec} from ${JSON.stringify(validator)}; validateSpec(${JSON.stringify(spec)});`;
  const build = postgresStableRecipe.checks(spec).find(check => check.id === 'scaffold-build')!;
  const definitions:CheckDefinition[] = [
    { id: 'spec-valid', executable: process.execPath, argv: ['--input-type=module', '-e', script],
      workingDirectory: spec.targetRoot, environmentAllowlist: [], timeoutMs: 10_000, required: true, dependencyLifecycleScripts: false },
    { ...build, id: 'build' },
    ...['auth-session','resource-ownership'].map(id=>({id,executable:process.execPath,
      argv:[fileURLToPath(new URL('../../dist/verification/scoped-check.js',import.meta.url)),JSON.stringify(spec),id],
      workingDirectory:spec.targetRoot,environmentAllowlist:['PATH',...Object.values(spec.environment)],
      timeoutMs:120_000,required:true,dependencyLifecycleScripts:true})),
  ];
  return definitions.map(definition=>registerCheck(definition,spec));
}

function blocked(id: string, summary: string): CheckResult {
  const timestamp = new Date().toISOString();
  return { id, required: true, status: 'blocked', startedAt: timestamp, finishedAt: timestamp, evidencePaths: [], summary };
}

/** Always executes anew: a checkpoint's passing label is never reusable acceptance proof.
 * Validation gates precede ALL commands. This API never reads/connects to a user database.
 */
export async function verifyBackend(input: BackendSpec, workspace: WorkspaceContext): Promise<CheckResult[]> {
  let spec: BackendSpec, context: WorkspaceContext;
  try {
    spec = validateSpec(input);
    const approval = workspace.executionApproval;
    if (!workspace.baselineInputDigests || typeof workspace.baselineInputDigests !== 'object'
      || Array.isArray(workspace.baselineInputDigests) || !Array.isArray(workspace.allowedOperations)
      || (approval !== undefined && (!approval || approval.scope !== 'implement'
        || !approval.checkDigests || typeof approval.checkDigests !== 'object' || Array.isArray(approval.checkDigests)
        || typeof approval.allowDependencyLifecycleScripts !== 'boolean'
        || !Object.entries(approval.checkDigests).every(([id, digest]) => /^[a-z][a-z0-9-]{0,63}$/.test(id)
          && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))))) throw new Error();
    // Do not clone the opaque helper ownership capability; it cannot be reconstructed from JSON.
    context = { ...workspace, baselineInputDigests: { ...workspace.baselineInputDigests },
      allowedOperations: [...workspace.allowedOperations],
      ...(workspace.executionApproval ? { executionApproval: structuredClone(workspace.executionApproval) } : {}) };
    if (spec.targetRoot !== context.canonicalApprovedRoot
      || !['disposable', 'development', 'test'].includes(context.environmentClassification)
      || !(context.trustApproval === true || context.isolationApproval === true)
      || !['read', 'create', 'execute'].every(op => context.allowedOperations.includes(op as 'read' | 'create' | 'execute'))
      || !postgresStableRecipe.supports(spec.dependencySelection)) throw new Error();
    const root = await openExecutionDirectory(context.canonicalApprovedRoot, spec.targetRoot);
    await root.close();
    if (!await inputsMatch(spec.targetRoot, context.baselineInputDigests)) throw new Error();
  } catch {
    return requiredBackendChecks.map(id => blocked(id, 'Verification input, root, environment or authority gate failed; review and reapprove'));
  }
  const requested = new Map(spec.acceptanceChecks.map(check => [check.id, check]));
  const definitions = new Map(backendChecks(spec).map(check => [check.id, check]));
  const results: CheckResult[] = [];
  for (const id of requiredBackendChecks) {
    if (!requested.has(id) || requested.get(id)?.required !== true) {
      results.push(blocked(id, 'Mandatory acceptance check missing or not required in specification')); continue;
    }
    const definition = definitions.get(id);
    if (id==='auth-session'||id==='resource-ownership') {
      let url:string;
      try {
        if(context.environmentClassification!=='disposable'||!context.disposableDatabase)throw new Error();
        url=await disposableConnection(context.disposableDatabase);
      }catch{results.push(blocked(id,'Required helper-owned database unavailable; integration acceptance blocked'));continue;}
      if(results.find(r=>r.id==='build')?.status!=='passed'){
        results.push(blocked(id,'Current production build did not pass; stale compiled output cannot certify acceptance'));continue;
      }
      const production=await supportedProductionInputs(spec,context.projectContractBinding);
      if(!production){results.push(blocked(id,'Unsupported production source/auth binding; unfamiliar authentication remains uncertain'));continue;}
      const unsupported=id==='resource-ownership'?ownershipScope(spec):undefined;
      if(unsupported){results.push(blocked(id,unsupported));continue;}
      // Capability remains in parent. Runtime-only credentials cannot come from caller/.env/PG settings.
      context.baselineInputDigests={...context.baselineInputDigests,...production};
      context.executionEnvironment={PATH:process.env.PATH??'',
        [spec.environment.databaseUrl]:url,[spec.environment.accessTokenSecret]:randomBytes(32).toString('hex'),
        [spec.environment.refreshTokenSecret]:randomBytes(32).toString('hex')};
    }
    if (definition) {
      // Bind build as well as validation to current spec intent without changing command argv.
      // Approval for spec-valid must match even when a saved build checkpoint was passing.
      const validation = definitions.get('spec-valid')!;

      if (context.executionApproval?.checkDigests['spec-valid'] !== checkDigest(validation)) {
        results.push(blocked(id, 'Current specification execution intent needs approval')); continue;
      }
      // runCheck snapshots approval/environment and rehashes the baseline again before/after execution.
      const { disposableDatabase: _capability, ...runnerContext } = context;
      try {
        const result = await runCheck(definition, runnerContext);
        results.push(result);
      } catch {
        // The runner can itself fail during final descriptor cleanup. Never echo
        // that exception or reuse an earlier passing checkpoint as a substitute.
        results.push(blocked(id, 'Execution or cleanup failed; outcome uncertain; inspect evidence and review before retry'));
      }
      continue;
    }
    results.push(blocked(id, 'Required check has no trusted executable definition'));
  }
  let storage: ExecutionStorage | undefined;
  try {
    storage = await ExecutionStorage.open(spec.targetRoot, true);
    if (!storage || !await inputsMatch(spec.targetRoot, context.baselineInputDigests)) throw new Error();
    const name = `completion-${randomUUID()}.md`;
    await storage.atomicWrite(name, renderCompletion(results).markdown, false);
    await storage.close(); storage = undefined;
    for (const result of results) result.completionReportPath = `.backend-kit/${name}`;
  } catch {
    results.push(blocked('completion-report', 'Completion report persistence failed; check evidence retained, review storage and retry'));
  } finally {
    try { await storage?.close(); } catch { /* Failure is already represented, never echo raw diagnostics. */ }
  }
  return results;
}
