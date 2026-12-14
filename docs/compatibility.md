# Dependency compatibility decisions

## Status and boundary

The resolver, registry GET client, JSON report and `backend-kit dependencies check --spec` distinguish metadata compatibility from runtime acceptance. A successful metadata check returns `metadataCompatible: true`, `integrationStatus: "pending"`, **`status: "blocked"`**, and CLI exit 1. `supported` is reserved for integration-tested catalog entries; no caller-supplied flag can enable it. Bounded helper acceptance does not promote broad catalog/platform support.

This command does not generate target files, install packages, invoke npm/target scripts, connect to PostgreSQL or execute a recipe. Fresh metadata, locked installation and runtime acceptance are distinct evidence levels.

## Use

```sh
npm run build
node dist/cli.js dependencies check --spec examples/notes/backend-spec.json
# Deliberately unavailable; no network GET, cached-evidence substitution or target inspection:
node dist/cli.js dependencies check --spec examples/notes/backend-spec.json --offline
# Existing-project changes require separately approved, digest-bound dependency intent:
node dist/cli.js dependencies check --spec path/to/spec.json --upgrade-receipt path/to/upgrade-approval.json
```

Reports go to stdout as JSON; no implicit evidence/output file is written. Exit 0 is reserved for `supported`; blocked/unavailable decisions exit 1. Invalid CLI flags/inputs fail before a report and do not echo input values. Only the shown options are accepted; duplicate options and installation/execution flags are rejected.

`inspect-and-complete` statically inventories the exact specification target through the existing Linux read-only discovery path, before registry requests. Discovery uncertainties and unreadable targets prevent compatibility claims. No target is inspected in offline mode. Create mode does not inspect the target.

## Contracts and approval

Shared types live in `src/contracts/dependencies.ts`. `dependencySelectionSchema` is used by `BackendSpec`, not redefined by the CLI. Selection requires **`recipeId`**, complete exact package pins, strategy and `allowUpgrade`. It participates in canonical rendering/digests. Changing recipe identity, package version or runtime requires reapproval even if revision is unchanged; missing keys fail closed with no silent conversion of old specs/receipts.

`fetchMetadata(packageName)` returns sanitized `RegistryEvidence`: package identity, fixed official registry URL, actual fetch timestamp, tags and version records containing engines, peer/optional-peer and dependency constraints, and deprecation state. It omits scripts, tarballs, maintainers and arbitrary package fields. Invalid package names are rejected **before** network access. HTTPS redirects are forbidden. Requests have separate 15-second headers and positive-byte inactivity bounds, a 60-second hard transport total, and a 64 MiB decoded-body cap; timers/readers are cleaned up and failures are sanitized. Total elapsed checks also cover metadata processing, without claiming synchronous JSON CPU preemption. Malformed historical records are omitted; a missing/malformed selected version cannot pass. Transport/HTTP/JSON errors become unavailable without echoing responses or private error text. There is no installation, npm invocation, cache or registry override in this client.

`resolveDependencies(request, evidence)` is a decision function, not authority to change a project. It validates the spec, binds `specDigest`, matches one trusted exact recipe package set and checks:

- All requested versions are stable canonical semvers, have no duplicate/extra/missing packages, and exactly match the named candidate. `latest` is just an observation: a prerelease tagged `latest` is **not** stable. New stable versions/majors are reported, never auto-selected.
- The **whole** requested Node/npm ranges must be subsets of trusted recipe and selected-package engine ranges, not merely overlap. The pinned npm version must satisfy the requested npm range. Unknown majors are blocked even when a registry engine says `>=`.
- Every required peer must be selected with a satisfying version. An absent optional peer is allowed; an installed/selected optional peer must satisfy its range. Constraints between selected direct dependencies are also checked. Deprecated selected packages block compatibility.
- Every selected package needs exactly one fresh official-source observation (maximum age 24 hours, maximum future clock tolerance 60 seconds), and exactly one record for the pinned version. Missing, duplicate, stale, wrong-source or unavailable evidence yields unavailable rather than guessed compatibility. Offline always yields unavailable, even if evidence is supplied.
- For existing projects, manifest ranges and lockfile exact versions remain separate observations. A range is not a locked version. Any selected existing-package change—including patch/minor changes, major upgrades, a manifest conflict, or a missing/unresolved lock—requires both `allowUpgrade: true` and a matching **dependency-upgrade** receipt. An implement receipt, stale receipt or boolean alone is insufficient. Newly required packages not observed in the existing project are not classified as upgrades. Missing/uncertain inventories block the check.

