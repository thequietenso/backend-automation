# Reviewed migrations (library API)

`prepareMigration(spec, context)`, `approveMigration(plan, classification)` and
`executeMigration(plan, approval)` are exported from `src/database/`. Their shared
contracts are `src/contracts/database.ts`. There is **no migration CLI command**,
production path, automatic approval, or general-purpose migration SQL runner.

## Operator boundary

1. Use the already generated, supported Notes/auth recipe in a stable canonical
   workspace. `spec.database.environment` must be `development` for a development
   target. Provide its connection only through the runtime environment variable
   named by `spec.environment.databaseUrl`; no connection value belongs in a spec.
2. Prepare with a context bound to that root, `read` scope, and classification
   `development`. Preparation reads the target database/schema but does not change
   it, and never imports target Prisma configuration, reads `.env`, runs npm
   scripts, or executes target dependencies. Execution additionally requires
   `execute` scope and explicit trust or isolation approval.
3. Display and review **the entire plan**, especially the database identity
   fingerprint, schema, source schema digest, baseline fingerprint, history, exact
   SQL bytes/checksums, and tracking-table SQL. Obtain explicit human confirmation
   for that plan and intended database. Only then call
   `approveMigration(plan, 'development')`. A connection, implement receipt,
   checkpoint or successful build is never database approval.
4. Execute the exact prepared object with its exact issued receipt. Inspect the
   `CheckResult` and its private `.backend-kit/check-*.json` evidence. The receipt
   is a local intent guardrail, not a cryptographic identity proof.

```ts
import { prepareMigration } from './dist/database/plan.js';
import { approveMigration } from './dist/database/approval.js';
import { executeMigration } from './dist/database/execute.js';

// spec/context come from the trusted caller; runtime credentials stay out of both.
const plan = await prepareMigration(spec, context);
console.log(JSON.stringify(plan, null, 2)); // safe review: exact registered recipe SQL
// STOP: trusted caller must obtain explicit human confirmation for this exact plan.
// Do not put the following two calls into an unattended approval loop.
const receipt = approveMigration(plan, 'development');
const check = await executeMigration(plan, receipt);
```

Plans and receipts are process-local capabilities, intentionally not accepted as
JSON authorization. After a restart, re-prepare, review, and approve again. A
serialized plan is review evidence only. Editing SQL/schema bytes, replacing the
plan/receipt object, redirecting the runtime database, changing classification or
root, or changing baseline/history invalidates reuse. Server restart changes the
identity fingerprint and requires new preparation/approval as well.

## Deliberately narrow support

- PostgreSQL 17, Linux/procfs, and a trusted `/usr/bin/pg_dump` compatible with 17
  are required. Initial acceptance used server/client 17.12. Password-bearing TCP
  URLs support only `schema=public` and `sslmode=disable` (the default) or
  `sslmode=verify-full` using system trust. Choose `verify-full` outside an
  explicitly trusted local transport. Credential services, inherited PG settings,
  extra URL options, passwordless auth and custom certificates are unsupported.
- Only byte-for-byte SQL, schema and migration layout emitted by the registered
  initial Notes/auth recipe are executable. This includes its reviewed session
  revocation trigger. Safety is **not inferred by a regex SQL classifier**.
  Unknown statements, appended SQL, custom migrations and changed source schema
  stop for review, even when they appear harmless.
- **Destructive SQL is unsupported in v1.** It requires additional explicit
  destructive approval and a separately supported reviewed recipe; the ordinary
  receipt cannot authorize it. No API flag overrides this block. Reset, push,
  drop, force, reseed and automatic migration resolve/baselining are not used.
- A fresh public schema must have no namespace-dependent user objects, including
  operators/collations, not just no tables. Other user schemas and extensions
  other than built-in `plpgsql` block. Existing baselines without the exact
  completed recipe history, partial/failed/resolved histories and unsupported
  migration layouts require separate manual baseline/shadow review, never forced
  reconciliation.
- Completed histories must match exact SQL checksums **and** a schema replay
  reference, including functions, triggers, indexes, constraints and the tracking
  table. On a replay-cache miss, preparation provisions a new helper-owned
  disposable PostgreSQL shadow, migrates it through the same approval/execution
  policy, and cleans it up. It never borrows a user-supplied shadow URL. Missing
  local Docker-compatible infrastructure blocks that affected check.
- Schema-only dumps are hashed in memory, never executed, persisted or printed.
  Data, object comments, ownership, ACLs and security labels are intentionally not
  part of the schema fingerprint; SQL function-body text is retained. This is not
  a permissions audit or a data checksum.
  Server/database/role/endpoint identity is separately fingerprinted without
  credentials. Raw database/process diagnostics are withheld, including on
  preparation failures; evidence contains digests, receipt issuer and safe status
  only. Arbitrary SQL/DB definition text is never copied into a returned error.

## Execution, retry and recovery

Execution rechecks the source schema, migration layout, exact SQL digests,
non-secret database identity, live schema fingerprint and completed history. A
local runner lock and PostgreSQL advisory transaction lock serialize cooperating
executors. The exact initial SQL and Prisma-compatible `_prisma_migrations`
record are committed in one transaction. Initial mutations target `public`
regardless of inherited database `search_path` defaults.

A completed schema with matching history is a verified **no-op**: no repeated
DDL, history insert, reset or data mutation. This works with the original
receipt and after re-preparation/reapproval, including replay-reference recovery
after process-local cache loss. The acceptance test retains an inserted user
sentinel and verifies exactly one history record after retry.

A failed precommit execution is not reported passing. A commit/connection or
postcommit evidence failure is not a rollback promise: inspect actual history,
then re-prepare and obtain fresh approval before retry. Interrupted local writes
can leave `.backend-kit/runner.lock`; investigate deliberately, never automatically
remove a stale lock or assume an interrupted check passed.

Keep the workspace **and database schema quiescent** against noncooperating DDL
while preparing/executing. File/hash checks and separate pg_dump connections are
not an atomic snapshot against hostile concurrent administrators. Local trust
approval is not a sandbox; database classification is a caller assertion to be
reviewed, not automatic proof that a server is nonproduction.

## Disposable test authorization

`startDisposablePostgres()` issues a process-local, ownership-checked capability
for its own unique loopback-only container. A disposable context must carry that
exact object; a copy, URL or claimed classification cannot authorize a fixture.
`migrateDisposablePostgres(db, root, spec)` now prepares, issues a
`helper-fixture` receipt and executes through this same policy. Integration harnesses
supply the exact generated specification. Such receipts authorize only
helper-owned fixtures: they are **not human development approvals**.
All acceptance targets, including tests of the development receipt path, are
helper-provisioned disposable databases. No user database was used.

## Current primary references

Prisma documentation now defaults to ORM 8; this implementation deliberately uses
its versioned **ORM 7** references and the existing Prisma 7.10.1 recipe pins:

- [Prisma 7 shadow databases](https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database)
- [Prisma 7 baselining](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/baselining)
- [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)
- [node-postgres transactions](https://node-postgres.com/features/transactions)

The direct transaction executor intentionally does not invoke `migrate dev` or
`migrate deploy`: those commands are not substitutes for this explicit policy,
and preparing must not evaluate an untrusted `prisma.config.ts`.
