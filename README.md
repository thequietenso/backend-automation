# Backend Automation

A deterministic local CLI for reviewed NestJS/TypeScript/npm/Prisma/PostgreSQL REST backends. `backend-kit` validates explicit specifications, renders exact create plans, separately installs dependencies, inspects existing code read-only, applies bounded reviewed repairs, and verifies against newly owned disposable PostgreSQL helpers.

**Public preview 0.2.0 · Linux only · MIT.** No Hermes, LLM subscription, model or API key is required. This is not a hosted backend or production-deployment system. Other allowed Node versions are not certified by the tested Linux / Node **26.7.0** / npm **12.2.2** host.

## Install the CLI

Prerequisites: Linux/procfs, `curl`, Node matching **`^22.12.0 || ^24.0.0 || >=26.0.0`**, and npm **9 or newer**. Registry access is needed to install the locked production dependencies. No sudo, global npm install or compiler is required. Docker and PostgreSQL tools are **not** needed for help, validation, rendering or planning.

Pinned one-line installer (review the trust boundary before executing downloaded code):

```sh
curl -fsSL https://raw.githubusercontent.com/thequietenso/backend-automation/v0.2.0/install.mjs | node --input-type=module
```

Download and inspect instead, in a directory you own:

```sh
curl -fSL https://raw.githubusercontent.com/thequietenso/backend-automation/v0.2.0/install.mjs -o install.mjs
# Read the complete file with your editor before executing it.
node install.mjs
```

The installer fetches the exact GitHub release archive, manifest and SHA256SUMS, validates the complete bounded member inventory, runs locked production-only `npm ci --ignore-scripts`, and checks the staged CLI's exact `--version` with the installing Node before exposing a launcher. Same-release checksums detect corruption; **they are not independent publisher authenticity**. You still trust the repository, installer and npm packages. There is no npm publication or backend approval hidden in installation.

Defaults:

| Setting | Default |
| --- | --- |
| `BACKEND_KIT_VERSION` | `0.2.0` |
| `BACKEND_KIT_HOME` | `${XDG_DATA_HOME:-$HOME/.local/share}/backend-kit` |
| `BACKEND_KIT_BIN_DIR` | `$HOME/.local/bin` |
| Payload | `$BACKEND_KIT_HOME/versions/0.2.0` |

For external storage, use **canonical actual absolute directories** you own, with no symlink/alias ancestors. Set overrides in the shell running the installer (not only on the `curl` side of a pipe):

```sh
export BACKEND_KIT_HOME="/path/to/canonical/owned/data/backend-kit"
export BACKEND_KIT_BIN_DIR="/path/to/canonical/owned/bin"
# Then run the pinned installer above.
```

The installer prints the exact executable and example paths. It never changes PATH, shell profiles, Hermes profiles or global npm configuration. Add the printed bin directory to PATH yourself if desired; otherwise invoke its absolute executable path. See [installation and recovery](docs/installation.md) before updating or removing anything.

## First complete example: no mutation or database

Use an existing canonical workspace **outside any source repository**. The JSON example has complete explicit choices, not defaults or user approval. Review [its API and all persisted models](docs/positive-notes.md) before adapting it.

```sh
umask 077
KIT_HOME="${BACKEND_KIT_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/backend-kit}"
KIT_BIN="${BACKEND_KIT_BIN_DIR:-$HOME/.local/bin}/backend-kit"
KIT_PAYLOAD="$KIT_HOME/versions/0.2.0"
"$KIT_BIN" --version
# Run from an existing owned workspace outside Git, not from the tool checkout.
RUN_ROOT="$(mktemp -d "$PWD/backend-kit-notes.XXXXXX")"
mkdir "$RUN_ROOT/backend"
export TARGET_ROOT="$(realpath "$RUN_ROOT/backend")"
export SPEC_FILE="$RUN_ROOT/reviewed-spec.json" KIT_PAYLOAD
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, realpathSync, readdirSync } from 'node:fs';
const spec = JSON.parse(readFileSync(process.env.KIT_PAYLOAD + '/examples/notes/backend-spec.json', 'utf8'));
const root = realpathSync(process.env.TARGET_ROOT);
if (readdirSync(root).length) throw new Error('Choose an existing EMPTY owned target');
spec.targetRoot = root;
writeFileSync(process.env.SPEC_FILE, JSON.stringify(spec, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
NODE
"$KIT_BIN" spec validate "$SPEC_FILE"
"$KIT_BIN" spec render "$SPEC_FILE"
"$KIT_BIN" create --spec "$SPEC_FILE" --plan
```

