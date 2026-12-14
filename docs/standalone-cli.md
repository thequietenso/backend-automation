# Standalone CLI: manual operator guide

Backend Automation is a deterministic local **Node/npm CLI**, not a Hermes sub-agent, daemon or conversational runtime. No Hermes installation, skill loading, LLM subscription or API key is needed. The [optional Hermes guidance](../integrations/hermes/SKILL.md) is not a runtime dependency. You can write JSON and proposed replacements yourself, with any editor or assistant. The CLI validates explicit intent; it does not infer unspecified business requirements.

## 1. Select the installed CLI or build source

Use the pinned installer and complete example in the [README](../README.md) and read [installation/update/removal](installation.md). Installed operation uses the printed absolute executable (or `backend-kit` only if you configured PATH); it does not need a compiler or source checkout. The payload retains source, compiled files, templates and package controls together. No automatic PATH/profile change or global npm installation occurs.

For a source checkout obtained from this repository:

```sh
npm ci
npm run build
node dist/cli.js --version
node dist/cli.js --help
```

Sections 2–4 below use the **source walkthrough**: keep the shell at the checkout root so both `node dist/cli.js` and `examples/notes/backend-spec.json` resolve there. Installed users should use the [complete installed README walkthrough](../README.md#first-complete-example-no-mutation-or-database), which binds **both** the absolute executable and its payload example path; changing only the executable does not relocate source-relative files. The later approval and runtime boundaries apply to either form. Do not run from a copied standalone `dist/cli.js` without adjacent controls/templates. [MIT](../LICENSE) applies.

Prerequisites and boundaries:

- Linux with procfs is required by descriptor-relative inspection/execution. The exercised host is Node **26.7.0**, npm **12.2.2**. The tool's engine range is `^22.12.0 || ^24.0.0 || >=26.0.0`; that is not certification of every combination. The complete example selects Node `^26.0.0` and npm `^12.0.0`, with exact registered npm **12.2.2** checked at install. Select a matching toolchain before proceeding.
- npm registry/cache access is needed for `npm ci`. Workflow install/verify require fresh selected official registry metadata; they are not offline workflows. Review the exact registered graph, not arbitrary replacement package versions. See [compatibility](compatibility.md).
- Helper verification needs Docker CLI and an accessible local Docker-compatible daemon at `unix:///var/run/docker.sock`, permission to provision the PostgreSQL 17 image, and PostgreSQL **17** `pg_dump` at `/usr/bin/pg_dump`. Registry/image outages or missing prerequisites block acceptance.
- A real terminal is required for mutation/execution approvals. Python 3 is used **only by fixture PTY tests**, not ordinary CLI operation. No model/provider configuration is needed.

## 2. Prepare a complete private specification

Keep the shell at the checkout root throughout this source walkthrough. Separately select an **existing absolute canonical directory you own outside every Git repository** for `WORKSPACE`; replace the placeholder below, and do not use the checkout's `$PWD`. This creates a new owned run directory there, not an existing application or database. Review your storage policy first. Keep the private spec **outside** the empty target:

```sh
umask 077
WORKSPACE="/path/to/existing/owned/workspace" # replace; outside Git, not the checkout
[ "$(realpath "$WORKSPACE")" = "$WORKSPACE" ] || exit 1
if git -C "$WORKSPACE" rev-parse --show-toplevel >/dev/null 2>&1; then
  printf '%s\n' 'Choose a workspace outside Git' >&2
  exit 1
fi
RUN_ROOT="$(mktemp -d "$WORKSPACE/standalone-notes.XXXXXX")"
mkdir "$RUN_ROOT/backend"
TARGET_ROOT="$(realpath "$RUN_ROOT/backend")"
SPEC_FILE="$RUN_ROOT/reviewed-spec.json"
export TARGET_ROOT SPEC_FILE
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, realpathSync, readdirSync } from 'node:fs';
const spec = JSON.parse(readFileSync('examples/notes/backend-spec.json', 'utf8'));
const root = realpathSync(process.env.TARGET_ROOT);
if (readdirSync(root).length) throw new Error('Choose an existing EMPTY owned target');
spec.targetRoot = root;
writeFileSync(process.env.SPEC_FILE, JSON.stringify(spec, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
NODE
node dist/cli.js spec validate "$SPEC_FILE"
node dist/cli.js spec render "$SPEC_FILE"
```

The [full example JSON](../examples/notes/backend-spec.json) is illustrative until rebound and validated. It contains all fields, not a minimal fragment. Read its [API/model explanation](positive-notes.md). Review/edit the **entire** spec before approving: resource operations, input/output allowlists and bounds, per-operation roles/owner rules/overrides, relationships, auth and registration role, API/query settings, runtime/package pins, environment **names**, database scope, invariants and required checks. Revalidate/render after edits. Do not replace missing intent with fixture defaults. Never put passwords, tokens or database URLs in the spec, argv, shell history, chat or reports.

This example's lowercase `user` registration role and non-browser HS256 bearer access / rotating **auth-body** refresh transport are deliberate. Cookies/browser authentication, GraphQL and WebSockets are not supported. Admin has no implicit business/owner override; permission policy must explicitly allow it. User/Session are internal-auth models, not public CRUD resources. See [API/schema](api.md), [resources](resources.md) and [auth security](auth-security.md).

## 3. Check dependencies, plan, then approve creation

```sh
node dist/cli.js dependencies check --spec "$SPEC_FILE"
node dist/cli.js create --spec "$SPEC_FILE" --plan
# Separate human approval in your real terminal:
node dist/cli.js create --spec "$SPEC_FILE"
```

Read dependency JSON even when the command exits **1**: fresh `metadataCompatible: true` with broad `status: blocked` / `integrationStatus: pending` differs from `status: unavailable` or incompatible metadata. It is not a full-platform guarantee. Workflow install/verify refresh metadata themselves and refuse unavailable/incompatible evidence. `--offline` is diagnostic and returns unavailable without refresh; it does not authorize execution.

`create --plan` prints the rendered spec and exact plan without creating source. Actual `create` displays its canonical review: target, spec, full source/SQL/package operations and bindings. The literal prompt is `Type approve <64-character digest>: `; only the exact response **`approve <that displayed digest>`** is accepted. Read the content first; there is no generic `yes`. Denial/cancellation stops authority. Do not pipe approval, copy an old digest, mint JSON authority or use the test PTY driver as an operator shortcut. `spec approve` receipts are local spec guardrails, not workflow execution permission. Creation does not install packages or migrate a database. Exact intact repeats can return unchanged; conflicting user edits are not overwritten.

## 4. Explicit installation and helper-only checks

```sh
node dist/cli.js install --spec "$SPEC_FILE"
node dist/cli.js verify --spec "$SPEC_FILE" --disposable
```

Install requests **two distinct terminal reviews**: trust in local target code (not a sandbox), then exact command definitions and dependency-lifecycle consent. It runs the reviewed npm version check and `ci --ignore-scripts --no-audit --no-fund` with user config `/dev/null` and tool-owned global config, then direct Prisma generation and TypeScript compilation. Hooks disabled is not equivalent to no package code executing. Review paths/definitions before approving. Target `.npmrc`, shrinkwrap or changed registered package/schema/build controls block this supported workflow.

Verify first requests the distinct execution/lifecycle reviews, then separately reviews helper provisioning/initial migration intent and the actual live helper migration. Read every displayed review and respond only to its current digest. It creates a **fresh helper-owned ephemeral PostgreSQL database**, runs required tool-owned production-code checks, and confirms removal of that exact owned container. It does not use caller `.env`, `DATABASE_URL` or `PG*` as a fallback. Helper credentials are process-local, not persistent deployment credentials. A passed helper check is neither a deployed backend nor permission to migrate your database.

Inspect the command's reported artifact paths under the generated target's private `.backend-kit/`:

- `check-*.json`: required/status/exit, sanitized stdout/stderr and immutable manifest references.
- `manifest-*.json`: definition/spec/source/baseline binding, registered symbolic commands and environment **names**, not secret values.
- `completion-*.md`: readable completion evidence and links.
- `workflow-report-*.json`: fresh dependency decisions/installed versions, acceptance binding, migration and cleanup outcome, completeness.

Do not equate exit 0 from a previous child with current acceptance. Missing, blocked, failed or skipped required checks, unavailable metadata/helper prerequisites or unconfirmed cleanup leave the backend incomplete. Keep all metadata/snapshots/reports private; sanitization is bounded, not a universal secret detector. An abrupt host kill can require deliberate cleanup of the recorded, identity-verified helper only; do not indiscriminately remove containers. See [verification](verification.md), [workflow evidence](cli-workflow.md) and [migration policy](migrations.md).

## 5. Run the generated backend independently

The generated backend is also independent of Hermes **and of this automation CLI at runtime**. It contains its own `package.json`, `src/`, compiled `dist/`, `prisma/schema.prisma`, `prisma.config.ts`, `.env.example` and initial SQL at `prisma/migrations/20261117000000_initial/migration.sql`. Review and maintain that application as your own source.

There is an intentional manual boundary: provision the intended database, review the SQL/schema and arrange a separately authorized migration through your database administration process. **The CLI does not automate arbitrary user/development/production database migrations.** There is no CLI migrate/seed/deploy subcommand or implied reset/drop/push permission. Do not repurpose helper credentials or run against a user DB merely because helper checks passed.

Only after that separate DB authorization/setup, populate the generated `.env.example` into a private owner-only `.env` using your local editor/secret manager, with your own runtime values for the spec's environment names. The template's empty values are not credentials. Do not place secrets in command arguments. From the generated project:

```sh
cd "$TARGET_ROOT"
# With the separately prepared runtime environment / private .env:
npm run build
npm start
# Alternative: explicitly exported environment only; no env-file load:
node dist/main.js
```

These startup forms are derived from the generated scripts/source, **not a separately certified persistent deployment**. `build` generates Prisma then compiles; it does not migrate. `npm start` uses `node --env-file-if-exists=.env dist/main.js` and binds `127.0.0.1:3000`; direct Node startup does not load `.env`. Exported variables take precedence over Node's env file. Missing/invalid settings refuse startup. Automation install/verify never load this application `.env`.

To separately create a local administrator in a prepared non-production runtime, in a real operator terminal:

```sh
npm run admin:bootstrap -- --confirm-create-admin --email operator@example.invalid
```

Enter/confirm the password locally at the no-echo prompt, never via argv/environment/chat or an agent. This creates only a **new lowercase-email account** with the supported `admin` role; no promotion, reset, overwrite or re-enable. Admin still has only explicitly granted business permissions. See [operator security](security.md).

## 6. Existing projects, exact repair and continuation

Return to the automation checkout for these commands. Use an existing-project spec with `mode: "inspect-and-complete"` and the exact canonical project root; placeholders below are not runnable fixture targets:

```sh
node dist/cli.js inspect --root /path/to/canonical/project
node dist/cli.js inspect --root /path/to/canonical/project --spec repair-spec.json
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json --plan
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json --resume
```

Inspect alone is bounded, read-only static inventory (`runtimeVerified: false`); without a spec it is not a completeness assessment. Proposed patch JSON is an array of `{path, expectedDigest, replacement, requirementIds}`: an existing relative TypeScript file, inspected SHA-256, full replacement text and high-confidence evidenced requirement IDs. Prepare it manually or with your editor; repair is not an AI patch generator. Review exact content/scope anew; private verified preimage snapshots are required, not a whole-project/DB backup. Git targets must be verified linked-worktree roots, not primary/nested checkouts; non-Git targets must really be outside ancestor Git membership. No package/schema/migration/config repair or unfamiliar-auth rewrite is supported. Conflicts/interrupted partial application require deliberate [repair recovery](repairs.md), never automatic rollback/reset/stash.

For a project-specific implementation of the supported fixed JWT/REST contract, review and provide the [canonical export adapter](verification.md), then use:

```sh
node dist/cli.js verify --spec repair-spec.json --disposable --project-contract
```

This is not certification of arbitrary/custom authentication. It retains tool-owned checks and pinned package/schema/migration controls; target test scripts are not acceptance proof. Reports distinguish `project-contract-tested` from `recipe-tested`.

```sh
node dist/cli.js install --spec "$SPEC_FILE" --resume
node dist/cli.js verify --spec "$SPEC_FILE" --disposable --resume
```

Resume validates current spec/root/source/control/command/environment bindings and evidence links, requests fresh approvals, refreshes metadata and runs fresh children with a **new** helper DB. It is not saved authority or a cached pass. Changed intent must be deliberately re-reviewed as a new operation; don't remove checkpoints or locks to defeat drift guards. See [CLI workflow](cli-workflow.md).

## Verification boundary

The read-only manual path validates/renders a complete example and plans without backend mutation. The installed smoke uses real locked production dependencies outside source, with no compiler or dependency symlink; test downloads are explicitly local asset adapters, not proof of anonymous public delivery. Approval tests use fixture-only PTY consent, never human operator approval. Generated startup/admin commands above are source-derived, not a persistent deployment test. See [known limits](limitations.md) and [contributor verification](../CONTRIBUTING.md).
