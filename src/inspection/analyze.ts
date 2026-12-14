import type { ProjectInventory, SignalEvidence } from '../contracts/inventory.js';
import type { BackendSpec } from '../contracts/spec.js';
import type { GapFinding, GapReport } from '../contracts/gaps.js';
import { digestSpec } from '../spec/render.js';
import { validateSpec } from '../spec/validate.js';
import { delegatedBodies, matchesRoute } from './gaps.js';

const staticLimit = 'Static syntax only; runtime registration, prefixes, persistence and behavior are not verified.';
const coverageLimit = 'Bounded/excluded files and alternative or dynamic implementations can hide features; absence of a signal is not absence of a feature.';
/** Pure comparison of bounded inventory and explicit intent; no filesystem or execution authority. */
export function analyzeGaps(inventory: ProjectInventory, input?: BackendSpec): GapReport {
  const report: GapReport = {inventory, runtimeVerified:false, findings:[], clarifications:[], limitations:[staticLimit,coverageLimit]};
  if (!input) {
    report.clarifications.push('Supply a reviewed specification bound to this canonical root before assessing gaps; inventory alone cannot define completeness.');
    return report;
  }
  const spec = validateSpec(input);
  if (spec.targetRoot !== inventory.root) throw new Error('Specification target root does not match inventory root');
  report.specDigest = digestSpec(spec);
  function add(requirementId: string, category: GapFinding['category'], evidence: SignalEvidence[], summary: string, limitations: string[] = [], confidence: GapFinding['confidence'] = 'high') {
    report.findings.push({requirementId,category,confidence,evidence,summary,limitations:[staticLimit,...limitations]});
  }
  if (inventory.architecture !== 'nestjs') {
    add('stack.nestjs','outside-scope',[], 'Supported NestJS architecture was not established.',[coverageLimit], 'low');
    report.clarifications.push('Confirm architecture and obtain separate scope for an unsupported stack; no repair is authorized.');
    return report;
  }
  const routes = inventory.signals.filter(s=>s.kind === 'route');
  for (const resource of spec.resources) {
    const id = `resource.${resource.name}`;
    const models = inventory.signals.filter(s=>s.kind === 'schema' && s.model === resource.name);
    add(id+'.schema',models.length ? 'implemented':'uncertain',models.map(s=>s.evidence),
      models.length ? 'Matching model declaration observed; fields and constraints remain unverified.' : 'No matching model declaration observed.',[coverageLimit,'Model fields, relationships and database state are not checked.']);
    const tests = inventory.signals.filter(s=>s.kind === 'test');
    add(id+'.tests','uncertain',tests.map(s=>s.evidence),'Test declarations cannot establish resource coverage or passing acceptance checks.',[coverageLimit]);
    for (const op of resource.operations.filter(o=>o.enabled)) {
      const operationId = `${id}.${op.operation}`;
      const matches = routes.filter(r=>matchesRoute(r,resource.route,op.operation));
      const evidence = matches.map(r=>r.evidence);
      add(operationId+'.route', matches.length === 1 ? 'implemented':'uncertain',evidence,
        matches.length === 1 ? 'Matching literal route declaration observed.' : 'No unique matching literal route established.',[coverageLimit]);
      const route = matches.length === 1 ? matches[0] : undefined;
      const delegated = route ? delegatedBodies(inventory,route) : [];
      const placeholder = route && (['empty','constant'].includes(route.structure?.body ?? '') || (delegated.length === 1 && ['empty','constant'].includes(delegated[0]!.body)));
      add(operationId+'.behavior',placeholder ? 'partial':'uncertain', [...evidence,...delegated.map(s=>s.evidence)],
        placeholder ? 'Literal-only or empty body observed in handler or syntactically linked method; declared CRUD behavior is not established.' : 'Custom behavior cannot be verified statically.',
        ['A constant may be intentional; constructor typing does not verify DI provider identity or execution.']);
      const guard = route?.structure?.guard;
      const indirect = inventory.uncertainties.some(u=>u.startsWith('indirect-auth'));
      add(operationId+'.local-guard', !route || guard === 'unknown' || !guard || indirect ? 'uncertain' : guard === 'present' ? 'implemented':'missing',evidence,
        guard === 'present' ? 'Local imported guard annotation observed, not its enforcement.' : 'Local imported guard annotation not established.',
        ['Global or indirect guards, inheritance and custom decorators can enforce authentication; this is not a public-access verdict.']);
      add(operationId+'.authorization','uncertain',evidence,'Declared authentication, roles, owner rules and overrides require behavioral verification.',
        ['No permission policy is inferred from guard presence, handler names or test declarations.']);
    }
  }
  for (const check of spec.acceptanceChecks) add(`acceptance.${check.id}`,'uncertain',[], 'Declared acceptance check was not executed.', ['Inspection never runs checks or grants execution approval.']);
  add('spec.remaining-intent','uncertain',[], 'Runtime, dependency compatibility, API policies, auth/session semantics, environment, database, relationships and invariants are not verified.',[coverageLimit]);
  report.clarifications.push('Review uncertain findings and verify declared policies with separately approved checks before planning any repair.');
  return report;
}
