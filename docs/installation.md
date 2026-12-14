# Installation, updates and removal

The [README](../README.md) contains the pinned installer, inspect-before-run alternative, actual defaults and full example. CLI installation is distinct from `backend-kit install --spec`, which installs a reviewed generated backend. Neither approves code execution against your database.

## Ownership and integrity

The installer only uses canonical absolute owner-controlled paths, rejecting symlink/alias ancestors, overlapping home/bin destinations, unrelated launchers and nonempty unowned homes. Keep permissions owner-controlled; do not work around a refusal with sudo or relaxed permissions.

Inside the printed installation home:

- `.backend-kit-owner.json` binds UID, actual home and bin paths.
- `versions/<version>/` contains the immutable release inputs/compiled CLI plus locked production `node_modules`.
- `receipts/<version>.json` binds the release inventory, exact launcher bytes and installed runtime digest.
- `.install-lock/`, `.stage-*` and temporary `.backend-kit-launcher-*` in the bin directory belong to an in-progress or interrupted installer, not backend workflow authority.

The regular launcher invokes the exact Node executable used during installation and the versioned CLI. Moving/removing that Node executable can break it. Do not edit installed payloads, dependencies, receipts, marker or launcher; preserve specs and generated projects separately, outside the installation home. Installation never edits a shell/Hermes profile, PATH, global npm configuration or another launcher. The bin directory can contain unrelated commands.

A same-version repeat downloads/verifies the release again, checks payload/runtime/launcher integrity and reports already installed only if the requested version is active and intact. It does not repair changed bytes. A changed release manifest under the same version is refused.

## Deliberate updates

Review the new version's release notes and its **version-pinned installer** first. Select the same actual home/bin settings and explicitly set `BACKEND_KIT_VERSION` to that release's exact numeric version before running its installer. The current default is 0.2.0; this is not an automatic updater and no future release is promised. Do not combine an unreviewed latest installer with an assumed archive identity.

An update verifies the currently owned launcher, receipt, payload and runtime before publishing a new version. After installing new production dependencies in private staging, the installer runs that staged CLI's read-only `--version` with the exact installing Node, a sanitized environment, a 30-second timeout and a 64-KiB output bound. Startup failure, unexpected diagnostics or a different version refuses publication without exposing the new version, receipt or launcher; raw child diagnostics are withheld. Previous version directories/receipts are retained. A requested version already present but inactive is refused: there is no implicit rollback switch. An ordinary pre-publication failure leaves the old launcher active; an error during cleanup after launcher publication can leave the new version active. Inspect the exact paths and run `--version` before deciding what to recover. Filesystem transactions are not universally atomic.

## Uninstall without deleting unrelated state

There is **no uninstall subcommand** and no arbitrary-prefix recursive cleanup command. In a stable workspace, with no installer running:

1. Locate the exact home and executable printed by installation. Inspect the owner marker and active receipt locally; confirm your UID, canonical paths, launcher bytes and version match. If anything differs, stop and investigate instead of assuming ownership.
2. Remove only that verified regular `backend-kit` launcher. Do not remove the bin directory, Node, npm, caches or unrelated programs.
3. Remove each specifically identified owned `versions/<version>` directory and matching `receipts/<version>.json` after confirming you have not stored private work there. Preserve unknown files and changed payloads for investigation rather than silently deleting them.
4. Remove the owner marker only after all intended owned versions/receipts are removed; remove the now-empty `versions`, `receipts` and home directories with nonrecursive `rmdir`. If not empty, inspect what remains. Do not use `rm -rf` on an unchecked prefix.
5. Any PATH entry you added is yours to remove manually. Generated applications, private specs, `.backend-kit` backend evidence and DBs are not CLI installation files and must not be removed by this procedure.

Removing just the verified launcher disables the CLI without discarding the payload. Old inactive versions may be retired individually after confirming the active launcher points elsewhere; retain the active receipt/payload pair.

## Interrupted installation and storage failures

Do not delete a lock merely because an earlier command ended. Check that no installer is active, inspect only the exact owned paths and preserve receipts/changed files. A non-I/O failure normally cleans its own temporary stage/lock; permission errors may need deliberate operator recovery. A stale stage/temporary launcher may be removed only after matching it to this installation and proving no active writer. Never remove another process's lock or replace an unrelated executable to force progress.

On **EIO, EROFS, emergency read-only or shutdown conditions**, stop writes and cleanup. No repair, remount, fallback disk or automatic reinstall is authorized. Preserve evidence and resolve storage health separately. Do not delete marker/receipt controls to make a refusal disappear. If integrity cannot be established, preserve the affected installation and select a new empty canonical owned home and bin directory after investigation.

## Source development alternative

From an obtained source checkout, `npm ci`, `npm run build`, then `node dist/cli.js --version` / `--help` use the same CLI. Development includes the pinned compiler and test tools; the installed archive does not. See [CONTRIBUTING](../CONTRIBUTING.md). Installing the CLI never automatically installs the [optional Hermes guidance](../integrations/hermes/SKILL.md).
