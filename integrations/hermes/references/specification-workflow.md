# Specification workflow

Optional technical elicitation and execution reference for assistants or manual operators. The [CLI](../../../README.md) is independently usable; guidance is not approval authority. Locate the actual installed executable or built source CLI explicitly. Commands below use `backend-kit` as shorthand for that executable, not an assumed PATH change.

## Required explicit intent

Group related questions and resolve applicable gaps before preparing JSON. Do not invent answers from [the full example](../../../examples/notes/backend-spec.json).

| Topic | Answers required before approval |
| --- | --- |
| Destination/mode | Canonical existing empty create root, or deliberately isolated existing target; create vs inspect-and-complete; stable tree, code trust/isolation and non-production classification |
| Resource shape | Names/routes, UUID primary key/owner, fields/types/required/unique/private, string min/max, relationships/restrict behavior; internal User/Session models |
| Operations | Enabled CRUD operations, per-operation input/output allowlists, authenticated roles, owner-only policy and explicit override roles; no public business CRUD |
| API and invariants | Prefix/version, reject-unknown, pagination bounds, allowed origins, typed filters/sorts, supported record limits and invariants |
| Authentication | Non-browser/bearer/auth-body only; lowercase roles/registration role; flows, hash/password/throttle/bootstrap/revocation settings, issuer/audience/lifetimes, refresh rotation/replay/absolute expiry |
| Runtime/dependencies | Exact Node/npm ranges, registered recipe and complete exact package set, explicit upgrade intent; registry freshness versus actual installed host evidence |
| Environment/database | Variable names only; intended environment/schema, destructive flags false; helper fixture versus separately reviewed development migration, never production |
| Acceptance | All named required checks, supported surface, evidence/completeness criteria and cleanup |

The strict schema lives in `src/contracts/spec.ts`, `src/spec/validate.ts` and `src/spec/resources.ts` under the actual source or installed payload. Omitted settings have no silent defaults. Unrepresentable requirements block until explicitly re-scoped. Cookies and literal `USER` are incompatible; the non-browser/lowercase example is a different choice, not normalization.

## Validate, diagnose, plan

Prepare complete private JSON with an editor or `write_file`. Only environment names, never runtime secrets:

```sh
backend-kit spec validate reviewed-spec.json
backend-kit spec render reviewed-spec.json
backend-kit dependencies check --spec reviewed-spec.json
backend-kit create --spec reviewed-spec.json --plan
```

Dependency exit 1 is deliberately overloaded: compatible metadata with pending broad integration is not unavailable/incompatible, but is not catalog-supported. Scoped execution needs fresh compatible metadata with that limitation disclosed. `--offline` yields unavailable, not cached acceptance. Tags do not choose a new major. Existing modernization requires allowUpgrade and a separate matching dependency-upgrade receipt, and cannot change an unsupported recipe.

Review the full canonical spec and plan, root, SQL, package pins, source and scope. Optional `spec approve --scope implement --out` records only a standalone terminal spec guardrail; create its parent directory first and follow the exact CLI usage. A receipt is not a signed identity or workflow execution permission. Changed executable intent invalidates old approval even without a revision bump.

## Separate human authority transitions

```sh
backend-kit create --spec reviewed-spec.json
backend-kit install --spec reviewed-spec.json
backend-kit verify --spec reviewed-spec.json --disposable
```

Use a real operator-controlled terminal. Never pipe an approval, automate its answer, supply a generic yes or reconstruct JSON authority. Install reviews local-code trust, exact commands and lifecycle capability even with npm hooks disabled. Verify separately reviews execution, new helper provisioning/initial SQL and the actual helper migration. It never reads caller `.env`, `DATABASE_URL` or `PG*` as a fallback. A specially authorized newly owned fixture may use test-only PTY consent, never human identity or user DB approval.

Create writes registered files only into an existing empty target (a regular single-link `.env` may preexist untouched). It neither installs nor migrates, and does not overwrite subsequent user edits. Initial migration only: no push/reset/resolve/drop/seed, forced reconciliation or existing-schema adoption. [Operator security](../../../docs/security.md) describes the separate manual startup/bootstrap boundary.

## Static inspection and exact repair

```sh
backend-kit inspect --root /path/to/canonical/project
backend-kit inspect --root /path/to/canonical/project --spec repair-spec.json
backend-kit repair --spec repair-spec.json --patches proposed-patches.json --plan
backend-kit repair --spec repair-spec.json --patches proposed-patches.json
```

A Git repair root must be a verified linked-worktree top-level root. Non-Git targets must be outside ancestor Git membership. Do not silently move/copy dirty user work. Inventory without intent is not a completeness assessment; static implemented findings retain `runtimeVerified:false`. Missing local guards do not prove public access; preserve custom auth and clarify ambiguous policies.

Patch input is `[{path,expectedDigest,replacement,requirementIds}]`, full existing TypeScript content, actual inspected SHA-256 and explicit high-confidence requirement IDs. Review full content, not only a summary. Verified private preimages are mandatory. No packages/schema/migrations/config edits or whole auth-system scaffold via repair. Patch approval does not approve tests or DB execution. Arbitrary custom auth stays blocked for full JWT/session acceptance; [project-contract verification](../../../docs/verification.md) only accepts the fixed canonical contract and pinned controls.

## Failure, continuation and evidence

Preserve user state, read sanitized evidence and report the affected gate incomplete. Registry/DB absence is not replaced by mocks or historical success. Install/verify/repair `--resume` rechecks recorded bindings, requests fresh consent and executes fresh children; verify uses a new helper DB. Changed intent requires a deliberately new reviewed operation. Exact intact create repeats alone can be unchanged/no-op.

Interrupted repair can be partially applied. Inspect actual files and preserve new edits before deliberate recovery from verified preimages. Never auto-clear locks, adopt state or reset/rollback. Uncertain helper cleanup requires exact identity-verified owned-resource recovery, never broad process/container removal. See [repair recovery](../../../docs/repairs.md) and [migration policy](../../../docs/migrations.md).

A useful private execution record contains:

- Actual actor/scope, spec digest, revision/root binding and source/tool identities.
- Actual commands/exits and distinct implementation/execution/lifecycle/database reviews.
- Selected and installed versions, host Node/npm, metadata lookup times and pending matrix limits.
- Required check status, private evidence locators, actual initial migration and confirmed/unconfirmed cleanup.
- Remaining blockers and separate deployment/installation/publication boundaries.

Never publish secrets, private roots, raw evidence or source preimages. Required missing/blocked/failed/skipped checks or uncertain cleanup prevent a backend-complete claim. Guidance installation is optional and separate; it does not improve or bypass the CLI's authority contract.
