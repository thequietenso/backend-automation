/** Migration authority is separate from implementation/dependency approval. No runtime secrets. */
export interface MigrationPlan {
  version: 1;
  recipeId: 'postgres-stable-initial-v1';
  specDigest: string;
  targetRoot: string;
  classification: 'disposable' | 'development';
  databaseFingerprint: string;
  schema: 'public';
  sourceSchemaDigest: string;
  baselineFingerprint: string;
  migrationHistory: Array<{ name: string; checksum: string }>;
  operations: Array<{ path: string; name: string; sql: string; sqlDigest: string; prismaChecksum: string }>;
  tracking: { createTableSql: string; insertSql: string };
  destructive: false;
  mode: 'fresh' | 'already-applied';
  digest: string;
}
export interface DatabaseApproval {
  scope: 'database-migration';
  planDigest: string;
  databaseFingerprint: string;
  classification: 'disposable' | 'development';
  issuer: 'explicit-development' | 'helper-fixture';
  approvedAt: string;
}
