# Security reporting

This is an experimental Linux-only public preview, not a production security certification. The current preview line is 0.2.x; older snapshots and arbitrary generated/deployed applications have no promised security-support window. Exact fixes and release availability must be checked against actual releases. The [operator guide](docs/security.md), [auth contract](docs/auth-security.md), [migration policy](docs/migrations.md) and [limitations](docs/limitations.md) explain the supported boundary.

## Report privately

Use this repository's GitHub **Security → Advisories → Report a vulnerability** private-vulnerability reporting entry when available. Availability is a repository setting that must be enabled/verified at publication; this file does not prove it is enabled. If unavailable, open a nonsensitive issue asking the maintainer to provide a private reporting channel. **Do not include vulnerability details, exploitation steps, affected private paths or sensitive data in that public request.** No private email contact or response-time guarantee is offered here.

In the private report, provide the affected release, Linux/Node/npm versions, minimal synthetic reproduction, impact, expected/actual gate behavior and any suggested mitigation. Never send real passwords, signing keys, refresh tokens, DB URLs, `.env`, private specs, user source preimages or raw `.backend-kit` reports—even privately. Redaction is bounded; reconstruct a synthetic example instead.

## Boundaries worth reporting

Spec/approval drift bypass, unauthorized package or script execution, migration against an unowned/user database, path/link escape, provenance/control omissions, uncertain repair accepted as safe, ownership/role bypass, secret logging and incomplete checks reported as complete are security-relevant. Do not test against third-party systems or real user/production databases. An authorization boundary is not an invitation to cross it.

Trust in local code is not a sandbox. Same-release archive checksums are integrity checks, not an independent publisher signature. The installer never grants backend approval. Security audits do not prove runtime correctness; helper-only checks do not authorize deployment or user DB mutation. Preserve affected state and stop on storage I/O/read-only failures rather than clearing controls or forcing a retry.
