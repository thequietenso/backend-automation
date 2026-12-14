import type { DatabaseApproval, MigrationPlan } from '../contracts/database.js';
import { assertPrepared, issuedApprovals } from './policy.js';

/** Calling this is an explicit local human-intent action for development, not an identity
 * proof. Disposable receipts are strictly helper-fixture authorization, never operator approval.
 * v1 supports no destructive recipe: ordinary approval cannot authorize custom/destructive SQL. */
export function approveMigration(plan: MigrationPlan, classification: 'disposable' | 'development'): DatabaseApproval {
  const descriptor = assertPrepared(plan);
  if (classification !== plan.classification || (classification === 'disposable' && !descriptor.fixture)) {
    throw new Error('Database approval classification differs from prepared plan or helper fixture authority');
  }
  if (plan.destructive !== false) throw new Error('Destructive SQL requires additional explicit approval and a supported recipe; blocked in v1');
  const approval: DatabaseApproval = Object.freeze({ scope: 'database-migration', planDigest: plan.digest,
    databaseFingerprint: plan.databaseFingerprint, classification, issuer: descriptor.fixture ? 'helper-fixture' : 'explicit-development',
    approvedAt: new Date().toISOString() });
  issuedApprovals.set(approval, plan);
  return approval;
}