The three universal discovery disclaimers about excluded files, route registration and static permission signals are not dependency blockers; other uncertainty codes remain blockers. Metadata evidence is not cryptographic provenance. Trusted local callers can construct request/evidence objects; approval receipts remain local human-intent guardrails, not signed identities. Only the CLI's registry client performs actual live discovery. There is no externally supplied recipe catalog or integration-success override.

## Registered exact candidate

Recipe ID: **`nestjs12-prisma7-pg-jwt-v1`**. Recipe Node envelope: `^22.22.3 || ^24.15.0 || ^26.0.0`; npm envelope: `^12.0.0`. The Notes fixture requests Node `^26.0.0` and npm `^12.0.0`. The higher lower-bounds are a conservative recipe policy informed by Nest tooling and npm requirements, not a claim that all Nest applications require schematics.

| Package | Exact candidate |
| --- | --- |
| `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express` | `12.5.1` each |
| `@nestjs/jwt` | `12.0.5` |
| `prisma`, `@prisma/client`, `@prisma/adapter-pg` | `7.10.1` each |
| `pg` | `8.23.1` |
| `reflect-metadata` | `0.2.2` |
| `rxjs` | `7.8.2` |
| `argon2` | `0.45.2` |
| `class-validator` | `0.15.1` |
| `class-transformer` | `0.5.1` |
| `typescript` (backend compiler) | `6.0.3` |
| `npm` (toolchain metadata, not installed in generated backend) | `12.2.2` |
| `@types/node` (backend build types) | `26.6.6` |

The package set is exact; npm is toolchain metadata rather than a generated application dependency. Changing the selected set invalidates intent and requires reapproval. The dependency resolver checks selected constraints, not a complete transitive lockfile solve or native binding, JWT/session, CRUD or PostgreSQL acceptance. Generated application installation and helper checks are separately authorized.

## Primary references and source evidence

- [Nest migration guide](https://docs.nestjs.com/migration-guide) and [authentication guidance](https://docs.nestjs.com/security/authentication).
- [Official JWT module](https://github.com/nestjs/jwt): JWT signing does not itself prove refresh rotation, logout revocation or ownership.
- [Prisma 7 upgrade guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7) and [versioned adapter reference](https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/database-drivers): the registered recipe uses ESM, explicit generated-client output, Prisma config and pg adapter wiring, not legacy Prisma 6 setup.
- [node-postgres](https://node-postgres.com/) and [node-argon2](https://github.com/ranisalt/node-argon2): engine compatibility is not native/driver host acceptance.
- [Node releases](https://github.com/nodejs/Release) and [npm semver](https://github.com/npm/node-semver): tags are observations, not authority; ranges use pinned semver subset/prerelease semantics rather than string comparison.

Source-only sanitized metadata/document retrieval records under `docs/evidence/` date from November 17, 2026. They retain retrieval times/content hashes and selected observations for reproducibility, are not current release advice, are not included in installed payloads, and are **never** used as offline compatibility caches. Fetch fresh evidence for actual operations; no newest-stable claim is made by this document.

## Verification and limits

```sh
npm exec -- vitest run tests/unit/dependencies.test.ts
npm run build
npm audit --omit=dev
```

Synthetic registry tests cover prereleases, recipe/set matching, Node/npm engines, peers/optional peers, selected internal dependency ranges, unavailable/stale/malformed/duplicate/missing evidence, upgrade approvals and digest invalidation, transport bounds/errors/redaction and CLI options. They are not live registry or runtime acceptance. Large packuments remain bounded by the 64 MiB decoded cap and separate headers/inactivity/hard-total deadlines; failures do not trigger retries, cached acceptance or weaker metadata coverage.

The tested host is Linux/Node26.7.0/npm12.2.2. Other Node/OS combinations are not certified. Audits describe the audited graph/time, not every generated graph or runtime security. No implicit upgrades or force fixes are authorized. Read [limitations](limitations.md), [manual workflow](standalone-cli.md) and [verification](verification.md) for the distinct install, native auth, helper DB, cleanup and user-deployment boundaries.
