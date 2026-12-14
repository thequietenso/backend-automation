# Generated backend — declared scalar REST resources

This source includes native Argon2id password hashing, JWT authentication, rotating
hashed refresh sessions, declared scalar CRUD, per-operation roles/ownership and an
explicit local administrator bootstrap. See [the generated resource API/schema](RESOURCE_API.md)
for the exact enabled route set, input/output allowlists, models, relationships and checks.
Missing or disabled operations generate no route. User/Session remain internal auth models.
This is not arbitrary custom-rule execution or a completed automation/deployment recipe.

Use the Node/npm ranges and exact dependencies in package.json. Review scripts first:

```sh
npm ci --ignore-scripts
npm run build
npm test
cp .env.example .env
# Supply runtime settings privately; never commit .env.
# Required: PostgreSQL URL and two distinct random secrets of at least 32 bytes.
npm start
```

Build generates Prisma 7's ESM TypeScript client and compiles it with TypeScript.
Generation does not need database credentials or connect to a database. Start and
prisma:generate use Node's --env-file-if-exists loader. Startup validates configuration,
disables framework diagnostic logging, and binds only to 127.0.0.1:3000. No database
action runs on build, start or generation. Migration files are create-only proposals;
no migrate/push/reset/seed script or user migration CLI is provided. Separately review
and authorize database preparation. Never apply the initial migration to an existing
account schema as an upgrade. Installation disables lifecycle scripts; native binding
support must be verified on the chosen platform rather than replaced with bcrypt.

## Authentication and operator command

Only POST auth/register, auth/login and auth/refresh are explicitly public. Register
accepts email/password, assigns role user, and returns only id/email/role. Login and
refresh return accessToken/refreshToken/expiresIn. All other routes require
Authorization: Bearer with a valid HS256 access JWT and a current eligible account/session.
GET auth/me returns id/email/role. POST auth/logout revokes the current family;
POST auth/change-password accepts currentPassword/newPassword and revokes all sessions.
All routes use the approved API prefix/version (the Notes fixture chooses /api/v1).
Passwords are 12–128 characters for registration/change/bootstrap. Native Argon2id uses
19456 KiB, t=2, p=1. Auth endpoints share a bounded process/socket-IP throttle of 20/60s;
no proxy-header trust or shared distributed limiter is supplied. Login failures are generic.

Access JWTs use the specification's issuer/audience and lifetime (fixture 900 seconds).
Refresh credentials are opaque, stored only as keyed digests, and rotate atomically with
PostgreSQL user-row locking. Families retain their original expiry (fixture 7 days).
Reuse revokes the whole family, including a concurrent winner; serialize client refresh.
Logout/password change/disable deny old access and refresh sessions. Disabled→enabled
does not restore old sessions. Tokens belong only in specified auth bodies/bearer headers,
never logs or ordinary responses. Do not log request headers/bodies. CORS uses explicit
approved origins and Authorization/Content-Type, without credentials. Cookie/CSRF/browser
transport is unsupported and must not be substituted silently. Use a trusted non-browser
client, private runtime secrets and an independently reviewed TLS/deployment environment.

After separately authorized database preparation/configuration, explicitly create an admin:

```sh
npm run admin:bootstrap -- --confirm-create-admin --email operator@example.invalid
```

The email is illustrative. Password and confirmation come only from a local no-echo TTY,
never argv/environment/piped input. This is create-only: no promotion/reset/overwrite of
existing accounts, no automatic seed, and no public administrator-registration endpoint.
An abruptly killed process can require operator terminal recovery; no memory zeroization
claim is made for JavaScript strings.

## Resource contract and schema

Only explicitly enabled resource routes are generated. Approved per-operation roles
are enforced again in services; owner predicates are part of database reads/mutations.
Admin overrides apply only where declared, including writes only if explicitly approved.
Create assigns the subject; unknown fields and submitted owner fields are rejected.
Required/optional fields, string bounds, unique fields, operation-specific input and
response projections, and pagination defaults/maxima come from RESOURCE_API.md.
PATCH is nonempty and partial. Missing/foreign owner-scoped rows return 404, invalid
fields/UUID/pagination 400, invalid authentication 401 and wrong role 403.
List returns an array with a stable UUID tie-break; offset is nonnegative (default 0).
Filters use filter.FIELD.OP=value; sort uses sort=FIELD:asc (or desc). Both are explicitly
allowlisted and scalar-typed. Unknown/nested/private inputs and non-list query parameters fail.
Resource errors are sanitized {statusCode,error}; unique/FK/invariant/serialization failures
return controlled 409 codes. Parent references must belong to the calling subject, even for
admin callers. Every operation rechecks current account policy inside a serializable
transaction. The registered max-owned-records check runs after writes and rolls back on
failure; custom rules/SQL are rejected, not interpreted.

RESOURCE_API.md and prisma/schema.prisma are authoritative for this generated project's
models, nullability, relationships and enabled routes. No Notes-only schema is implied.
UUID primary keys are generated by the persistence client, not SQL column defaults.
Declared foreign keys restrict deletion and cascade key updates. Session userId/familyId
have indexes; a reviewed PostgreSQL trigger revokes sessions on account disable.
Private fields, raw refresh credentials/hashes and owner fields are not ordinary resource
response fields. There is no User/Session CRUD, public role-edit/disable, recovery or MFA endpoint.

## Verification boundary

Generated npm test checks configuration only. The backend-automation generator's external
integration suites perform clean installation/build, actual PostgreSQL/native-Argon2,
JWT/refresh/race/roles/ownership, private-field/log and pseudo-TTY bootstrap acceptance.
Auth acceptance uses real production NestFactory modules/configuration without mocks or
test bypass. The separate Notes persistence regression uses a test-only external DI override;
no testing framework, test principal or runtime bypass is shipped in this generated project.
The tool's public verify --disposable checks the actual declared resource surface,
including operation absence, IO/uniqueness, roles/ownership/overrides, parent constraints,
queries and record-limit invariants using synthetic fixtures in a new helper-owned DB.
A separately reviewed --project-contract canonical export adapter can test project-specific
source against the same fixed JWT/REST contract; arbitrary npm tests cannot replace it.
Read immutable check/manifest/workflow evidence and exact cleanup status. Catalog-wide
recipe/platform promotion and the parent project's final full validation/review remain separate.
