# Positive Notes example (not deployed)

Intent: [`backend-spec.json`](../examples/notes/backend-spec.json). This is a complete explicit **non-browser/bearer/auth-body/lowercase user** example, not user requirements or approval. Cookies and literal `USER` remain incompatible; this example does not normalize such a request. The portable targetRoot is illustrative, not an existing service. Rebind to a newly selected canonical empty root, validate/render/check dependencies and review the actual plan before any creation. No hosted backend URL exists.

## Actual endpoint contract for this example only

Prefix/version and routes derive from this spec, not hardcoded universal endpoints. Internal User/Session have no generic CRUD. No health, role-management or password-reset route exists. Auth endpoint detail and status/error behavior are in [API](api.md); resource IO and permission projections below are this example's exact choices. Generated `RESOURCE_API.md` in each target enumerates that target's own enabled resource endpoints/models, not this table for arbitrary specs.

| Method | Route | Input | Success | Access |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/auth/register` | email, password (12–128) | 201 {id,email,role:user}; no token | public, throttled, role server-assigned |
| POST | `/api/v1/auth/login` | email, password | 200 {accessToken,refreshToken,expiresIn:900} | public, throttled |
| POST | `/api/v1/auth/refresh` | refreshToken in auth body | 200 rotated token pair, expiresIn:900 | refresh credential, throttled |
| POST | `/api/v1/auth/logout` | body ignored | 200 {success:true} | bearer; current family revoked |
| POST | `/api/v1/auth/change-password` | currentPassword,newPassword | 200 {success:true} | bearer, throttled; all sessions revoked |
| GET | `/api/v1/auth/me` | none | 200 {id,email,role} | bearer |
| POST | `/api/v1/notes` | required title, optional content | 201 {id,title,content} | user, subject owns new Note |
| GET | `/api/v1/notes` | limit 1–100 default20; offset ≥0 default0 | 200 array of {id,title,content} | user, own rows only |
| GET | `/api/v1/notes/:id` | UUID path | 200 {id,title,content} | user, own row only |
| PATCH | `/api/v1/notes/:id` | UUID; nonempty partial title/content | 200 {id,title,content} | user, own row only |
| DELETE | `/api/v1/notes/:id` | UUID path | 200 {success:true} | user, own row only |

No operation grants admin an override or business role; admin bootstrap alone does not make Notes accessible. Title is 1–100 characters and non-whitespace. Content is optional, 0–1000 characters; omitted creation content is persisted as null, returned as null. Caller ID/ownerId/role fields, unknown fields, non-list queries and unconfigured filters/sorts are refused. Lists use stable UUID order. Foreign/missing rows are 404; bad input/UUID/query 400; missing/invalid/revoked access 401; valid account with disallowed role403; conflicts409; unexpected persistence503. Resource responses are allowlisted and never expose ownerId or internal hashes/session rows.

Illustrative **HTTP shape**, not captured runtime data and not a shell command containing credentials:

```http
POST /api/v1/notes HTTP/1.1
Host: localhost:3000
Authorization: Bearer <access-token-from-local-client>
Content-Type: application/json

{"title":"A fixture note","content":"Optional text"}
```

```json
{"id":"00000000-0000-4000-8000-000000000001","title":"A fixture note","content":"Optional text"}
```

The UUID and text are illustrative, never a live response. Enter/manage auth credentials in a trusted local client; do not send tokens/passwords to the agent. Refresh tokens appear only in auth flows, never a resource request. CORS permits exactly http://localhost:3000 with credentials false; this is not cookie/browser support.

## Complete persisted application model

```text
User.id UUID PK 1 ──< Note.ownerId UUID FK (required)
                1 ──< Session.userId UUID FK (required)
ON DELETE RESTRICT / ON UPDATE CASCADE
Session.familyId groups rows; no separate Family table/FK
```

All scalar SQL columns below have **no SQL defaults**. UUID primary keys are generated client-side by Prisma; role/disabled/session values are supplied by auth/bootstrap. No internal model is a public business resource.

| Model.field | PostgreSQL type | Nullable | Key / creation |
| --- | --- | --- | --- |
| Note.id | UUID | no | PK; Prisma UUID |
| Note.title | TEXT | no | nonunique, HTTP 1–100 |
| Note.content | TEXT | yes | nonunique, HTTP 0–1000 |
| Note.ownerId | UUID | no | FK User.id, authenticated subject |
| User.id | UUID | no | PK; Prisma UUID |
| User.email | TEXT | no | unique, application lowercases |
| User.passwordHash | TEXT | no | native Argon2id |
| User.role | TEXT | no | user registration or local admin bootstrap |
| User.disabled | BOOLEAN | no | false on creation; disable revokes sessions |
| Session.id | UUID | no | PK; Prisma UUID |
| Session.userId | UUID | no | FK User.id, indexed |
| Session.familyId | UUID | no | indexed, auth-assigned |
| Session.tokenHash | TEXT | no | unique keyed HMAC-SHA256; never raw refresh |
| Session.createdAt | TIMESTAMP(3) | no | auth-assigned time |
| Session.expiresAt | TIMESTAMP(3) | no | absolute login +604800 seconds |
| Session.rotatedAt | TIMESTAMP(3) | yes | initially null, consumption time |
| Session.revokedAt | TIMESTAMP(3) | yes | initially null; consume/logout/replay/disable/password change |

The initial migration includes all tables, unique/session indexes, FKs and the disable-session-revocation function/trigger. Prisma deployment metadata `_prisma_migrations` is not an application resource; see [API persistence reference](api.md). No automatic existing-schema conversion or later migration generator. See [security/setup](security.md) for local runtime environment/TTY bootstrap, [CLI](cli-workflow.md) for actual approvals/commands, and [limits](limitations.md) for narrower verify scope and cleanup evidence requirements.
