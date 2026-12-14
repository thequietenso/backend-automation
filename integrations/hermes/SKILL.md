---
name: backend-automation
description: Use when preparing a reviewed local Nest REST backend specification.
version: 0.2.0
author: Kennedy (thequietenso)
platforms: [linux]
metadata:
  hermes:
    tags: [backend, nestjs, prisma, approvals]
---

# Optional Hermes integration

Guidance for using the deterministic `backend-kit` CLI with Hermes file/terminal tools. It is not a runtime dependency, model selector, hosted service or authorization authority. No model or API key is required by the CLI itself. Installing the CLI does not copy this guidance into a Hermes profile; profile installation/loadability is a separate explicit operator action, not claimed here. Licensed with the project under [MIT](../../LICENSE).

## Locate the actual CLI

Read [the specification workflow](references/specification-workflow.md), [manual operator guide](../../docs/standalone-cli.md), [security](../../docs/security.md) and [limitations](../../docs/limitations.md). This file lives under a source checkout or installed versioned payload; do not assume a copied skill's directory is the CLI root. Use the executable printed by installation (or `backend-kit` only if the operator configured PATH). For manual source operation, use `node /actual/tool/root/dist/cli.js` with adjacent controls/templates intact. Do not install globally, modify profiles or choose a backend target automatically.

## Procedure

1. Gather explicit intent using the workflow's technical checklist. Unknown operation permissions, transport, roles or static findings remain questions/blockers; an example is not defaults.
2. Write a complete private JSON specification with environment names only and an exact canonical target. Invoke actual `spec validate` and `spec render`; retain the real returned digest and show the complete intent.
3. Invoke `dependencies check --spec` and read JSON, not exit alone. Compatible metadata with pending integration may exit 1; unavailable/incompatible evidence blocks. Render exact create/repair `--plan`, including root, full source, SQL, package selection and scope.
4. Stop for the real operator's current terminal review on each mutation/execution/lifecycle/database transition. Never auto-answer prompts or manufacture receipts. Create never installs; patch approval never approves execution; execution never approves a user DB. Fixture-only test consent is not human approval.
5. Read current private completion/check/workflow evidence. Missing/blocked/failed/skipped required checks or uncertain helper cleanup mean incomplete. Do not promote generated source, metadata or old passing results into actual runtime acceptance.

## Guardrails

- Only the supported non-browser bearer/access and rotating auth-body refresh profile with lowercase roles is accepted. Cookies or literal `USER` remain incompatible, never normalized to the example.
- Inventory is static, not runtime proof. Preserve unfamiliar auth. Only high-confidence existing TypeScript behavior/local-guard replacements are supported; no package/schema/migration/config repair.
- `--resume` rechecks current bindings and requests fresh consent. No `--yes`, model-selector, workflow receipt input, user-DB fallback or deployment route exists.
- Secrets stay in local operator entry/runtime environment, never chat/spec/argv/reports. Keep `.backend-kit` evidence and preimages private. Trust is not a sandbox. Stop on storage I/O/read-only failures.

Report actual commands/exits, digest/root bindings, source and tool identities, current metadata/installed versions, required checks and migration/cleanup status. Keep private paths/values out of public summaries. A bounded helper test is not production certification or broader platform support.
