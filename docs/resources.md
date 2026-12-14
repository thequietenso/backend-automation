# Declared scalar REST resources

`generateResources(spec)` returns the registered `GeneratedFile[]` interface.
Files flow through the same registered safe-create ChangeSet and separately reviewed initial
migration plan/receipt. No database commands, SQL, callbacks or executable custom rules are
accepted from a specification. This is a supported profile, not arbitrary business automation.

## Canonical intent and approval

Each resource must explicitly declare `kind`, `operations`, `permissions`, `filters`, `sorts` and `checks`; permissions alone do not declare routes. Specifications missing these keys fail closed. All metadata participates in canonical rendering/digest calculation, so changed intent invalidates old receipts.
Even an intent edit without a revision bump invalidates an old receipt; bump revision and obtain
new approval for deliberate changes. Schema version remains 1 within this pre-release contract.

Illustrative resource fragment (other required resource/specification keys omitted):

```json
{
  "kind": "business",
  "operations": [
    { "operation": "create", "enabled": true, "inputFields": ["title"], "outputFields": ["id", "title"] },
    { "operation": "list", "enabled": true, "inputFields": [], "outputFields": ["id", "title"] },
    { "operation": "update", "enabled": false, "inputFields": ["title"], "outputFields": ["id", "title"] }
  ],
  "filters": [{ "field": "title", "operators": ["eq", "contains"] }],
  "sorts": ["title", "id"],
  "checks": [{ "id": "max-owned-records", "limit": 2 }]
}
```

Operation identifiers retain canonical `read` for the single-resource **GET**. HTTP mapping:
create=POST collection, list=GET collection, read=GET `/:id`, update=PATCH `/:id`,
delete=DELETE `/:id`. An absent operation or `enabled:false` produces **no decorated method
and no route**, not a handler that merely returns forbidden. Every enabled operation needs
an authenticated permission policy. Permissions alone never create routes. User/Session are
`internal-auth` and must have empty operations/permissions/query/check configuration; neither
can become generic CRUD. Auth registration/session/bootstrap retain their dedicated handlers.

## Supported profile and limits

- Business models have distinct PascalCase names, UUID `id` primary keys and a required UUID
  owner field referencing `User.id`. Other fields are string, integer, boolean, UUID or datetime;
  optional fields are nullable. Strings require explicit min/max bounds, maximum 10000 characters.
  Non-whitespace is required when minLength > 0; lengths are JavaScript UTF-16 code units.
- PostgreSQL integers are bounded signed 32-bit numbers. No JSON string-to-number/boolean coercion.
  UUIDs are checked. Datetimes use canonical UTC `YYYY-MM-DDTHH:mm:ss.sssZ`, not free-form dates.
  Optional scalars accept explicit null; required scalars reject it. Omitted optional create values
  become database null; omitted PATCH fields retain their previous values.
- POST must include every required client-set field. PATCH must be nonempty and is partial.
  IDs/ownership are always server assigned, never client-writable. Per-operation output lists
  become database `select` projections, not post-fetch secret filtering.
- `private:true` fields, owner fields and credential-like names cannot enter input/output/filter/sort
  allowlists. Required non-generated fields must be present in enabled create inputs, so a required
  private field with no trusted creation path fails closed. This is conservative naming detection,
  not a general secret classifier; explicitly mark sensitive custom fields private.
- Business references target another business model's `id`, use the same owner-field name and
  restrict deletion. No self-reference profile, nested create/connect, include/select client API,
  compound keys, enums, decimals, JSON, arrays, cascade deletes or arbitrary rule language.
- Parent association on create/update requires that parent to belong to the current subject,
  even if that subject has a read/admin override. Missing and foreign parents both return 404.
  Every business owner references User; Session.userId→User.id is the only internal-auth relation.
- Custom rules not in the registered check schema are rejected. They require separate reviewed
  implementation and tests, never silently ignored or translated into SQL by an agent.

## Queries and authorization

List query syntax: `limit=20&offset=0&filter.title.contains=word&sort=title:asc`.
Only declared fields/operators are accepted; duplicate parameters, arrays, objects, unknown keys,
unknown directions, private keys, nested fields and wrong scalar types fail with 400.
`eq` supports every scalar, `contains` strings only, `gte`/`lte` integers/datetimes only.
Contains escapes SQL LIKE wildcard characters so `%`/`_` are literal text. Filter conjunctions
are always AND-ed with the authorization predicate; no client OR can replace it.
One allowlisted sort is accepted with an ascending UUID tie-break. Without sort, UUID asc.
All non-list resource handlers reject query parameters rather than silently ignoring them.

Both fixtures explicitly choose **default 20 / maximum 100**; the contract refuses a max above
100. Limits are positive integers; offsets are nonnegative safe integers. Lists return arrays,
not total-count envelopes. Offset pagination is not a stable snapshot across requests.

Every operation checks current account existence, disabled status and operation-specific roles
inside its serializable PostgreSQL transaction. The database read/update/delete query contains
its owner predicate unless that operation explicitly authorizes an admin override. No global
fetch followed by a controller-only ownership check. Create always assigns the subject.

Registered `max-owned-records(limit)` runs **after** the write in the same serializable transaction.
Failure rolls the write back. Serializable conflicts yield a controlled retry error, not an
automatic request replay. Clients need deliberate retry/idempotency handling; no idempotency-key
or retry orchestration is claimed. The concurrency acceptance test proves two parallel inserts
cannot exceed the declared capacity.

