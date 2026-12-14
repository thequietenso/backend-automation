# Local workflow CLI

Use the installed executable printed by the [installer](installation.md), or build source with `npm ci` and `npm run build` and use `node dist/cli.js` as below. Linux/procfs and Node/npm matching the spec are required. Registry access is needed for backend install/verify; helper verification additionally needs PostgreSQL 17 `/usr/bin/pg_dump` and the local Docker-compatible daemon at `unix:///var/run/docker.sock`. Python 3 is only for fixture PTY tests, not ordinary CLI use. Nothing changes global/profile/PATH settings.

## Create and explicitly install

Prepare a complete specification conversationally. The acceptance fixture is an example, **not user approval**. Set its `targetRoot` to an existing, canonical, empty directory. A regular single-link `.env` may preexist; create never reads or overwrites it.

```sh
node dist/cli.js spec validate reviewed-spec.json
node dist/cli.js spec render reviewed-spec.json
# Diagnostic: compatible metadata still exits 1 while broad integration is pending.
node dist/cli.js dependencies check --spec reviewed-spec.json
node dist/cli.js create --spec reviewed-spec.json --plan
# Terminal review: full source/SQL/package intent, exact digest; no install or DB action.
node dist/cli.js create --spec reviewed-spec.json
# Separate terminal trust and exact-command/lifecycle reviews:
node dist/cli.js install --spec reviewed-spec.json
# Another distinct scope: a NEW helper database, exact migration review, real checks, cleanup.
node dist/cli.js verify --spec reviewed-spec.json --disposable
```

These are the commands exercised by `tests/acceptance/create.test.ts`, using temporary fixture roots/spec files. The install route runs the reviewed npm executable's version check, `--userconfig=/dev/null --globalconfig=<tool-owned templates/npm-global.ini> ci --ignore-scripts --no-audit --no-fund`, direct Prisma generation and direct TypeScript compilation through the approved runner. It does not invoke target `npm test` as auth proof. Lifecycle-capable dependency tools still require explicit consent even though npm install hooks are disabled. It does not load `.env`, accept a database URL, auto-install on create, upgrade dependencies, or execute development/production migrations.

The metadata API deliberately leaves broad recipe `status: blocked`, `integrationStatus: pending`. A fresh **metadataCompatible** exact candidate can be explicitly installed and locally tested without promoting that matrix. Workflow reports retain those original dependency decisions, exact selected/installed versions, registry source URLs/lookup times and actual host Node version. Local success is not verification of every Node 22/24/26/platform combination.

## Inspect and repair

```sh
node dist/cli.js inspect --root /path/to/canonical/project --spec repair-spec.json
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json --plan
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json
# Re-review the same exact operation after interruption or a completed application:
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json --resume
```

The repair spec uses `mode: "inspect-and-complete"`. Patch JSON is an array of `{path, expectedDigest, replacement, requirementIds}`. Supply full replacement text and the inspected file's SHA-256, not a shell command or fuzzy patch. Only existing high-confidence evidenced resource behavior/local-guard gaps are supported. Every actual repair requires an interactive exact content/spec/root/baseline/scope review. Saved plans/backups are **data, not permission**: restarting means rereview/reapproval in the consuming process. There is no repair receipt JSON input or unconditional approval flag.

Git targets must be the verified root of a linked worktree; nested and primary checkouts fail closed. Non-Git targets must really be outside ancestor Git membership. Both require private, verified preimage snapshots of every mutation target; this is not a whole-project/DB backup. Dependencies, schemas, migrations, config-like and sensitive paths are not repaired. Conflicting source edits stop rather than overwrite. Exact completed repeats are no-ops, preserving inode/mtime. Interrupted partial application needs deliberate recovery; no automatic rollback/reset/stash/lock removal exists.

Repair preserves unfamiliar custom auth but does **not** certify it. The retained custom-header regression is not JWT certification. For project-specific implementations of the declared fixed JWT/REST contract, use `verify --spec reviewed-spec.json --disposable --project-contract`: separately review the canonical export adapter and complete production source/control hashes, then run the same tool-owned native auth/Prisma/HTTP acceptance. Services/auth may have project-specific layouts; exports must satisfy the [canonical adapter contract](verification.md). No target test script is accepted, no unfamiliar auth is rewritten, and package/schema/migration controls remain pinned. Workflow reports explicitly distinguish recipe-tested from project-contract-tested.

## Continuation, approvals and evidence

```sh
node dist/cli.js install --spec reviewed-spec.json --resume
node dist/cli.js verify --spec reviewed-spec.json --disposable --resume
```

`--resume` checks saved intent against current spec/root/source/control digests, command definitions, actual Node version and the clean environment/PATH boundary. Changed intent needs a new review (omit `--resume` only when deliberately preparing a new operation); it never grants authority. Both commands always request fresh interactive execution/lifecycle consent, refresh metadata and execute fresh children. A passing historical checkpoint is never acceptance proof. Create can be repeated directly and returns `unchanged` only for its intact exact applied plan.

Each verify process creates a fresh helper database; a process-local opaque capability is never serialized for a child or reused after restart. Parent-only identity validation and exact migration issuance/execution precede child checks. Child credentials are supplied in explicit allowlisted memory/environment only, not argv/spec/JSON/logs or caller `PG*` settings. Runtime secrets are registered for redaction. `.env`/user DB URLs are never an automated fallback. The parent removes only its verified helper-owned container, checks absence and records cleanup. An abrupt host/process kill can still require operator recovery by the helper label; no unrelated container is touched.

Private `.backend-kit/check-*.json` stores sanitized stdout/stderr, statuses and real exit codes, linked to an immutable `manifest-*.json` with definition/spec/baseline/tool-source binding, symbolic registered command and environment names/classification (never values). `.backend-kit/completion-*.md` renders evidence/manifest locators; the final `.backend-kit/workflow-report-*.json` adds current dependency diagnostics, installed versions, acceptance binding, migration/cleanup outcome and final completeness. Continuation validates definition/source freshness and manifest/check cross-links; no permission is conferred by editing files. Required blocked/failed/skipped/missing checks, unavailable registry/DB or unconfirmed cleanup keep the backend incomplete. A post-child cleanup fault retains evidence but returns a blocker; earlier child success is not cleanup success.

Workspaces must remain stable; explicit trust is not a sandbox. Run only local code you have reviewed or separately isolated. There is no `--yes`, `--all`, arbitrary command, serialized workflow authority, user-DB, model-selector, production, publish or deploy option. Cancellation/denial cannot issue approval. Fixtures alone drive pseudo-TTY consent in tests, not human operator/user-target approval.

The [optional Hermes guidance](../integrations/hermes/SKILL.md) and [specification workflow](../integrations/hermes/references/specification-workflow.md) complement the [manual standalone guide](standalone-cli.md) and [complete Notes example](positive-notes.md). Cookies and literal `USER` remain unsupported; example choices and fixture PTY consent are not human operator approval. Guidance is optional, with no automatic profile installation or runtime model dependency.
