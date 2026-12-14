# Approved existing-project repairs

This guide covers the **current public exact-patch CLI** and the underlying
trusted-caller library API. For normal operator use, first read
[the CLI workflow](cli-workflow.md):

```sh
node dist/cli.js inspect --root /path/to/canonical/project --spec repair-spec.json
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json --plan
node dist/cli.js repair --spec repair-spec.json --patches proposed-patches.json
```

`inspect` remains read-only. The agent supplies replacement source; neither CLI nor
library invents a patch or proves its correctness. Static reports always
retain `runtimeVerified: false`, even after a separately run regression check.
CLI application requests its own current exact content/spec/root/baseline/scope
review and creates verified private preimages; serialized spec receipts/backups
are not workflow authority. Patch approval never approves script execution or a DB.

## Supported boundary

- `planRepair(report, spec, patches)` accepts an exact root/spec-bound static gap report
  and explicit `ProposedPatch[]` from `src/contracts/repair.ts`: `path` (relative),
  `expectedDigest` (SHA-256), `replacement` (complete UTF-8 file), and
  `requirementIds` (explicit requirements, not free-text execution instructions).
- Version 1 supports **existing inventoried TypeScript files only**, with
  high-confidence `partial`/`missing` behavior/local-guard findings whose evidence
  includes that exact file/digest. Unknown, implemented, uncertain and outside-scope
  requirements are refused. No inferred automatic fixes, file creation/deletion,
  renames, new directory layouts or arbitrary commands are accepted. A repair is
  limited to 100 patches, 1 MiB UTF-8 per replacement, 10,000 baseline paths and
  512 KiB of canonical baseline metadata (leaving room in the 1 MiB checkpoint).
- Replacement syntax must parse without new static uncertainties. Known route
  method/path sets, exported class methods, existing guard presence and auth
  annotations must be retained. These conservative structural checks are **not a
  semantic proof** that custom authentication or business behavior still works.
  Review the complete replacement and run approved regression checks. Unrelated
  working modules are not rewritten or regenerated.
- Manifests, lockfiles, Prisma schema/migrations, configs, hidden state, generated
  paths and secret-like names cannot be patched. This API does **not** modernize
  dependencies, even if implementation is approved. Dependency changes require a
  separately supported proposal, explicit upgrade scope/evidence and the separate
  dependency-upgrade approval; this repair API cannot apply them.

## Isolation before root binding

For a Git project, the operator must provision/select a **linked Git worktree
before inspection, specification and review**. Application verifies a regular,
non-hardlinked `.git` file and fixed read-only `/bin/git rev-parse` output showing
separate worktree/common Git directories, a matching registered-worktree backlink,
and the exact selected canonical top-level root. Missing root-local `.git` is not
proof of a non-Git copy: read-only filesystem marker discovery checks every ancestor.
Nested selections are refused in **both primary checkouts and linked worktrees**;
select the actual verified linked-worktree root and repeat specification, inventory,
review and approval there. Bare-like layouts, malformed Git indirection, ordinary
primary checkouts, symlinked Git entries and unverifiable isolation are refused.
Git proof uses a fixed environment rather than inheriting Git directory/worktree,
configuration-injection or ceiling variables. Ancestor discovery executes no Git
commands/configuration; the root-only proof disables filesystem-monitor execution.
The gate runs no hooks or project scripts and does not create commits,
checkout, stash, reset or copy dirty files. It does not modify the source checkout.

A new worktree starts at its selected commit, **not** the source's uncommitted
work. If those edits are intended inputs, deliberately preserve/copy and review
them in the selected root before inventory. Never silently discard or transplant
user work. For non-Git projects, select a disposable copy where practical. The
verified preimage snapshot below is mandatory for **both** Git and non-Git targets.
There is no automatic relocation after approval: changing root needs a new spec,
report, review, approval and snapshot.

## Exact review and application

After building, a trusted orchestrator can use the following sequence (the caller
provides `spec`, `patches`, the canonical selected root and actual human review):

```ts
import { openWorkspace } from './dist/discovery/workspace.js';
import { inventoryProject } from './dist/discovery/inventory.js';
import { analyzeGaps } from './dist/inspection/analyze.js';
import {
  planRepair, reviewRepair, renderRepairReview, approveRepair, snapshotRepair,
} from './dist/inspection/changes.js';
import { applyChangeSet } from './dist/generation/apply.js';

const context = await openWorkspace(spec.targetRoot);
const report = analyzeGaps(await inventoryProject(context), spec);
const plan = planRepair(report, spec, patches);
const scope = ['resource.Note.list.behavior']; // explicit human-selected gap(s)
const review = reviewRepair(plan, scope);
console.log(renderRepairReview(review)); // includes exact replacements and spec
// STOP for actual confirmation of this exact review, not merely its description.
const receipt = approveRepair(review); // trusted constructor; no identity proof
Object.assign(context, {
  trustApproval: true, // only after trust is established; NOT a sandbox assertion
  isolationApproval: false,
  environmentClassification: 'development',
  allowedOperations: ['read', 'create', 'patch'],
});
const backup = await snapshotRepair(plan, context);
const result = await applyChangeSet(plan, receipt, { ...context, repairBackup: backup });
```