## Errors

Business-resource responses expose only `{ "statusCode": number, "error": "CODE" }` on failure:

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | INVALID_INPUT | Invalid body, JSON parsing, UUID, query, scalar or allowlist |
| 401 | UNAUTHENTICATED | Invalid/missing authentication or inactive account |
| 403 | FORBIDDEN | Eligible account lacks this operation's role |
| 404 | NOT_FOUND | Missing/foreign row or parent; disabled service operation |
| 409 | UNIQUE_CONFLICT | Database unique constraint rejected create/update |
| 409 | RELATION_CONFLICT | Database FK restricted delete or other FK write failure |
| 409 | INVARIANT_VIOLATION | Registered post-write invariant failed, transaction rolled back |
| 409 | RETRY_CONFLICT | Serializable database conflict; transaction rolled back |
| 503 | PERSISTENCE_UNAVAILABLE | Unexpected persistence failure; raw details withheld |

Controller and business-path global parser filters omit SQL, schema details, input content,
Prisma diagnostics and connection values. Dedicated authentication error behavior is unchanged;
the boundary delegates non-resource paths to Nest's existing handler. Missing HTTP routes remain
404; neither this API nor error shape discloses a foreign row's existence.

## Project/Note/Tag fixture

This is not name-specific implementation: Tag exercises scalar types and disabled/omitted routes;
a generation test renames it to Bookmark. Models and enabled endpoints are generated by the same
resource rules. Auth endpoint/persistence reference: [API and schema](api.md).

```text
User.id <── Project.ownerId
User.id <── Note.ownerId       Project.id <── Note.projectId
User.id <── Tag.ownerId
User.id <── Session.userId
```

All arrows are restrictive FKs with key-update cascade. Every model uses client-generated UUID
primary keys; there are no SQL column defaults. User and Session fields/indexes/disable trigger
are unchanged from the [auth persistence tables](api.md#persisted-models-and-integrity).

| Model | Fields (required unless marked nullable) | Additional integrity |
| --- | --- | --- |
| Project | id UUID, ownerId UUID, title TEXT | title globally unique; 1–200 chars; maximum two per owner |
| Note | id UUID, ownerId UUID, projectId UUID, title TEXT, body TEXT | title 1–200; body 0–10000; parent owner bound |
| Tag | id UUID, ownerId UUID, title TEXT, rank INTEGER, active BOOLEAN, dueAt TIMESTAMP(3) nullable, internalMemo TEXT nullable | title globally unique; internalMemo private/no input or output route |

| Method | Full path | Inputs/query | Response | Roles/ownership |
| --- | --- | --- | --- | --- |
| POST | /api/v1/projects | title | 201 id,title | user/admin; subject owner |
| GET | /api/v1/projects | pagination, title eq/contains, sort title/id | 200 array id,title | user/admin; own rows; admin read/list override only |
| GET | /api/v1/projects/:id | UUID | 200 id,title | same read policy |
| PATCH | /api/v1/projects/:id | partial title | 200 id,title | user/admin; own rows only |
| DELETE | /api/v1/projects/:id | UUID | 200 success:true | user/admin; own rows only; FK restrict |
| POST | /api/v1/notes | title,body,projectId | 201 id,title,body,projectId | user only; subject owner |
| GET | /api/v1/notes | pagination, title eq/contains, projectId eq, sort title/id | 200 array of note projections | user only; own rows |
| GET | /api/v1/notes/:id | UUID | 200 id,title,body,projectId | user only; own rows |
| PATCH | /api/v1/notes/:id | partial title/body/projectId | 200 same note projection | user only; own rows, own referenced parent |
| DELETE | /api/v1/notes/:id | UUID | 200 success:true | user only; own rows |
| POST | /api/v1/tags | title,rank,active; optional dueAt | 201 id,title,rank,active,dueAt | user/admin; subject owner |
| GET | /api/v1/tags | pagination; title eq/contains, rank eq/gte/lte, active eq, dueAt gte/lte; sort title/id/rank/dueAt | 200 array of tag projections | user/admin; own rows; declared admin list override |

Tag read/delete are absent; update is explicitly disabled. All three produce no routes.
Generated `RESOURCE_API.md` derives the exact endpoint and complete model tables from the same
validated intent; its route table is regression-tested against every enabled operation.

## Verification and migration boundary

```sh
npm test -- tests/integration/crud.test.ts tests/integration/crud-migrations.test.ts
npm test -- tests/unit/resource-intent.test.ts tests/unit/resource-profile.test.ts
npm test
npm run build
```

The external harness uses real production Nest/auth modules, native Argon2 and helper-owned
PostgreSQL, with separate persisted-record assertions. The rollback test installs a **test-only**
fixed trigger/sequence: its nontransactional sequence advances on the attempted INSERT while
independent reads prove the rejected row is absent. The probe is removed in finally, never
emitted into generated code or accepted through spec SQL.

Schema/relationship changes are integrated into the exact create-only Prisma schema and initial
migration. Changed accepted specs invalidate implement/migration receipts. Existing completed
schemas are **not** upgraded by this workflow: changed source/schema/history blocks for separate
baseline/upgrade review. Tests prove new Project/Note/Tag initial apply, stale receipt denial and
that the old Notes DB remains untouched. This does not authorize user DB execution. The [CLI workflow](cli-workflow.md) separately reviews install/verification, and [repair](repairs.md) is bounded to existing TypeScript; general evolving-schema migrations remain unsupported.
