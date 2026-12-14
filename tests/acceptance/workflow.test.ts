import { readFile, mkdtemp, readdir, rm, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { canonicalJson, digestSpec, renderSpec } from '../../src/spec/render.js';
import { approveSpec, assertApproved } from '../../src/spec/approval.js';
import { resolveDependencies } from '../../src/dependencies/resolve.js';
import { openWorkspace } from '../../src/discovery/workspace.js';
import { inventoryProject } from '../../src/discovery/inventory.js';
import { analyzeGaps } from '../../src/inspection/analyze.js';
import { planRepair } from '../../src/inspection/changes.js';
import { invoke } from '../helpers/workflow.js';

// Scripted reference fixtures, NOT a live model evaluation, human identity proof,
// or runtime backend acceptance. Existing gates are exercised, not prose searched.
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() { const r = await mkdtemp(join(tmpdir(), 'workflow-reference-')); roots.push(r); return r; }
async function positive() {
  const text = await readFile('examples/notes/backend-spec.json', 'utf8').catch(() => undefined);
  expect(text, 'canonical complete supported Notes example exists').toBeDefined();
  return validateSpec(JSON.parse(text!));
}

it('scripted missing permissions cannot validate or mint a CLI approval', async () => {
  const spec = await positive(); spec.targetRoot = await root();
  spec.resources.find(r => r.name === 'Note')!.permissions = [];
  expect(() => validateSpec(spec)).toThrow();
  const file = join(spec.targetRoot, 'incomplete.json'); await writeFile(file, JSON.stringify(spec));
  const result = await invoke(['spec', 'approve', file, '--scope', 'implement', '--out', join(spec.targetRoot, 'receipt.json')]);
  expect(result.code).not.toBe(0);
  expect(await readdir(spec.targetRoot)).toEqual(['incomplete.json']);
});

it('scripted changed title bound invalidates approval even without a revision bump', async () => {
  const spec = await positive();
  const receipt = approveSpec(spec, 'implement'); // trusted test constructor, not human consent
  const changed = structuredClone(spec);
  changed.resources.find(r => r.name === 'Note')!.fields.find(f => f.name === 'title')!.validation!.maxLength = 99;
  const revised = validateSpec(changed);
  expect(revised.revision).toBe(spec.revision);
  expect(digestSpec(revised)).not.toBe(receipt.specDigest);
  expect(() => assertApproved(revised, receipt)).toThrow();
});

it('ambiguous inspection retains clarifications/uncertainty and cannot authorize a policy repair', async () => {
  const spec = await positive(); const target = await root();
  await cp('fixtures/projects/partial-notes', target, { recursive: true });
  spec.targetRoot = target; spec.mode = 'inspect-and-complete';
  const inventory = await inventoryProject(await openWorkspace(target));
  const unknownIntent = analyzeGaps(inventory);
  expect(unknownIntent.findings).toEqual([]); expect(unknownIntent.clarifications.length).toBeGreaterThan(0);
  const report = analyzeGaps(inventory, spec);
  expect(report.runtimeVerified).toBe(false);
  const policy = report.findings.find(f => f.requirementId === 'resource.Note.list.authorization')!;
  expect(policy.category).toBe('uncertain');
  const evidence = inventory.files.find(f => f.path.endsWith('.ts'))!;
  expect(() => planRepair(report, spec, [{path:evidence.path,expectedDigest:evidence.digest,replacement:'export class Example {}',requirementIds:[policy.requirementId]}])).toThrow();
});

it('scripted incompatible Prisma major is reported, never selected or installed', async () => {
  const spec = await positive();
  for (const pkg of spec.dependencySelection.packages) if (['prisma', '@prisma/client', '@prisma/adapter-pg'].includes(pkg.name)) pkg.version = '8.0.0';
  // No registry data is fabricated as live; recipe mismatch alone must block.
  const decision = resolveDependencies({ spec }, []);
  expect(decision.metadataCompatible).toBe(false);
  expect(decision.status).not.toBe('supported');
  expect(decision.reasons.length).toBeGreaterThan(0);
  const dir = await root(); spec.targetRoot = dir;
  const file = join(dir, 'unsupported.json'); await writeFile(file, JSON.stringify(spec));
  expect((await invoke(['create', '--spec', file, '--plan'])).code).not.toBe(0);
  expect(await readdir(dir)).toEqual(['unsupported.json']);
});

it('original cookies/USER scenario stays invalid; explicit positive full spec canonicalizes and CLI validates', async () => {
  const spec = await positive();
  const incompatible = structuredClone(spec) as unknown as { auth: { registrationRole: string; refreshToken: { transport: string } } };
  incompatible.auth.registrationRole = 'USER'; incompatible.auth.refreshToken.transport = 'secure-cookie';
  expect(() => validateSpec(incompatible)).toThrow();
  expect(validateSpec(JSON.parse(canonicalJson(spec)))).toEqual(spec);
  expect(renderSpec(spec)).toContain(digestSpec(spec));
  const note = spec.resources.find(r => r.name === 'Note')!;
  expect(note.fields.find(f => f.name === 'content')).toMatchObject({required:false,validation:{minLength:0,maxLength:1000}});
  expect(note.permissions.every(p => p.ownerOnly && p.roles.join() === 'user' && p.adminOverride.length === 0)).toBe(true);
  const dir = await root(); const file = join(dir, 'positive.json'); await writeFile(file, canonicalJson(spec));
  const result = await invoke(['spec', 'validate', file]);
  expect(result.code, result.output).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({valid:true,specDigest:digestSpec(spec)});
});

it('canonical example remains complete explicit intent, not approval or runtime evidence', async () => {
  const spec = await positive();
  expect(spec.schemaVersion).toBe(1);
  expect(spec.dependencySelection.packages.length).toBeGreaterThan(10);
  expect(spec.resources.map(resource => resource.name)).toContain('Note');
  expect(spec.acceptanceChecks.length).toBeGreaterThan(0);
  expect(renderSpec(spec)).toContain(digestSpec(spec));
});