`reviewRepair` requires the exact requirement-ID set. `renderRepairReview` shows the
entire canonical plan, full validated specification, baseline and replacement
content. `approveRepair` is a local human-intent receipt constructor: a trusted
caller must obtain confirmation **before** calling it. It is not an interactive
prompt, cryptographic signature, sandbox or proof of human identity. The receipt
binds `changeSetDigest`, `specDigest`, canonical `targetRoot`, `baselineDigest` and
requirement scopes. A spec-only implement receipt cannot authorize repairs.
Changing patches (including their bodies), spec, root, baseline or scopes invalidates
old approval. The shared dispatcher independently reconstructs repair intent;
create mode still requires its unchanged byte-for-byte registered recipe plan.

Snapshots are descriptor-read preimages of **every mutation target**, including
its original mode. They are bounded private `.backend-kit/repair-backup-*.json`
files, read back after writing and digest/content-verified again before applying.
They can contain source code; do not publish them. They are not full-project,
Git-history, environment-file or database backups, and no automatic restore API
exists. Keep separate project backups according to your own recovery policy.

Before a fresh mutation, snapshot/application also reconstruct the static report
from actual current inventory; fabricated structural signals cannot substitute
for file evidence. Application rehashes the complete bounded supported-file inventory, detects
supported input additions/removals as well as changed bytes, and refuses conflicts.
It preserves the reviewed current state (which may include dirty work), not an
assumed clean Git HEAD. Excluded files are not inventoried, read or rewritten;
this is not a whole-project snapshot or completeness claim. Traversal/absolute
paths, descendant/root symlinks, hardlinks, special files and unsafe private state
fail closed. Linux/procfs descriptors pin each directory; per-file replacement
uses an exclusive same-parent temporary, fsync, identity/digest recheck, atomic
rename, directory fsync and original permissions. Keep the tree stable against
concurrent untrusted mutation; these primitives are not an OS sandbox.

## Reruns and failure recovery

`.backend-kit/repair-checkpoint.json` binds root, spec, exact plan digest and the
complete supported-file output baseline. An exact successfully applied rerun with
unchanged outputs and its verified backup is a **no-op**, not a second patch.
Changed inputs or patch bodies cannot reuse approval. A separately reviewed new
plan can follow a verified previous output baseline; drift from that baseline or
an `applying` checkpoint blocks for deliberate recovery. Interrupted multi-file
repairs are not transactional: earlier files may have changed. Preimages remain
available; there is **no automatic destructive rollback**, stale-lock clearing,
checkpoint adoption or forced reconciliation. Inspect actual files and preserve
new user edits before deliberately archiving/recovering interrupted state and
obtaining fresh review.

## Execution and database authority stay separate

Repair planning, snapshotting and applying never install packages, run project
scripts/tests, evaluate target config or mutate a database. Inventory provides no
execution approval. Use `runCheck` with trusted `CheckDefinition`s,
`checkDigest`, exact baseline inputs, explicit execute authority and separate
lifecycle-script approval for any script-capable command. Approving a patch does
not approve tests, and approving tests does not approve changed patch content.

Database changes still go through migration preparation/review/approval and policy;
repair/implement/execution receipts cannot authorize a user migration. Arbitrary
existing-schema or destructive migrations remain unsupported. The repair tests
use only the helper-owned disposable PostgreSQL capability and its scoped fixture
migration path, never a user URL or user migration receipt.

## Verification

`tests/integration/repair.test.ts` contains exact-patch and recovery tests. Its
persistence case assembles a disposable existing project using registered
schema/dependencies plus `fixtures/projects/repair-notes`'s nonstandard layout and
custom header guard, inspects it, reviews/approves one agent-supplied replacement,
snapshots, applies and builds. The execution boundary separately approves installation/build and
regression execution. The real Nest regression reads through Prisma from
helper-owned PostgreSQL, verifies owner separation, closes/reopens the app and
checks the retained custom guard (missing/bad credentials denied) and unrelated
route. It independently checks SQL row count. Source fixture and unrelated
non-generated project files are hash-checked unchanged; helper DB cleanup is
confirmed. The custom auth fixture is deliberately not promoted to conformance
with all JWT/session intent: those unrelated findings remain uncertain.

Run from the repository root:

```sh
npm run build
npx vitest run tests/integration/repair.test.ts
npm test
# If the known short CLI timeouts occur under parallel integration load:
npm test -- --no-file-parallelism
```

These are real, network/container-dependent suites, not offline substitutes.
Keep runtime/cleanup evidence private. An incomplete check or uncertain cleanup is not completion.
