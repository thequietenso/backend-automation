# Limits, evidence and unfinished gates

## Supported source surface

- Local deterministic CLI with [optional Hermes guidance](../integrations/hermes/SKILL.md). No runtime agent framework, model selector, hosted service, frontend, deployment or published npm package. CLI installation is explicit and user-scoped; guidance/profile installation is separate, never automatic.
- One exact Nest 12 / Prisma 7 ESM / PostgreSQL / JWT recipe, exact package pins. Strict schema-v1 intent, no arbitrary commands/plugins/recipes. Unknown/new majors are reported, not silently installed. [Compatibility](compatibility.md) separates fresh metadata, pinned lock resolution, actual installed versions and bounded host acceptance.
- Business resources are authenticated UUID-owned scalar CRUD with declared permissions, input/output/query allowlists and bounded strings. Relationships have owner-bound parent restrictions. No public/unowned business CRUD, arbitrary nested writes or implicit admin override. User/Session are internal infrastructure, not generic CRUD.
- Non-browser bearer access and auth-body rotating refresh only. No cookie/browser/CSRF profile, OAuth, password recovery, public admin management or distributed throttle. Literal uppercase roles are not normalized. The original cookies/USER scenario remains incompatible; [the positive example](positive-notes.md) is a different fully explicit **fixture**, not user intent.
- Create is initial-only into an existing empty root, not overwrite/adopt/update. Repair is exact existing TypeScript behavior/local-guard replacement; no manifests, dependencies, schema, migration, sensitive/config files, arbitrary scaffolding or implicit modernization.

## Static analysis is not acceptance

Inventory reads only bounded supported source/metadata on Linux/procfs, excluding hidden/sensitive/generated/dependency paths; it never executes/imports target code/config/scripts or connects to a DB. Exclusions trade coverage for privacy and are not a universal secret detector. Dynamic architectures, aliases/lexical shadows, registration/global guards, DI identity and unknown custom auth remain uncertain. Missing local guard is not proof of public access. Without a spec, inventory asks clarifications, not a completeness judgment. With a spec, runtimeVerified remains false even for static “implemented” findings. [Repair guide](repairs.md) explains what can and cannot be selected from those findings.

## Declared contract verification, not arbitrary protocol certification

`verify --disposable` executes real spec-valid/build and bound production auth-session/resource-ownership children, native Argon2 and helper-owned PostgreSQL. It is **not** target `npm test`. It tests declared operation subsets/absence, IO/uniqueness, roles/owner/admin read/write overrides, parent constraints, queries and registered record limits; it does not require all CRUD or create identity projection. The default binding is recipe-tested. Explicit `--project-contract` separately reviews full source/control hashes and canonical compiled exports, then applies the same tool-owned fixed JWT/REST acceptance to project-specific service/auth layouts. It does not certify custom-header/cookie/OAuth protocols, arbitrary scripts or changes to pinned package/schema/migration controls. See [verification](verification.md) for required exports, fresh review and evidence semantics.

Required missing/blocked/failed/skipped checks or unconfirmed cleanup keep a backend incomplete. A metadata-compatible selection still returns broad `integrationStatus: pending`/`status: blocked`; local success does not promote catalog support or every Node 22/24/26/OS combination.

## Runtime, DB and recovery boundaries

Linux with accessible `/proc/self/fd` is required for descriptor-bound discovery/storage/writes. Current local host evidence is Linux/Node 26.7.0/npm12.2.2, not a supported-platform certification matrix. PostgreSQL helper checks require the documented local Docker socket and trusted PostgreSQL17 `/usr/bin/pg_dump`; registry absence blocks fresh dependency evidence. No mock/skip/historical substitution establishes acceptance.

CLI verify only provisions a **new helper-owned disposable DB** and reviews the registered initial SQL against that exact helper. No user-DB connection/production target or evolving existing-schema migration is exposed. Library development migration APIs require separate explicit process-local approval. No reset/drop/destructive seed/push/resolve/forced reconciliation. Generation/build/start never perform migrations. [Migration guide](migrations.md) retains exact retry/recovery limits.

Trust is not a sandbox: reviewed children can access host files/network, detached descendants/abrupt kills can require recovery, and redaction cannot identify every unknown/obfuscated secret. Private `.backend-kit` snapshots/evidence must not be published. Stable workspaces are required; no concurrent hostile mutation guarantee. Interrupted multi-file repairs are not transactional, and preimage snapshots are not whole-project/DB backups. Never clear stale locks, adopt checkpoints or roll back automatically. Preserve user edits and inspect deliberate recovery before fresh review. Every `--resume` rereviews exact current intent and runs fresh children; it never reuses helper DB capability or old passing results as current proof.

## Verification and intentionally separate operations

Run current checks from [CONTRIBUTING](../CONTRIBUTING.md); one host does not certify all allowed versions/platforms. Optional Hermes guidance installation/loadability, persistent user/production DB migration and hosted deployment are separate operations, never implied by helper acceptance. Audits cover their graph/time, not every generated application or runtime security; no implicit dependency changes are authorized.
