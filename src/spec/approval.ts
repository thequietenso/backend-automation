import { approvalSchema, approvalScopeSchema, type Approval } from '../contracts/approval.js';
import type { BackendSpec } from '../contracts/spec.js';
import { digestSpec } from './render.js';
import { validateSpec } from './validate.js';

/** Receipt construction only. The CLI must obtain human confirmation first. Not an identity proof. */
export function approveSpec(spec: BackendSpec, scope: Approval['scope']): Approval {
  const valid = validateSpec(spec);
  return { specDigest: digestSpec(valid), revision: valid.revision, targetRoot: valid.targetRoot,
    scope: approvalScopeSchema.parse(scope), approvedAt: new Date().toISOString() };
}
export function assertApprovalScope(spec: BackendSpec, approval: Approval, scope: Approval['scope']): void {
  const parsed = approvalSchema.safeParse(approval);
  const valid = validateSpec(spec);
  if (!parsed.success || parsed.data.scope !== scope || parsed.data.revision !== valid.revision
    || parsed.data.targetRoot !== valid.targetRoot || parsed.data.specDigest !== digestSpec(valid)) {
    throw new Error('Approval is missing, invalid, out of scope, or stale; explicit reapproval is required');
  }
}
/** Implementation authority never includes dependency modernization or database authority. */
export function assertApproved(spec: BackendSpec, approval: Approval): void {
  assertApprovalScope(spec, approval, 'implement');
}
