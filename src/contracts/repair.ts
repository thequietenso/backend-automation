import type { GapReport } from './gaps.js';
import type { ChangeSet } from './recipe.js';

/** Full-file replacement supplied by the agent, never an executable instruction. */
export interface ProposedPatch {
  path: string;
  expectedDigest: string;
  replacement: string;
  requirementIds: string[];
}
export interface RepairIntent { report: GapReport; patches: ProposedPatch[]; }
export interface RepairReview {
  version: 1;
  plan: ChangeSet;
  changeSetDigest: string;
  specDigest: string;
  targetRoot: string;
  baselineDigest: string;
  requirementIds: string[];
}
/** Local intent guard, not a signed identity proof. Construct only after exact review. */
export interface RepairApproval {
  scope: 'repair';
  changeSetDigest: string;
  specDigest: string;
  targetRoot: string;
  baselineDigest: string;
  requirementIds: string[];
  approvedAt: string;
}
export interface RepairBackup {
  path: string;
  digest: string;
  changeSetDigest: string;
}
