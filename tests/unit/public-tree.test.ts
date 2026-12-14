import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { publicGuidance, relativeLinkFailures } from '../helpers/public-tree.js';

const paths = () => execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {encoding:'utf8'}).split('\0').filter(p => p && existsSync(p));
// These are forbidden source artifacts, not retained historical reference documents.
const obsolete = ['docs/superpowers/', 'docs/status-history.md', 'docs/create-scaffold.md', 'docs/notes-vertical-slice.md', 'fixtures/workflow/', 'agent/'];
const legacyNames = ['positive-notes.json', 'conversation.md'];
const narrative = /\bTask\s*\d+[A-Z]?\b|controller context|scripted transcript|no redistribution license has been selected/i;
it('contains user documentation, the canonical complete example and MIT attribution, not internal artifacts', async () => {
  const files = paths();
  expect(files.filter(p => obsolete.some(old => p.startsWith(old)))).toEqual([]);
  for (const p of ['README.md','LICENSE','examples/notes/backend-spec.json',...publicGuidance,'.github/ISSUE_TEMPLATE/bug_report.yml','.github/ISSUE_TEMPLATE/feedback.yml','.github/ISSUE_TEMPLATE/config.yml']) expect(files).toContain(p);
  expect(files.some(p => p.startsWith('.github/workflows/'))).toBe(false);
  expect(await readFile('LICENSE','utf8')).toContain('Copyright (c) 2026 Kennedy (thequietenso)');
});
it('all public documentation links resolve offline and consumers use the canonical example', async () => {
  const files = paths();
  expect(await relativeLinkFailures(resolve('.'), files)).toEqual([]);
  const failures: string[] = [];
  for (const p of files) {
    const text = await readFile(p,'utf8');
    for (const line of text.split('\n')) {
      // Reviewed detector literals and one synthetic artifact bait line, not whole-file exemptions.
      const detector = p === 'tests/unit/public-tree.test.ts' && /^\s*const (?:obsolete|legacyNames|narrative|deny) =/.test(line);
      const bait = p === 'tests/unit/release-artifact.test.ts' && line.includes("for (const path of ['.superpowers/private.md'");
      const deny = ['install.mjs','scripts/build-release.mjs'].includes(p) && line.includes("path !== 'docs/status-history.md'");
      if (!detector && !bait && !deny) for (const old of [...obsolete,...legacyNames]) if (line.includes(old)) failures.push(`${p}: ${old}`);
      if (!detector && narrative.test(line)) failures.push(`${p}: development narrative`);
    }
  }
  expect(failures).toEqual([]);
});
it('scans the complete submission including tests for private machine paths and contact addresses', async () => {
  const failures: string[] = [];
  for (const p of paths()) {
    const text = await readFile(p,'utf8');
    if (/\/(?:home|Users)\/[A-Za-z0-9_-]+\/|\/mnt\/[A-Za-z0-9_-]+\//.test(text)) failures.push(`${p}: private machine path`);
    const emails = text.match(/[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    // Reserved synthetic domains and npm integrity/package tokens are not private contacts.
    for (const email of emails) if (email !== 'git@github.com' && !/@(?:[A-Za-z0-9.-]+\.)?(?:invalid|test|example|localhost)$/.test(email) && !email.endsWith('@users.noreply.github.com')) failures.push(`${p}: contact ${email}`);
  }
  expect(failures).toEqual([]);
});
