import type { BackendSpec } from '../contracts/spec.js';
import type { DatabaseApproval, MigrationPlan } from '../contracts/database.js';
import { canonicalJson } from '../spec/render.js';
import { sha256 } from '../generation/target.js';
export interface PreparedMigration {
  spec: BackendSpec;
  inputDigests: Record<string, string>;
  url: () => Promise<string>;
  stillAllowed: () => boolean;
  fixture: boolean;
  completedFingerprint?: string;
}
export const preparedPlans = new WeakMap<MigrationPlan, PreparedMigration>();
export const issuedApprovals = new WeakMap<DatabaseApproval, MigrationPlan>();
export const completedSchemas = new Map<string, string>();
export function migrationDigest(plan: Omit<MigrationPlan, 'digest'> | MigrationPlan): string {
  const { digest: _digest, ...body } = plan as MigrationPlan;
  return sha256(canonicalJson(body));
}
export const recipeKey = (plan: MigrationPlan): string => sha256(canonicalJson({
  schema: plan.sourceSchemaDigest, operations: plan.operations,
}));
export function assertPrepared(plan: MigrationPlan): PreparedMigration {
  const descriptor = preparedPlans.get(plan);
  if (!descriptor || plan.digest !== migrationDigest(plan) || !descriptor.stillAllowed()) throw new Error('Migration requires an unchanged prepared plan and permitted environment classification');
  return descriptor;
}
