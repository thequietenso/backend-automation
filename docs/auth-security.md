# Generated JWT/session security

## Scope and approval

This describes the supported **User/Session/Note** JWT profile, not arbitrary authentication or a production rollout. The complete specification explicitly includes User.role/disabled, all Session fields and restrictive User relation, HS256, change-password, KDF parameters, local bootstrap, process-IP throttling and all-session password-change/disable revocation. None of these columns is silently injected into an older schema: `assertAuthProfile` rejects missing/incompatible persistence. This is create-only generation, not an upgrade migration for existing accounts. New projects need their own reviewed specification and intent; database execution authorization remains separate.

## Source and request flow

```text
src/generation/auth.ts                  # profile validation, auth files/policy, reviewed trigger SQL
src/generation/resources.ts             # migration and Note permission decorators
src/recipes/postgres-stable/scaffold.ts # modules/configuration/scripts
 templates/nest-rest/
  auth/
    auth.dto.ts, auth.controller.ts, auth.service.ts, auth.module.ts
    password.ts, session.service.ts, principal.provider.ts
    auth.guard.ts, roles.guard.ts, metadata.ts, throttle.guard.ts
  admin/bootstrap.ts, secure-input.ts
  notes/                               # owner/role enforcement and safe response mapping
```

Generated `AppModule` imports Prisma, global Auth, and Resources modules. `AuthGuard`
protects every registered handler by default. Only register/login/refresh have explicit
`@Public()` metadata. `RolesGuard` resolves handler/class metadata after authentication,
loads the current role, and returns 403 for a valid account outside the handler policy.
The Note service independently loads current account/role and enforces each operation's
approved roles. Read/list/update/delete use owner predicates in the actual database
query unless that operation explicitly grants an override. Create always assigns the
subject; callers cannot attach another owner. The fixture's admin override is **read/list
only**, never update/delete. `me` needs authentication but not an administrator role.

`PrincipalProvider` validates a bearer token against persisted state. It has no test
header, environment switch, static principal or production bypass. The stable
`notes/principal.provider.ts` re-exports the same token solely so the existing external
Nest testing harness can override it. Auth acceptance uses the real `NestFactory`,
production modules and generated application configuration without DI overrides or mocks.

## Passwords and access JWTs

- Native `argon2@0.45.2`, Argon2id v19, random library-generated salt, 32-byte hash,
  memory **19456 KiB**, time cost **2**, parallelism **1**. These explicit fixture
  settings meet OWASP's 19 MiB/t=2/p=1 minimum; they are not claims about every host's
  desired tuning. The library's stronger defaults are not silently substituted.
  Acceptance loads the native binding and verifies both matching and wrong passwords.
- Password input: 12–128 characters for register/change/bootstrap; login/current-password
  are bounded 1–128 to allow generic wrong-credential failure. Passwords are not trimmed,
  normalized or logged. Email is bounded/validated and lowercased. Public registration
  cannot choose role; it always creates enabled `user`. No empty-hash account seed exists.
- Access JWT: approved **HS256 only**, 900 seconds, issuer `notes-api`, audience
  `notes-client`, UUID subject and session ID. Verification checks signature, algorithm,
  expiration, issuer/audience and required exp/iat/sub/sid claims. Refresh tokens cannot
  authenticate as access tokens. Access tokens carry no role or private account fields.
- Every request checks current session expiry/revocation/rotation and current enabled
  account plus configured role eligibility. Role demotion affects old access tokens
  immediately. Logout, disable and password change also deny previously issued access.
- Runtime config requires two distinct non-placeholder secrets, at least 32 bytes each,
  and a validated PostgreSQL URL. No fallback keys. Validation does not prove entropy:
  operators must generate random secrets privately. No secret value belongs in a spec.

## Refresh state and concurrency

Refresh credentials are opaque `session-UUID.random-32-byte-base64url-secret`, not JWTs.
Only their HMAC-SHA256 digest (keyed by the independent refresh secret) is stored in
Session.tokenHash. Session also stores user/family IDs, created/expiry timestamps, and
nullable rotation/revocation timestamps. Tokens occur only in login/refresh responses
and dedicated refresh request bodies; never in Note/profile responses or logs.

Login, refresh, logout and password change serialize on the User row using PostgreSQL
`SELECT ... FOR UPDATE` inside Prisma interactive transactions. Login rechecks the
password hash/enabled/role after locking, so a concurrent password change cannot issue
a session for the old password. Refresh verifies the digest before treating a request
as replay; guessing an ID/secret must not revoke a legitimate family. A valid refresh
marks the old row rotated/revoked and inserts exactly one successor in the same
transaction. The family's original absolute seven-day expiry is retained, not extended.
A rotated/revoked/expired token revokes all live family rows. Revocation is committed
**before** the generic 401 is thrown; throwing inside the transaction would roll it back.

