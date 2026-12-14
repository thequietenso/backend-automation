import type { Approval } from '../contracts/approval.js';
import type { RepairApproval } from '../contracts/repair.js';
import { applyRepair } from '../inspection/apply.js';
import { repairRecipeId } from '../inspection/changes.js';
import type { ApplyResult, ChangeSet, WorkspaceContext } from '../contracts/recipe.js';
import { assertApproved } from '../spec/approval.js';
import { canonicalJson } from '../spec/render.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { inputsMatch } from '../execution/checkpoint.js';
import { ExecutionStorage } from '../execution/storage.js';
import { createCheckpoint, createOutput, inspectCreateTarget, outputDigests, planDigest } from './target.js';

/** Trusted caller API until orchestration lands. Receipt proves exact spec intent, not identity.
 * Interrupted applications fail closed with an applying checkpoint; no automatic destructive rollback.
 */
export async function applyChangeSet(value: ChangeSet, receipt: Approval | RepairApproval, workspace: WorkspaceContext): Promise<ApplyResult> {
  // Snapshot before awaiting; neither caller nor async hooks may mutate approved intent mid-write.
  const plan = structuredClone(value), approval = structuredClone(receipt), context = structuredClone(workspace);
  if (plan.recipeId === repairRecipeId || plan.repair !== undefined) return applyRepair(plan, approval, context);
  if (approval.scope === 'repair') throw new Error('Repair approval cannot authorize create');
  assertApproved(plan.sourceSpec, approval);
  const expected = await postgresStableRecipe.prepare(plan.sourceSpec);
  if (canonicalJson(plan) !== canonicalJson(expected)) throw new Error('ChangeSet intent differs from registered recipe plan; reapproval required');
  if (context.canonicalApprovedRoot !== plan.targetRoot
    || !['read', 'create'].every(op => context.allowedOperations.includes(op as 'read' | 'create'))
    || !(context.trustApproval === true || context.isolationApproval === true)
    || !['disposable', 'development', 'test'].includes(context.environmentClassification)) {
    throw new Error('Create authority or approved workspace missing');
  }
  if (canonicalJson(context.baselineInputDigests) !== canonicalJson(plan.expectedInputDigests)
    || !await inputsMatch(plan.targetRoot, plan.expectedInputDigests)) throw new Error('Baseline input digests changed');
  const state = await inspectCreateTarget(plan);
  const checkpoint = { path: '.backend-kit/create-checkpoint.json', digest: planDigest(plan) };
  if (state === 'unchanged') return { files: [], checkpoint: { ...checkpoint, status: 'unchanged' } };
  const storage = await ExecutionStorage.open(plan.targetRoot, true);
  if (!storage) throw new Error('Create storage unavailable');
  let unlock: (() => Promise<void>) | undefined;
  try {
    unlock = await storage.lock('create.lock');
    // A second creator cannot reuse a preflight performed before acquiring its lock.
    // inspectCreateTarget would reject our own new storage, so explicitly reject any other entries.
    const { readdir } = await import('node:fs/promises');
    const { fdPath } = await import('../execution/storage.js');
    if ((await readdir(fdPath(storage.rootHandle))).some(name => name !== '.env' && name !== '.backend-kit')
      || (await readdir(fdPath(storage.handle))).some(name => name !== 'create.lock')) throw new Error('Create target became nonempty');
    await storage.atomicWrite('create-checkpoint.json', createCheckpoint(plan, 'applying'), false);
    for (const operation of plan.operations) {
      if (operation.type !== 'create') throw new Error('Create mode refuses patches');
      await createOutput(storage, operation.path, operation.content);
    }
    if (!await inputsMatch(plan.targetRoot, outputDigests(plan))) throw new Error('Created output digests changed');
    await storage.atomicWrite('create-checkpoint.json', createCheckpoint(plan, 'applied'), true);
    return { files: [...plan.affectedPaths], checkpoint: { ...checkpoint, status: 'applied' } };
  } finally { try { await unlock?.(); } finally { await storage.close(); } }
}
