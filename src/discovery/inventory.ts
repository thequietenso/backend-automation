import type { WorkspaceContext } from '../contracts/recipe.js';
import type { FileEvidence, ProjectInventory } from '../contracts/inventory.js';
import { assertWorkspaceReadable } from './workspace.js';
import { discoverFiles } from './traversal.js';
import { analyzePrisma, analyzeTypeScript } from './analyze.js';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const versionToken = /^(?:[~^]|[<>]=?|=)?v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
function safeVersion(value: unknown): value is string {
  if (typeof value !== 'string' || !value.length || value.length > 100) return false;
  return value.split('||').every(range => {
    const tokens = range.trim().split(/\s+/);
    if (tokens.length === 3 && tokens[1] === '-') return versionToken.test(tokens[0]!) && versionToken.test(tokens[2]!);
    return tokens.every(token => versionToken.test(token));
  });
}
function metadata(content: string, evidence: FileEvidence, inventory: ProjectInventory, uncertainties: Set<string>): void {
  let data: unknown;
  try { data = JSON.parse(content) as unknown; } catch { uncertainties.add('metadata-unreadable-or-invalid'); return; }
  if (!object(data)) { uncertainties.add('metadata-unreadable-or-invalid'); return; }
  function record(name: string, version: unknown, source: 'manifest' | 'lock'): void {
    if (name.length > 214 || !packageName.test(name) || !safeVersion(version)) {
      uncertainties.add('package-version-unresolved'); return;
    }
    inventory.packages.push({name, version, source, evidence});
  }
  if (evidence.path.endsWith('package.json')) {
    for (const section of ['dependencies','devDependencies','peerDependencies','optionalDependencies']) {
      const dependencies = data[section];
      if (dependencies === undefined) continue;
      if (!object(dependencies)) { uncertainties.add('metadata-unreadable-or-invalid'); continue; }
      for (const [name, version] of Object.entries(dependencies)) record(name, version, 'manifest');
    }
  } else {
    if (typeof data.lockfileVersion === 'number' && [1,2,3].includes(data.lockfileVersion)) {
      if (!evidence.path.includes('/')) inventory.lockfileVersion = data.lockfileVersion;
    } else { uncertainties.add('lockfile-version-unsupported'); }
    if (object(data.packages)) {
      for (const [path, entry] of Object.entries(data.packages)) {
        if (!path || !object(entry)) continue;
        const name = path.split('node_modules/').at(-1);
        if (name) record(name, entry.version, 'lock');
      }
    } else if (object(data.dependencies)) {
      // npm lockfile v1 nested dependency trees are data, not filesystem traversal.
      const queue: Array<[string, unknown]> = Object.entries(data.dependencies);
      for (let index = 0; index < queue.length && index < 10_000; index++) {
        const [name, entry] = queue[index]!;
        if (!object(entry)) continue;
        record(name, entry.version, 'lock');
        if (object(entry.dependencies)) queue.push(...Object.entries(entry.dependencies));
      }
      if (queue.length > 10_000) uncertainties.add('package-entry-limit');
    } else { uncertainties.add('metadata-unreadable-or-invalid'); }
  }
}

export async function inventoryProject(context: WorkspaceContext): Promise<ProjectInventory> {
  await assertWorkspaceReadable(context);
  const {files, uncertainties} = await discoverFiles(context.canonicalApprovedRoot);
  uncertainties.add('static-signals-do-not-prove-feature-absence-or-permissions');
  uncertainties.add('runtime-route-prefixes-and-registration-unverified');
  uncertainties.add('excluded-and-unsupported-files-not-analyzed');
  const inventory: ProjectInventory = {root:context.canonicalApprovedRoot, architecture:'unknown',
    files:files.map(file => file.evidence), packages:[], signals:[], uncertainties:[]};
  for (const {content, evidence} of files) {
    try {
      if (evidence.path.endsWith('.json')) metadata(content, evidence, inventory, uncertainties);
      else if (evidence.path.endsWith('.prisma')) inventory.signals.push(...analyzePrisma(content, evidence));
      else {
        const analysis = analyzeTypeScript(content, evidence, uncertainties);
        inventory.signals.push(...analysis.signals);
        if (analysis.nest) inventory.architecture = 'nestjs';
      }
    } catch { uncertainties.add('source-analysis-incomplete'); }
  }
  if (inventory.architecture === 'unknown') uncertainties.add('architecture-unknown');
  inventory.uncertainties = [...uncertainties].sort();
  // Context-local observations only, never a target filesystem write or grant of authority.
  context.baselineInputDigests = Object.fromEntries(inventory.files.map(file => [file.path, file.digest]));
  return inventory;
}
