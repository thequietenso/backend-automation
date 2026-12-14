import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import type { WorkspaceContext } from '../contracts/recipe.js';

/** Reject traversal tokens before normalization, even if they would resolve inside the root. */
export function assertRootPath(root: string): void {
  if (!root || root.includes('\0')) throw new Error('Invalid workspace root');
  if (root.split(/[\\/]/).includes('..')) throw new Error('Parent traversal is not allowed');
}
export async function openWorkspace(root: string): Promise<WorkspaceContext> {
  assertRootPath(root);
  let canonical: string;
  try {
    canonical = await realpath(resolve(root));
    if (!(await stat(canonical)).isDirectory()) throw new Error();
  } catch { throw new Error('Workspace root must be an accessible directory'); }
  return {canonicalApprovedRoot: canonical, isolationApproval:false, trustApproval:false,
    baselineInputDigests:{}, allowedOperations:['read'], environmentClassification:'unknown'};
}

export async function assertWorkspaceReadable(context: WorkspaceContext): Promise<void> {
  assertRootPath(context.canonicalApprovedRoot);
  if (!context.allowedOperations.includes('read')) throw new Error('Workspace read permission required');
  if (!isAbsolute(context.canonicalApprovedRoot)) throw new Error('Workspace root must be canonical');
  try {
    if (await realpath(context.canonicalApprovedRoot) !== context.canonicalApprovedRoot) throw new Error();
  } catch { throw new Error('Workspace canonical root changed or is unavailable'); }
}
