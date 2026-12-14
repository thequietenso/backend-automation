import { z } from 'zod';
import type { GapReport } from '../contracts/gaps.js';
import type { BackendSpec } from '../contracts/spec.js';
import type { ChangeSet } from '../contracts/recipe.js';
import type { ProposedPatch, RepairApproval, RepairReview } from '../contracts/repair.js';
import { analyzeGaps } from './analyze.js';
import { analyzeTypeScript } from '../discovery/analyze.js';
import { canonicalJson, digestSpec } from '../spec/render.js';
import { validateSpec } from '../spec/validate.js';
import { safeRelative } from '../execution/storage.js';
import { planDigest, sha256 } from '../generation/target.js';
export { snapshotRepair } from './snapshot.js';
export type { ProposedPatch, RepairApproval, RepairReview } from '../contracts/repair.js';

const patchSchema = z.strictObject({path:z.string(),expectedDigest:z.string().regex(/^[a-f0-9]{64}$/),
  replacement:z.string().max(1024*1024),requirementIds:z.array(z.string()).min(1).max(100)});
export const repairRecipeId = 'existing-project-explicit-patches-v1';
const sortedUnique = (values: string[]) => [...new Set(values)].sort();

/** No inference of correct custom code. Only explicit, reviewable patches for evidenced gaps. */
export function planRepair(input: GapReport, value: BackendSpec, proposals: ProposedPatch[]): ChangeSet {
  const spec=validateSpec(value), report=structuredClone(input);
  if(spec.mode!=='inspect-and-complete' || report.specDigest!==digestSpec(spec)
    || report.inventory.root!==spec.targetRoot || report.runtimeVerified!==false) throw new Error('Repair requires exact scoped spec and report');
  if(canonicalJson(report)!==canonicalJson(analyzeGaps(report.inventory,spec))) throw new Error('Repair report differs from static evidence');
  if(!Array.isArray(proposals)||proposals.length===0||proposals.length>100) throw new Error('Explicit scoped patches required');
  const patches=proposals.map(p=>patchSchema.parse(p));
  if(new Set(patches.map(p=>p.path)).size!==patches.length) throw new Error('Duplicate patch path');
  const baseline: Record<string,string>={};
  for(const f of report.inventory.files) {
    safeRelative(f.path);
    if(Object.hasOwn(baseline,f.path)||!/^[a-f0-9]{64}$/.test(f.digest)) throw new Error('Invalid input baseline');
    baseline[f.path]=f.digest;
  }
  // Leave room in the 1 MiB checkpoint for root/spec/status metadata, before any mutation.
  if(Object.keys(baseline).length>10000||Buffer.byteLength(canonicalJson(baseline))>512*1024)
    throw new Error('Repair baseline metadata exceeds resumable checkpoint limit');
  for(const p of patches) {
    const parts=safeRelative(p.path);
    // v1 never edits manifests, lockfiles, schema/migrations, config, generated files or hidden state.
    if(parts.some(part=>part.startsWith('.'))||!/\.(ts|tsx|mts|cts)$/.test(p.path)
      || /(?:^|\/)(?:node_modules|dist|generated|migrations)(?:\/|$)/i.test(p.path)
      || /(?:config|secret|credential|password|private|certificate)/i.test(p.path)
      || baseline[p.path]!==p.expectedDigest) throw new Error('Patch path/dependency scope or expected digest is not supported');
    if(sha256(p.replacement)===p.expectedDigest) throw new Error('Patch has no change');
    if(p.replacement.includes('\0')||Buffer.byteLength(p.replacement)>1024*1024) throw new Error('Invalid replacement');
    if(p.requirementIds.length!==new Set(p.requirementIds).size) throw new Error('Duplicate requirement scope');
    for(const id of p.requirementIds) {
      const f=report.findings.find(f=>f.requirementId===id);
      if(!f||!['partial','missing'].includes(f.category)||f.confidence!=='high'
        ||!f.evidence.some(e=>e.path===p.path&&e.digest===p.expectedDigest)
        || !/^resource\.[A-Za-z][A-Za-z0-9_]*\.(create|read|list|update|delete)\.(behavior|local-guard)$/.test(id))
        throw new Error('Uncertain, implemented or outside-scope requirement cannot be auto-fixed');
    }
    const uncertainties=new Set<string>();
    const after=analyzeTypeScript(p.replacement,{path:p.path,digest:sha256(p.replacement)},uncertainties).signals;
    const before=report.inventory.signals.filter(s=>s.evidence.path===p.path);
    const routeShape=(signals: typeof before)=>signals.filter(s=>s.kind==='route').map(s=>`${s.method} ${s.route}`).sort();
    if(uncertainties.size||canonicalJson(routeShape(before))!==canonicalJson(routeShape(after))
      ||before.filter(s=>s.kind==='auth').length>after.filter(s=>s.kind==='auth').length
      ||before.some(s=>s.kind==='service'&&!after.some(n=>n.kind==='service'&&n.className===s.className&&n.member===s.member&&n.directNamedExport===s.directNamedExport))
      ||before.some(s=>s.kind==='route'&&s.structure?.guard==='present'&&!after.some(n=>n.kind==='route'&&n.method===s.method&&n.route===s.route&&n.structure?.guard==='present')))
      throw new Error('Patch must preserve existing routes, auth annotations, exports and layout; uncertain changes need separate scope');
  }
  return {sourceSpec:spec,recipeId:repairRecipeId,specDigest:digestSpec(spec),targetRoot:spec.targetRoot,
    operations:patches.map(p=>({type:'patch',path:p.path,expectedInputDigest:p.expectedDigest,after:p.replacement})),
    expectedInputDigests:baseline,affectedPaths:patches.map(p=>p.path),repair:{report,patches}};
}
export function validateRepair(plan: ChangeSet): void {
  if(!plan.repair || plan.recipeId!==repairRecipeId
    ||canonicalJson(plan)!==canonicalJson(planRepair(plan.repair.report,plan.sourceSpec,plan.repair.patches)))
    throw new Error('Repair ChangeSet intent changed; new review and approval required');
}
export function reviewRepair(value: ChangeSet, approvedRequirementIds: string[]): RepairReview {
  const plan=structuredClone(value); validateRepair(plan);
  const requirementIds=sortedUnique(plan.repair!.patches.flatMap(p=>p.requirementIds));
  if(canonicalJson(requirementIds)!==canonicalJson(sortedUnique(approvedRequirementIds))) throw new Error('Explicit exact requirement scope review required');
  return {version:1,plan,changeSetDigest:planDigest(plan),specDigest:plan.specDigest,targetRoot:plan.targetRoot,
    baselineDigest:sha256(canonicalJson(plan.expectedInputDigests)),requirementIds};
}
/** Render the complete replacements AND baseline/spec, not just an intent summary. */
export function renderRepairReview(review: RepairReview): string {
  return `# Exact repair review\n\nStatic evidence does not prove patch correctness. Review all replacements and regression checks.\n\n\`\`\`json\n${canonicalJson(review)}\n\`\`\`\n`;
}
export function approveRepair(value: RepairReview): RepairApproval {
  const review=structuredClone(value), expected=reviewRepair(review.plan,review.requirementIds);
  if(canonicalJson(review)!==canonicalJson(expected)) throw new Error('Repair review changed');
  return {scope:'repair',changeSetDigest:review.changeSetDigest,specDigest:review.specDigest,targetRoot:review.targetRoot,
    baselineDigest:review.baselineDigest,requirementIds:review.requirementIds,approvedAt:new Date().toISOString()};
}
export function assertRepairApproved(plan: ChangeSet, receipt: unknown): void {
  validateRepair(plan);
  const expected=approveRepair(reviewRepair(plan,plan.repair!.patches.flatMap(p=>p.requirementIds)));
  const parsed=z.strictObject({scope:z.literal('repair'),changeSetDigest:z.string(),specDigest:z.string(),targetRoot:z.string(),
    baselineDigest:z.string(),requirementIds:z.array(z.string()),approvedAt:z.iso.datetime()}).safeParse(receipt);
  if(!parsed.success||canonicalJson({...parsed.data,approvedAt:''})!==canonicalJson({...expected,approvedAt:''}))
    throw new Error('Exact repair review approval required (spec, root, baseline, patches and scopes)');
}
