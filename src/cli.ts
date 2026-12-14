#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { getVersion } from './version.js';
import { approvalSchema, approvalScopeSchema, type Approval } from './contracts/approval.js';
import { validateSpec } from './spec/validate.js';
import { digestSpec, renderSpec } from './spec/render.js';
import { approveSpec, assertApprovalScope } from './spec/approval.js';

const usage = `backend-kit spec validate <spec.json>
backend-kit spec render <spec.json>
backend-kit spec approve <spec.json> --scope implement|dependency-upgrade [--out receipt.json] [--receipt approved.json]
backend-kit inspect --root <path> [--spec <spec.json>]
backend-kit dependencies check --spec <spec.json> [--offline] [--upgrade-receipt <receipt.json>]
backend-kit create --spec <spec.json> [--plan]
backend-kit install --spec <spec.json> [--resume]
backend-kit repair --spec <spec.json> --patches <patches.json> [--plan] [--resume]
backend-kit verify --spec <spec.json> --disposable [--project-contract] [--resume]
Dependency checks use read-only registry GETs; offline returns unavailable without refresh.
Inspect is read-only inventory or static gap analysis (Linux procfs); approval/write options are not supported.
Approval requires a terminal and the displayed digest, or a separately supplied matching receipt.
Workflow mutation/execution requires current interactive review; saved JSON is never workflow authority.
Verify provisions/migrates only a fresh helper-owned database, then confirms exact owned cleanup.
No user-DB/production/custom migration, arbitrary command, automatic approval or model-selector option.`;

