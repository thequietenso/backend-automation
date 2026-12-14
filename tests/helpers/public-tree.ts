import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const publicGuidance = ['CONTRIBUTING.md', 'SECURITY.md', 'integrations/hermes/SKILL.md', 'integrations/hermes/references/specification-workflow.md'];

/** Check ordinary relative Markdown links offline, in source or an installed payload. */
export async function relativeLinkFailures(root: string, paths: string[]) {
  const failures: string[] = [];
  for (const path of paths.filter(p => p.endsWith('.md'))) {
    const text = await readFile(resolve(root, path), 'utf8');
    for (const match of text.matchAll(/\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      const href = match[1]!;
      if (/^(?:[a-z]+:|#)/i.test(href)) continue;
      // Generated next to this template by resource-docs.ts, not a missing shipped reference.
      if (path === 'templates/nest-rest/README.md' && href === 'RESOURCE_API.md') continue;
      const target = resolve(root, dirname(path), decodeURIComponent(href.split('#')[0]!));
      if (!target.startsWith(resolve(root) + '/') || !await stat(target).then(s => s.isFile(), () => false)) failures.push(`${path}: ${href}`);
    }
  }
  return failures;
}
