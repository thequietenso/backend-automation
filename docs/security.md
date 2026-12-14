# Security and operator setup

This tool is local and approval-gated, not an isolation provider or production deployment system. Use only reviewed/trusted code or separately established isolation; a trust flag is not a sandbox. The [optional Hermes guidance](../integrations/hermes/SKILL.md) prepares explicit intent for the existing CLI, not new authorization authority. See [private vulnerability reporting](../SECURITY.md) for security disclosures.

## Separate authority boundaries

- `spec validate/render` describe complete canonical intent. A spec implement receipt binds digest/revision/root/scope/time; it is a local intent guardrail, not signed human identity. Changed intent makes it stale even without a revision bump.
- `create --plan` and `inspect` do not approve mutation/execution. Public create, repair, install and verify require their own current terminal reviews; no serialized workflow authority or automatic-approval option exists.
- Create is registered-recipe source generation only, to a canonical existing empty root (a regular single-link `.env` may preexist untouched). Never overwrite/adopt user files. Generated source/config belong to the operator, not the agent. Exact unchanged repeats can be no-ops; conflicts stop.
- Installation separately reviews code trust, command digests and lifecycle-capable tools. npm hooks are disabled, but Prisma/compiler/package code still executes. Dependency modernization requires separately approved compatible intent; a patch receipt is not an upgrade permission.
- Verify requires explicit `--disposable`, reviews helper provisioning/initial SQL and actual live helper-only migration separately, then executes checks and confirms exact owned cleanup. It never uses caller `.env`, DATABASE_URL or PG* as a fallback. No user DB/production route exists in the CLI.
- Repair requires high-confidence existing TypeScript gaps, full exact replacements, current inventory digests/scopes and verified private preimage snapshots. Git uses verified linked-worktree roots. Preserve unfamiliar auth and user edits. [Repair/recovery](repairs.md) is deliberate, never automatic reset/rollback.

## Credentials: local entry only

Never ask for a password, token, connection URL or signing secret in chat. The spec contains **environment variable names**, not values. Do not place credentials in argv, committed files, screenshots, approval receipts, transcripts or issue reports. Keep `.env`, `.backend-kit`, DB files, dependency/build output and runtime evidence untracked/private.

Generated `.env.example` contains empty DATABASE_URL/JWT_ACCESS_SECRET/JWT_REFRESH_SECRET fields, using the spec's names; it is a template, not usable credentials. The generated npm scripts explicitly load optional `.env` through Node `--env-file-if-exists=.env`; direct `node dist/main.js` does not. Use a trusted local secret manager or enter values directly into the local operator terminal and export the explicit runtime variables. Alternatively privately populate the template locally (not through chat), set owner-only permissions and validate the selected file is your intended runtime configuration. Exported environment values take precedence over Node env-file values. This is not an automated user-DB authorization route.

After a separately authorized database setup/migration, from the **generated project**:

```sh
npm run build
# Explicitly exported runtime environment or privately populated optional .env:
npm start
# Direct entry point, requiring exported variables and no env-file load:
node dist/main.js
```

`npm run build` generates the Prisma client then compiles; it does not migrate. The generated `npm start` runs `node --env-file-if-exists=.env dist/main.js`, binding 127.0.0.1:3000. Missing/invalid runtime settings refuse startup with a fixed diagnostic. An application `.env` is not read by the automation's install/verify workflows. Do not start against a user DB merely because generation/build passed. The accepted manual fixture uses only the helper DB and in-memory credentials; those credentials are not reusable deployment configuration. Startup forms above are derived from current generated scripts/source; standalone operator env-file startup is not claimed as a separately exercised deployment.

To **separately request** a local administrator in a prepared non-production runtime, run from the generated project in a real terminal with the intended environment explicitly loaded:

```sh
npm run admin:bootstrap -- --confirm-create-admin --email operator@example.invalid
```

The operator enters/confirm passwords at a no-echo TTY; no password argv/environment transport. Split UTF-8 chunks are decoded incrementally. Creation is only a new lowercase-email account: no promotion/reset/overwrite/re-enable. The fixed bootstrap role is admin and must exist in the profile; it does not override business permissions. Do not have an agent enter an operator password or record it. The generated bootstrap script also explicitly loads optional `.env`; the direct compiled entry point does not.

## Auth, ownership and API behavior

Only non-browser clients with HS256 bearer access + rotating **auth-body** refresh tokens are supported. Cookie/CSRF/browser flows are not implemented. Lowercase registration role is explicit and server-assigned; callers cannot choose admin. Argon2id parameters, password bounds, process-IP throttle, session-family replay behavior and revocation are fixed supported intent. Current account role/disabled state and current session are checked on access; roles are not trusted from a stale JWT claim. Refresh replay revokes the family including a concurrent winner: serialize refresh. Read [auth-security](auth-security.md) for precise transactional behavior/tradeoffs and [API](api.md) for endpoint shapes.

Business CRUD has explicit operation role/owner/override policy; UUID ID and subject ownership cannot be caller-written. Input/output allowlists, bounds and queries are validated. Internal User/Session persistence has no public CRUD. A local admin has no implicit cross-owner override: only an explicitly configured supported operation override applies. The separate positive Notes example has **none**.

## Database and migration limits

Only the exact registered **initial create-only** SQL/schema/layout can execute. No arbitrary evolving schema, reset, push, resolve, drop, destructive seed or forced reconciliation; production/unknown targets are refused. Library development migration authority is separate and process-local; CLI verify only uses a newly owned helper fixture. Implementation/execution receipts and runtime URLs do not authorize a user migration. [Migration policy/retry/recovery](migrations.md) distinguishes helper fixture approval from explicit development review.

## Privacy, storage and failure

Discovery is read-only Linux descriptor-relative traversal, bounded and excluding hidden/sensitive/generated paths. Exclusions are not a general secret detector. Static findings are not runtime proof. `.backend-kit` private metadata uses restricted modes, safe descriptors and exact bindings; snapshots can contain source, so never publish them. Evidence is redacted/bounded, not arbitrary-secret-proof; never feed unclassified hostile outputs or runtime secrets into portable artifacts. Children are not filesystem/network sandboxed; abrupt kills/detached children can require deliberate recovery.

Read actual check/completion/workflow reports for failures and cleanup identity/status. Preserve incomplete/blocked outcomes; do not waive unavailable metadata or unconfirmed helper cleanup. Recover only the recorded verified helper-owned container; no unrelated kills. No automatic stale-lock clearing. Keep target stable against concurrent mutation. Separate request is required to install/uninstall the companion or CLI; no profile/global changes occur here.