Only `targetRoot` is rebound; read and deliberately edit the entire specification for your requirements. The example selects Node `^26.0.0`, npm `^12.0.0` and exact npm 12.2.2, narrower than the CLI's own engine range. Environment **names**, never passwords/tokens/DB URLs, belong in specs.

`dependencies check --spec "$SPEC_FILE"` consults fresh official metadata. **Read the JSON even on exit 1:** `metadataCompatible:true` plus `integrationStatus:pending` / `status:blocked` is different from unavailable/incompatible evidence, but is not catalog integration support. `--offline` returns unavailable, not cached authorization. No silent package selection, major upgrade or broader-platform certification occurs.

## Review before changing or executing a backend

The [manual guide](docs/standalone-cli.md) covers source and installed operation. Each command below requires its own current human terminal review; do not run them as part of the read-only example:

```sh
backend-kit create --spec reviewed-spec.json
backend-kit install --spec reviewed-spec.json
backend-kit verify --spec reviewed-spec.json --disposable
```

Create never installs or migrates. Install separately reviews local code trust, exact commands and lifecycle execution. Verify additionally needs registry access, the local Docker socket `unix:///var/run/docker.sock`, permission to provision the PostgreSQL 17 image and PostgreSQL **17** `/usr/bin/pg_dump`. It reviews helper creation/initial SQL and actual migration separately. It never substitutes a caller `.env`, `DATABASE_URL`, user DB or production DB. Test fixture consent is not operator approval; no `--yes`, receipt shortcut or automatic prompt answer exists.

[Inspection and repair](docs/repairs.md) are bounded and static (`runtimeVerified:false`). Unknown/custom auth stays uncertain, not replaced. Repairs require exact high-confidence existing TypeScript evidence, full content review, current digests and private verified preimages; no schemas/packages/migrations/config rewrites. Resume rechecks bindings and asks again, never reuses a passing child as fresh acceptance.

## Limits and reference

- REST and PostgreSQL only; fixed JWT profile: non-browser bearer access, rotating auth-body refresh and lowercase roles. Cookies/browser/CSRF, OAuth, GraphQL and WebSockets are not supported.
- No public business CRUD, implicit admin override, arbitrary plugin/command, evolving user migration, deployment or production certification.
- Required missing/blocked/failed/skipped checks or uncertain helper cleanup leave the backend incomplete. Trust is not a sandbox; keep `.backend-kit` evidence and preimages private.
- Generated application's build/start/admin-bootstrap instructions are source-derived, not proof of persistent user-DB deployment.

| Reference | Contents |
| --- | --- |
| [Installation](docs/installation.md) | ownership, updates, uninstall, failure recovery |
| [Manual operator guide](docs/standalone-cli.md), [CLI workflow](docs/cli-workflow.md) | complete spec and distinct human approvals |
| [Notes example](docs/positive-notes.md), [API](docs/api.md), [resources](docs/resources.md) | endpoints, all persisted models, query/permission projections |
| [Authentication](docs/auth-security.md), [operator security](docs/security.md) | local credentials, bootstrap, ownership and runtime limits |
| [Migration boundary](docs/migrations.md), [verification](docs/verification.md) | helper-only execution and immutable evidence |
| [Repair/recovery](docs/repairs.md), [limitations](docs/limitations.md), [compatibility](docs/compatibility.md) | uncertainty, safe continuation and metadata vs acceptance |
| [Optional Hermes guidance](integrations/hermes/SKILL.md) | specification workflow, no automatic profile installation |

## Contribute and report

See [CONTRIBUTING](CONTRIBUTING.md) for source setup and tests, [SECURITY](SECURITY.md) for private vulnerability reporting, and [GitHub Issues bug/feedback forms](https://github.com/thequietenso/backend-automation/issues/new/choose) for nonsensitive reports. Do not post `.env`, tokens, DB URLs, private specifications, snapshots or raw logs. Security disclosures do not belong in public issues.

Created by **Kennedy (@thequietenso)**. Licensed under [MIT](LICENSE).