For two simultaneous valid refresh requests, exactly one HTTP response succeeds. The
loser is treated as reuse and revokes the entire family, **including the winner's new
session**. This deliberately fail-closed policy can force a new login after client
retry/races; clients must serialize refresh. A separate login family is not revoked by
logout/replay. Password change revokes all of the user's families atomically. An explicit
PostgreSQL trigger revokes all sessions on a false→true disabled transition, including
when an operator later re-enables the account. There is no public disable or role-edit API.
No automatic session pruning is supplied; retain replay state through family expiry and
review maintenance separately. Raw database administrators remain trusted operators.

## Local administrator bootstrap

After separately authorized database preparation and private runtime configuration:

```sh
npm run build
npm run admin:bootstrap -- --confirm-create-admin --email operator@example.invalid
```

The email above is illustrative. This is an explicit, local, **create-only** command,
not an HTTP endpoint or automatic seed. It requires stdin/stdout TTYs, switches input to
raw no-echo mode before prompting, asks for a password and confirmation, restores terminal
mode on normal completion/input cancellation, and hashes with the same native Argon2id.
No password flag/environment-variable transport exists. Piped stdin, missing confirmation
flag, mismatched/invalid passwords, existing accounts and unknown flags fail. Existing
accounts are never promoted, overwritten, reset or re-enabled. Secure JS strings cannot
be guaranteed zeroized; do not use an untrusted terminal/host. Abrupt process/host death
can require terminal recovery by the operator. Acceptance uses an actual POSIX pseudo-TTY,
asserts the password was not echoed, verifies the stored native hash/admin role, and checks
that a second invocation cannot change the existing account.

## Abuse, CORS, logging and deployment limits

The approved throttle is 20 attempts per 60 seconds per socket IP per process, shared
across register/login/refresh/change-password, before expensive hashing. Expired buckets
are removed and capacity is capped at 10000 IPs (fail closed when full). Forwarded headers
are not trusted. Unknown-user login performs the same native KDF against an application
startup dummy hash and returns the same fixed 401 as wrong credentials/disabled account.
Registration uses a generic failure, but this is not a claim of perfect timing privacy.

CORS uses only approved explicit origins and GET/POST/PATCH/DELETE with Content-Type and
Authorization, credentials false. Only non-browser bearer/auth-body transport is supported;
request cookies do not authenticate and cookie transport is rejected during spec validation.
There is **no cookie/CSRF/browser-storage recipe**. CORS is not authentication. The server
binds loopback; TLS, proxy trust, shared/distributed throttling, persistent deployment,
mail verification, password recovery, MFA and monitoring are outside this fixture.

Framework logging is disabled to prevent raw connection/auth diagnostics; startup errors
use fixed messages. Do not add request-body/header logging. Acceptance rejects credential,
JWT, refresh-token, password/hash-field and digest emissions **before** redaction, then
sanitizes captured evidence. Safe responses are field-allowlisted, not entire Prisma users
or sessions. Existing evidence redaction does not make arbitrary third-party logs safe.

## Verification and sources

`npm test -- tests/integration/auth.test.ts tests/integration/authorization.test.ts
 tests/integration/notes.test.ts` runs generated clean installs/builds and real PostgreSQL
checks across password, token/session and permission gates. The separate restricted-create test fixture
explicitly removes admin from create roles to prove per-operation enforcement at both
HTTP and direct service boundaries. No fake DB, bcrypt fallback, mock JWT/clock or DI auth
bypass is used for auth acceptance. Infrastructure failure fails rather than skips.
The Notes persistence regression still uses its explicit external-only test provider.

Primary sources retrieved on November 17, 2026 are recorded with content hashes in
`evidence/2026-11-17-auth-docs.json`: Nest authentication/JWT source, node-argon2 source,
Prisma transaction guide, and OWASP password storage guidance. Exact selected npm tarball
APIs were inspected for @nestjs/jwt 12.0.5 and argon2 0.45.2; real generation/build verifies
Prisma 7.10.1 ESM generated types and PostgreSQL transaction/updateManyAndReturn APIs.
No CommonJS/legacy Prisma generator or bcrypt recipe is used. Source-only retrieval snapshots under `docs/evidence/` are reproducibility records, not current upstream recommendations or an offline approval cache. Runtime evidence and cleanup identities stay private. Abrupt SIGKILL/host failure still needs explicit operator recovery by exact helper identity, never blanket prune. Bounded host checks do not promote broad recipe integration status or production certification.