async function readJson(path: string): Promise<unknown> {
  let content: string;
  try { content = await readFile(path, 'utf8'); }
  catch { throw new Error('Cannot read JSON input file'); }
  try { return JSON.parse(content) as unknown; }
  catch { throw new Error('Invalid JSON input (contents withheld)'); }
}
async function confirm(prompt: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise<string>((resolve, reject) => {
      terminal.once('close', () => reject(new Error('Approval cancelled')));
      terminal.once('SIGINT', () => terminal.close());
      terminal.question(prompt, resolve);
    });
  } finally { terminal.close(); }
}
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--version') { console.log(await getVersion()); return; }
  if (argv.length === 1 && argv[0] === '--help') { console.log(usage); return; }
  if (argv[0] === 'create' || argv[0] === 'repair' || argv[0] === 'install' || argv[0] === 'verify') {
    try {
      if (argv[0] === 'create') await (await import('./commands/create.js')).createCommand(argv.slice(1));
      else if (argv[0] === 'repair') await (await import('./commands/repair.js')).repairCommand(argv.slice(1));
      else if (argv[0] === 'install') await (await import('./commands/install.js')).installCommand(argv.slice(1));
      else await (await import('./commands/verify.js')).verifyCommand(argv.slice(1));
    } catch (error) { (await import('./commands/io.js')).safeFailure(error); }
    return;
  }
  if (argv[0] === 'dependencies') {
    if (argv[1] !== 'check') throw new Error(usage);
    let flags;
    try {
      const parsed = parseArgs({args:argv.slice(2), strict:true, allowPositionals:false, tokens:true,
        options:{spec:{type:'string'}, offline:{type:'boolean'}, 'upgrade-receipt':{type:'string'}}});
      const names = parsed.tokens.filter(t => t.kind === 'option').map(t => t.name);
      if (!parsed.values.spec || new Set(names).size !== names.length) throw new Error();
      flags = parsed.values;
    } catch { throw new Error('Invalid dependency check options; see --help'); }
    const spec = validateSpec(await readJson(flags.spec!));
    const { checkDependencies } = await import('./dependencies/check.js');
    const { dependencyReport } = await import('./dependencies/report.js');
    const receipt = flags['upgrade-receipt'] ? approvalSchema.safeParse(await readJson(flags['upgrade-receipt'])) : undefined;
    if (receipt && !receipt.success) throw new Error('Invalid dependency-upgrade receipt');
    const decision = await checkDependencies(spec, flags.offline ?? false, receipt?.success ? receipt.data : undefined);
    process.stdout.write(dependencyReport(decision));
    if (decision.status !== 'supported') process.exitCode = 1;
    return;
  }
  if (argv[0] === 'inspect') {
    let root: string, specFile: string | undefined;
    try {
      const parsed = parseArgs({args:argv.slice(1), strict:true, allowPositionals:false, tokens:true,
        options:{root:{type:'string'},spec:{type:'string'}}});
      const names = parsed.tokens.filter(t=>t.kind === 'option').map(t=>t.name);
      if (!parsed.values.root || new Set(names).size !== names.length || parsed.values.spec === '') throw new Error();
      root = parsed.values.root;
      specFile = parsed.values.spec;
    } catch { throw new Error('Inspect requires --root <path> and optional --spec <file>; no approval or write options'); }
    const { openWorkspace } = await import('./discovery/workspace.js');
    const { inventoryProject } = await import('./discovery/inventory.js');
    const { analyzeGaps } = await import('./inspection/analyze.js');
    const spec = specFile ? validateSpec(await readJson(specFile)) : undefined;
    const context = await openWorkspace(root);
    if (spec && spec.targetRoot !== context.canonicalApprovedRoot) throw new Error('Specification target root does not match inspection root');
    const inventory = await inventoryProject(context);
    console.log(JSON.stringify(spec ? analyzeGaps(inventory,spec) : inventory, null, 2));
    return;
  }
  const [group, action, file, ...options] = argv;
  if (group !== 'spec' || !['validate', 'render', 'approve'].includes(action ?? '') || !file || file.startsWith('--')) {
    throw new Error(usage);
  }
  let flags: { scope?: string; out?: string; receipt?: string } = {};
  if (action === 'approve') {
    try {
      // Duplicate options are rejected rather than silently choosing an approval scope.
      const parsed = parseArgs({ args: options, strict: true, allowPositionals: false, tokens: true,
        options: { scope: {type:'string'}, out: {type:'string'}, receipt: {type:'string'} } });
      const names = parsed.tokens.filter(t => t.kind === 'option').map(t => t.name);
      if (new Set(names).size !== names.length) throw new Error();
      flags = parsed.values;
    } catch { throw new Error('Invalid approval options; see --help'); }
  } else if (options.length) { throw new Error('Unexpected options; see --help'); }
  const spec = validateSpec(await readJson(file));
  if (action === 'validate') {
    console.log(JSON.stringify({ valid: true, revision: spec.revision, specDigest: digestSpec(spec) })); return;
  }
  if (action === 'render') { process.stdout.write(renderSpec(spec)); return; }
  const scopeResult = approvalScopeSchema.safeParse(flags.scope);
  if (!scopeResult.success) throw new Error('Approval requires an explicit valid --scope');
  const scope = scopeResult.data;
  let receipt: Approval;
  if (flags.receipt) {
    const parsed = approvalSchema.safeParse(await readJson(flags.receipt));
    if (!parsed.success) throw new Error('Invalid approval receipt');
    receipt = parsed.data;
    assertApprovalScope(spec, receipt, scope);
  } else {
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      throw new Error('Noninteractive approval requires a separately supplied --receipt; no auto-approval');
    }
    process.stderr.write(`${renderSpec(spec)}\nApproval scope: ${scope}\n`);
    const digest = digestSpec(spec);
    if (await confirm(`Type approve ${digest}: `) !== `approve ${digest}`) {
      throw new Error('Approval declined; no receipt created');
    }
    receipt = approveSpec(spec, scope);
  }
  const serialized = `${JSON.stringify(receipt, null, 2)}\n`;
  if (flags.out) {
    try { await writeFile(flags.out, serialized, { flag: 'wx', mode: 0o600 }); }
    catch { throw new Error('Cannot create approval output (existing files are never overwritten)'); }
  } else { process.stdout.write(serialized); }
}

try { await main(); }
catch (error) {
  console.error(error instanceof Error ? error.message : 'Command failed');
  process.exitCode = 1;
}
