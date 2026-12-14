# Supported Notes profile API and persistence

This reference describes the explicit `fixtures/specs/notes.json` test contract (the `body` field and read/list admin override), not all resources. The canonical user [Notes example](positive-notes.md) instead uses `content` and no admin business override; its complete models/endpoints are documented separately. Do not substitute one contract for the other.
Routes use the specification's prefix/version (`/api/v1`) and Note route (`notes`).
Responses below describe shapes, not captured credential values. Use a trusted non-browser
client; bearer access and auth-body refresh are the only supported transports.

## HTTP endpoints

Unknown input fields are rejected. Authentication runs before DTO validation for protected
handlers. Missing/malformed/expired/wrong-signature/issuer/audience/algorithm access tokens,
revoked/rotated/expired sessions, disabled/missing accounts and ineligible roles receive 401.
A valid eligible account outside an operation's allowed roles receives 403. No public admin,
User CRUD, Session CRUD, health, role-change, disable or password-recovery endpoints exist.

| Method | Full route | Access | Request | Successful response |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/auth/register` | Explicit public; throttled | `{ email, password }`; valid email ≤254, password 12–128 | **201** `{ id, email, role: "user" }`; no token |
| POST | `/api/v1/auth/login` | Explicit public; throttled | `{ email, password }`; valid email ≤254, password 1–128 | **200** `{ accessToken, refreshToken, expiresIn: 900 }` |
| POST | `/api/v1/auth/refresh` | Explicit public; throttled; refresh credential required | `{ refreshToken }`; bounded nonempty string | **200** `{ accessToken, refreshToken, expiresIn: 900 }`; old session consumed |
| POST | `/api/v1/auth/logout` | Bearer authenticated | No input fields used; current session comes only from verified bearer | **200** `{ success: true }`; current family revoked |
| POST | `/api/v1/auth/change-password` | Bearer authenticated; throttled | `{ currentPassword, newPassword }`; 1–128 and 12–128 | **200** `{ success: true }`; all account sessions revoked |
| GET | `/api/v1/auth/me` | Bearer authenticated; no admin requirement | No body/query | **200** `{ id, email, role }` |
| POST | `/api/v1/notes` | Approved create roles; subject becomes owner | `{ title, body }`; both required | **201** `{ id, title, body }` |
| GET | `/api/v1/notes` | Approved list roles; owner-scoped, fixture admin override | `limit` integer 1–100 (default 20); `offset` safe nonnegative integer (default 0) | **200** array of `{ id, title, body }`, ascending UUID order |
| GET | `/api/v1/notes/:id` | Approved read roles; owner-scoped, fixture admin override | UUID path | **200** `{ id, title, body }` |
| PATCH | `/api/v1/notes/:id` | Approved update roles; owner-scoped, **no admin override** | UUID path; nonempty partial `{ title?, body? }` update | **200** `{ id, title, body }` |
| DELETE | `/api/v1/notes/:id` | Approved delete roles; owner-scoped, **no admin override** | UUID path | **200** `{ success: true }` |

Notes: title is a string of 1–200 characters with at least one non-whitespace character;
body is a string of at most 10000 characters (empty allowed). IDs/owner fields/hash/role
cannot be submitted. Validation failures receive 400. Normal cross-owner read/update/delete
and missing IDs both receive 404; lists omit foreign rows. Invalid pagination/UUID receive 400.
Resource errors contain only `{statusCode,error}`: 400 `INVALID_INPUT`, 401 `UNAUTHENTICATED`,
403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `UNIQUE_CONFLICT` / `RELATION_CONFLICT` /
`INVARIANT_VIOLATION` / `RETRY_CONFLICT`, and unexpected persistence failures 503
`PERSISTENCE_UNAVAILABLE`. Resource body-parser failures are sanitized without echoing inputs.
Notes-only declares no filters/sorts: unknown query keys fail, including on non-list routes.
Unknown JSON fields receive 400 except
logout, whose body is ignored (never used to select another account/session).

Register duplicates/unavailable persistence use a generic 400 without account details.
Login has a generic 401 for unknown user/wrong password/disabled/ineligible account.
Refresh malformed credential strings receive 401; missing/non-string/overlong input receives400.
Authentication throttle denial is 429. All issued access JWTs use HS256, 900 seconds,
`iss=notes-api`, `aud=notes-client`; no role claim. Refresh families expire absolutely seven
days after login, rotate once, and revoke on replay. Concurrent refresh has one success,
then the losing replay revokes the family including the winning successor. Serialize refresh.
See [security and operator guide](auth-security.md) for transactions and local bootstrap.

The [declared-resource contract](resources.md) documents the separate Project/Note/Tag
fixture, typed query configuration, registered checks and fail-closed supported boundaries.
Generated `RESOURCE_API.md` enumerates every enabled resource endpoint and all persisted models
for each exact specification. Authentication endpoints above remain unchanged.

## Persisted models and integrity

```text
User.id UUID PK 1 ──────< Note.ownerId UUID required FK
                1 ──────< Session.userId UUID required FK
Both: ON DELETE RESTRICT / ON UPDATE CASCADE
Session.familyId: groups refresh rows; no separate family table / foreign key
```

All model fields below are explicit specification inputs. There are no SQL
column defaults. Prisma generates UUID primary keys client-side. Session timestamps are
supplied by AuthService/SessionService, and role/disabled by register/bootstrap. Ordinary
HTTP responses never include ownerId, passwordHash, tokenHash or Session rows.

| Model | Field | PostgreSQL type | Nullable | Integrity / creation |
| --- | --- | --- | --- | --- |
| User | id | UUID | no | PK; client UUID |
| User | email | TEXT | no | Unique index; validated/lowercased by application |
| User | passwordHash | TEXT | no | Native Argon2id; never empty |
| User | role | TEXT | no | Server-assigned user or explicit local admin; configured eligibility checked at runtime |
| User | disabled | BOOLEAN | no | false for registration/bootstrap; transition to true revokes sessions via trigger |
| Note | id | UUID | no | PK; client UUID |
| Note | title | TEXT | no | HTTP title validation |
| Note | body | TEXT | no | HTTP body validation |
| Note | ownerId | UUID | no | FK User.id, subject assigned by service |
| Session | id | UUID | no | PK; server-generated UUID |
| Session | userId | UUID | no | FK User.id; index |
| Session | familyId | UUID | no | server-generated family; index |
| Session | tokenHash | TEXT | no | Unique index; keyed HMAC-SHA256, no raw token |
| Session | createdAt | TIMESTAMP(3) | no | current application time |
| Session | expiresAt | TIMESTAMP(3) | no | original login+604800 seconds, retained on rotation |
| Session | rotatedAt | TIMESTAMP(3) | yes | null initially, current time on consumption |
| Session | revokedAt | TIMESTAMP(3) | yes | null initially, set on consumption/logout/replay/password change/disable |

`revoke_disabled_user_sessions` is an explicit AFTER UPDATE OF disabled trigger, not an
implicit client-side field. The initial create-only migration contains all tables, unique
indexes, FKs, session lookup indexes and trigger/function. Prisma's `_prisma_migrations`
is internal deployment metadata (migration id/name/checksum, start/finish/rollback timestamps,
logs/applied steps), not a resource. Existing account/schema conversion is **not** supported
by this initial migration. No migration is executed on build/generation/start. Only the
helper-owned disposable database is migrated by acceptance tests; user database authorization
and maintenance/pruning remain separate work.
