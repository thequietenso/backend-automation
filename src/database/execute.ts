import { randomUUID } from 'node:crypto';
import type { DatabaseApproval, MigrationPlan } from '../contracts/database.js';
import type { CheckResult } from '../contracts/evidence.js';
import { canonicalJson } from '../spec/render.js';
import { ExecutionStorage } from '../execution/storage.js';
import { assertMigrationInputs } from './plan.js';
import { connect, databaseIdentity, migrationHistory, schemaFingerprint } from './state.js';
import { assertPrepared, completedSchemas, issuedApprovals, recipeKey } from './policy.js';

/** One transaction for exact reviewed initial SQL + Prisma-compatible history. No target code,
 * migration resolve/reset, push, data seed, reconciliation, or rollback claims. */
export async function executeMigration(plan: MigrationPlan, approval: DatabaseApproval): Promise<CheckResult> {
  const startedAt = new Date().toISOString();
  const result = (status: CheckResult['status'], summary: string): CheckResult => ({ id: 'database-migration', required: true,
    status, startedAt, finishedAt: new Date().toISOString(), evidencePaths: [], summary });
  if (!approval || issuedApprovals.get(approval) !== plan) return result('blocked', 'An explicit matching database approval receipt is required; connection/implement approval is not authorization');
  let descriptor;
  try { descriptor = assertPrepared(plan); }
  catch { return result('blocked', 'Prepared plan or environment changed; review and obtain a new database approval receipt'); }
  if (approval.planDigest !== plan.digest || approval.databaseFingerprint !== plan.databaseFingerprint
    || approval.classification !== plan.classification) return result('blocked', 'Database approval receipt does not match plan');
  let client, storage: ExecutionStorage | undefined, unlock: (() => Promise<void>) | undefined;
  let committed = false;
  let check = result('blocked', 'Migration has not completed');
  try {
    await assertMigrationInputs(plan.targetRoot, descriptor.inputDigests);
    storage = await ExecutionStorage.open(plan.targetRoot, true);
    if (!storage) throw new Error();
    unlock = await storage.lock('runner.lock');
    const value = await descriptor.url(); client = await connect(value);
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(72707369)');
    if (await databaseIdentity(client, value) !== plan.databaseFingerprint) throw new Error('Changed database');
    const current = await schemaFingerprint(client, value);
    const expectedHistory = plan.operations.map(op => ({ name: op.name, checksum: op.prismaChecksum }));
    const completed = descriptor.completedFingerprint ?? completedSchemas.get(recipeKey(plan));
    const matchesCompleted = !!completed && current.fingerprint === completed;
    const matchesFresh = plan.mode === 'fresh' && current.empty && current.fingerprint === plan.baselineFingerprint;
    // Never evaluate a drifted history definition: even a rolled-back SELECT can
    // mutate sequences through a replacement view's volatile functions.
    if (!matchesCompleted && !matchesFresh) throw new Error('Schema drift');
    const history = await migrationHistory(client);
    let summary: string;
    if (matchesCompleted && canonicalJson(history) === canonicalJson(expectedHistory)) {
      // History and full schema must BOTH match, not just migration name presence.
      await client.query('COMMIT'); committed = true;
      summary = 'Reviewed migration already applied; no-op, no schema/history/data mutation';
    } else {
      if (plan.mode !== 'fresh' || !current.empty || current.fingerprint !== plan.baselineFingerprint
        || canonicalJson(history) !== canonicalJson(plan.migrationHistory)) throw new Error('Schema or migration history drift');
      await assertMigrationInputs(plan.targetRoot, descriptor.inputDigests);
      await client.query(plan.tracking.createTableSql);
      for (const operation of plan.operations) {
        await client.query(operation.sql);
        await client.query(plan.tracking.insertSql, [randomUUID(), operation.prismaChecksum, operation.name]);
      }
      await client.query('COMMIT'); committed = true;
      const after = await schemaFingerprint(client, value), applied = await migrationHistory(client);
      if (canonicalJson(applied) !== canonicalJson(expectedHistory)) throw new Error('Post-apply history mismatch');
      if (completed && after.fingerprint !== completed) throw new Error('Post-apply schema mismatch');
      descriptor.completedFingerprint = after.fingerprint;
      completedSchemas.set(recipeKey(plan), after.fingerprint);
      summary = 'Exact reviewed migration applied once; transaction and migration history verified';
    }
    check = result('passed', summary);
    const name = `check-${randomUUID()}.json`;
    check.evidencePaths = [`.backend-kit/${name}`];
    await storage.atomicWrite(name, JSON.stringify({ planDigest: plan.digest, databaseFingerprint: plan.databaseFingerprint,
      baselineFingerprint: plan.baselineFingerprint, sourceSchemaDigest: plan.sourceSchemaDigest,
      sqlDigests: plan.operations.map(op => op.sqlDigest), issuer: approval.issuer, check }) + '\n', false);
    return check;
  } catch {
    if (!committed) await client?.query('ROLLBACK').catch(() => undefined);
    check = result(committed ? 'failed' : 'blocked', committed
      ? 'Migration transaction completed but verification/evidence failed; do not assume rollback. Re-prepare against actual history and review before retry'
      : 'Migration blocked: changed SQL/database/schema/history, unsafe inputs, unavailable inspection, or transaction failure; review and re-prepare (raw diagnostics withheld)');
    return check;
  } finally {
    // Never let cleanup replace a safe result with a raw exception, especially after
    // COMMIT. Try every release independently; neither cleanup nor failure implies rollback.
    let cleanupFailed = false;
    try { await client?.end(); } catch { cleanupFailed = true; }
    try { await unlock?.(); } catch { cleanupFailed = true; }
    try { await storage?.close(); } catch { cleanupFailed = true; }
    if (cleanupFailed) {
      check.status = committed ? 'failed' : 'blocked';
      check.summary = 'Migration cleanup failed; outcome uncertain, do not assume rollback. Inspect actual database/history and outstanding locks, re-prepare and review before retry (raw diagnostics withheld)';
      // Earlier evidence predates the cleanup fault and is not current success proof.
      check.evidencePaths = [];
      check.finishedAt = new Date().toISOString();
    }
  }
}
