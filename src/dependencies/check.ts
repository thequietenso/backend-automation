import type { BackendSpec } from '../contracts/spec.js';
import type { Approval } from '../contracts/approval.js';
import type { DependencyDecision, DependencyRequest } from '../contracts/dependencies.js';
import { openWorkspace } from '../discovery/workspace.js';
import { inventoryProject } from '../discovery/inventory.js';
import { fetchMetadataSet } from './registry.js';
import { resolveDependencies } from './resolve.js';

/** Local static inspection plus registry GETs only. Offline never reads a target or refreshes evidence. */
export async function checkDependencies(spec:BackendSpec, offline:boolean, upgradeApproval?:Approval):Promise<DependencyDecision> {
  const request:DependencyRequest = {spec,offline,...(upgradeApproval ? {upgradeApproval} : {})};
  const preflight = resolveDependencies(request,[]);
  if (offline || preflight.status === 'blocked') return preflight;
  if (spec.mode === 'inspect-and-complete') {
    try {
      const inventory = await inventoryProject(await openWorkspace(spec.targetRoot));
      request.existing = inventory.packages;
      // Universal static-source disclaimers do not make package metadata uncertain.
      // All other uncertainty codes remain blockers (including unknown future codes).
      const unrelated = new Set(['excluded-and-unsupported-files-not-analyzed',
        'runtime-route-prefixes-and-registration-unverified', 'static-signals-do-not-prove-feature-absence-or-permissions']);
      request.inventoryUncertainties = inventory.uncertainties.filter(code => !unrelated.has(code));
    } catch {
      request.inventoryUncertainties = ['Existing dependency inventory unavailable'];
      const unavailable = resolveDependencies(request,[]);
      unavailable.reasons.push('Cannot safely inspect existing project; no target code executed');
      return unavailable;
    }
  }
  const evidence = await fetchMetadataSet(spec.dependencySelection.packages.map(p => p.name));
  return resolveDependencies(request,evidence);
}
