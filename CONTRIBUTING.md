# Contributing

Start with the [README](README.md), [manual guide](docs/standalone-cli.md), [security boundary](docs/security.md) and [limitations](docs/limitations.md). Contributions are under [MIT](LICENSE). Keep this preview focused on the explicit supported contract, not unreviewed dependency modernization or production deployment.

## Source setup and checks

Linux/procfs and Node `^22.12.0 || ^24.0.0 || >=26.0.0` are required; the exercised host uses Node 26.7.0/npm 12.2.2. Use the committed lockfile:

```sh
npm ci
npm run build
node dist/cli.js --version
npm exec -- vitest run tests/acceptance/workflow.test.ts tests/unit/public-tree.test.ts tests/unit/version.test.ts
npm exec -- vitest run tests/unit/release-artifact.test.ts tests/unit/installer.test.ts
```

Run broader checks sequentially when their prerequisites are available:

```sh
npm test
npm run test:integration
npm run test:acceptance
npm audit --omit=dev
npm audit
```

`npm test` builds first and includes overlapping integration/acceptance suites. Full runtime checks need registry access, local Docker provisioning, PostgreSQL 17 `/usr/bin/pg_dump`, and Python 3 for fixture-only PTY tests. A missing dependency or failed infrastructure check is a blocker, not permission to silently skip or replace actual runtime evidence. No global installation or Hermes/model configuration is needed.

Use owned temporary roots **outside Git and ancestor Git membership**. Set `TMPDIR` and `npm_config_cache` to canonical owned storage when required. Never point tests at an existing application, user DB or shared container. Tests' synthetic PTY consent is not human backend approval. Preserve exact helper identities and verify cleanup. Stop on EIO/EROFS or emergency read-only/shutdown; do not repair/remount/fallback as part of a test.

## Change discipline

- Add a focused regression, observe its failure, implement the smallest change, and rerun covering checks/build. Describe actual commands/exits and prerequisites not exercised.
- Preserve strict spec validation, permission/ownership rules, independent code/execution/lifecycle/database approvals, provenance inputs, package pins and fail-closed uncertainty/recovery behavior.
- Use [the canonical complete example](examples/notes/backend-spec.json); never add a duplicate positive fixture or silently infer missing user intent from it.
- User documentation must have working relative links both in source and the installed archive. Archive and installer have strict matching payload categories. Keep tests, issue metadata, private specs, logs, reports, plans and development dialogues out of runtime artifacts.
- Release builds require a clean tracked commit: `npm run release:build -- --output-dir /path/to/new/empty/canonical/output` writes only outside source. Do not bypass the cleanliness guard. Actual installed smoke is `npm exec -- vitest run tests/integration/installed-cli.test.ts`; without an artifact override it builds the current clean source and installs real production dependencies into an owned temporary root.
- Do not add CI/workflows, deployments, global/profile changes or automated publication as part of ordinary source changes. Do not claim all allowed platforms or generated deployments were certified by one host.

## Feedback and pull requests

Use GitHub Issues bug/feedback forms for nonsensitive reports. Include CLI version, OS, Node/npm versions, sanitized command shape, expected/actual behavior and a minimal **synthetic** example. For pull requests, explain scope, gate preservation, tests, cleanup and remaining limits. Never attach `.env`, DB URLs, tokens, credentials, private specifications, preimages or raw `.backend-kit` evidence. Read [SECURITY](SECURITY.md) before disclosing a vulnerability; public issues are not a security reporting channel.
