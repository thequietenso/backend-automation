import { expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import { validateSpec } from '../../src/spec/validate.js';
import type { WorkspaceContext } from '../../src/contracts/recipe.js';
const load = async () => import('../../src/database/approval.js');
const fixture = async () => validateSpec(JSON.parse(await readFile('fixtures/specs/notes.json', 'utf8')));

it('connection_string_is_not_approval', async () => {
  const { executeMigration } = await import('../../src/database/execute.js');
  const result = await executeMigration({} as never, { scope: 'implement' } as never);
  expect(result.status).toBe('blocked');
  expect(result.summary).toMatch(/approval|receipt/i);
});
it('changed_sql_or_database_invalidates_receipt', async () => {
  const { approveMigration } = await load();
  expect(() => approveMigration({ sql: 'SELECT 1', databaseFingerprint: 'forged' } as never, 'development')).toThrow(/prepared|plan/i);
});
it('production_or_unknown_environment_is_blocked', async () => {
  const { prepareMigration } = await import('../../src/database/plan.js');
  for (const classification of ['production', 'unknown', 'test'] as const) {
    const spec = await fixture();
    const context: WorkspaceContext = { canonicalApprovedRoot: spec.targetRoot, trustApproval: true,
      isolationApproval: false, baselineInputDigests: {}, allowedOperations: ['read', 'execute'], environmentClassification: classification };
    await expect(prepareMigration(spec, context)).rejects.toThrow(/classification|environment/i);
  }
});
it('destructive_sql_needs_additional_approval', async () => {
  const { approveMigration } = await load();
  expect(() => approveMigration({ sql: 'DROP TABLE "User";', destructive: true } as never, 'development')).toThrow(/prepared|destructive|approval/i);
});
it('migration_evidence_has_no_connection_secret', async () => {
  const { executeMigration } = await import('../../src/database/execute.js');
  const result = await executeMigration({ connectionUrl: 'postgresql://secret:password@example.invalid/private' } as never, {} as never);
  expect(JSON.stringify(result)).not.toMatch(/password|example.invalid|postgresql/);
});
it('schema_dump_normalization_preserves_function_body_changes', async () => {
  const { normalizeSchemaDump } = await import('../../src/database/state.js');
  const a = '\\restrict random1\nSET x = 1;\nCREATE FUNCTION x AS $$\n/*\n\\restrict body1\n*/\n$$;\n\\unrestrict random1\n';
  const b = a.replace('body1', 'body2').replaceAll('random1', 'random2');
  expect(normalizeSchemaDump(a)).not.toBe(normalizeSchemaDump(b));
  expect(normalizeSchemaDump(a)).toBe(normalizeSchemaDump(a.replaceAll('random1', 'random3')));
});
it('connection_startup_options_do_not_inherit_PGOPTIONS_at_the_real_Client_boundary', async () => {
  const { connect } = await import('../../src/database/state.js');
  const previous = process.env.PGOPTIONS;
  const effectiveOptions: unknown[] = [];
  // Keep the real constructor/driver fallback logic; intercept only the network boundary.
  const network = vi.spyOn(Client.prototype, 'connect').mockImplementation(async function (this: Client) {
    effectiveOptions.push((this as unknown as { connectionParameters: { options: unknown } }).connectionParameters.options);
    throw new Error('network intentionally disabled');
  });
  try {
    for (const inherited of [undefined, '-c synchronous_commit=off -c default_tablespace=unreviewed_space']) {
      if (inherited === undefined) delete process.env.PGOPTIONS; else process.env.PGOPTIONS = inherited;
      await expect(connect('postgresql://user:dummy-password@localhost/database')).rejects.toThrow(/raw diagnostics withheld/);
    }
    expect(effectiveOptions).toEqual([
      '-c synchronous_commit=on -c default_tablespace=pg_default',
      '-c synchronous_commit=on -c default_tablespace=pg_default',
    ]);
  } finally {
    network.mockRestore();
    if (previous === undefined) delete process.env.PGOPTIONS; else process.env.PGOPTIONS = previous;
  }
});
it('connection_discovery_never_falls_back_to_inherited_credentials_or_downgraded_TLS', async () => {
  const { connectionOptions } = await import('../../src/database/state.js');
  expect(() => connectionOptions('postgresql://user:@localhost/database')).toThrow(/Unsupported/i);
  expect(() => connectionOptions('postgresql://user:pass@localhost/database?sslmode=require')).toThrow(/Unsupported/i);
  expect(() => connectionOptions('postgresql://user:pass@localhost/database?options=--something')).toThrow(/Unsupported/i);
});
