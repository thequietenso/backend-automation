import { major, prerelease, rcompare, satisfies, subset, valid, validRange } from 'semver';
import type { DependencyRequest, DependencyDecision, RegistryEvidence } from '../contracts/dependencies.js';
import { validateSpec } from '../spec/validate.js';
import { digestSpec } from '../spec/render.js';
import { assertApprovalScope } from '../spec/approval.js';
import { candidateRecipe, officialSources } from './recipes.js';
import { registryUrl } from './registry.js';
export { candidateRecipe } from './recipes.js';

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const within = (requested:string, allowed:string):boolean => Boolean(validRange(requested) && validRange(allowed) && subset(requested,allowed));

/** Decision only. This function confers neither execution nor installation authority. */
export function resolveDependencies(request:DependencyRequest, evidence:RegistryEvidence[]):DependencyDecision {
  const decidedAt = new Date().toISOString();
  const decision:DependencyDecision = {
    status:'blocked',metadataCompatible:false,integrationStatus:'pending',specDigest:null,
    recipeId:request.spec.dependencySelection.recipeId,decidedAt,runtime:{...request.spec.runtime},
    packages:[],officialSources, reasons:[],observations:[],
  };
  let spec;
  try { spec = validateSpec(request.spec); decision.specDigest = digestSpec(spec); }
  catch { decision.reasons.push('Invalid specification; review and reapprove explicit dependency intent'); return decision; }
  if (request.offline) {
    decision.status = 'unavailable';
    decision.reasons.push('Offline: no registry refresh or cached compatibility claim is permitted'); return decision;
  }
  const selected = spec.dependencySelection.packages;
  const pins = candidateRecipe.packages;
  if (spec.dependencySelection.recipeId !== candidateRecipe.id || selected.length !== Object.keys(pins).length
      || new Set(selected.map(p => p.name)).size !== selected.length
      || selected.some(p => pins[p.name] !== p.version || !valid(p.version) || prerelease(p.version))) {
    decision.reasons.push('No matching exact recipe package set; unsupported majors or changed selections require a new reviewed recipe'); return decision;
  }
  if (!within(spec.runtime.node,candidateRecipe.node) || !within(spec.runtime.npm,candidateRecipe.npm)) {
    decision.reasons.push('Runtime range includes an unsupported major or version outside the recipe Node/npm constraints');
  }
  if (!satisfies(pins.npm!,spec.runtime.npm)) decision.reasons.push('Pinned npm version does not satisfy requested npm runtime');

  // Selected intent replaces observed versions only for explicitly selected names.
  // Retained peers need one unambiguous exact lock satisfying every manifest observation.
  // A null entry is present but unresolved, not an absent optional peer.
  const effectivePeers = new Map<string,string | null>(Object.entries(pins));
  if (spec.mode === 'inspect-and-complete') {
    const retained = new Map<string,NonNullable<DependencyRequest['existing']>>();
    for (const observation of request.existing ?? []) {
      if (effectivePeers.has(observation.name)) continue;
      const observations = retained.get(observation.name) ?? [];
      observations.push(observation);
      retained.set(observation.name,observations);
    }
    for (const [name,observations] of retained) {
      const locks = observations.filter(p => p.source === 'lock');
      const version = locks[0]?.version;
      const resolved = version && valid(version)
        && locks.every(p => p.version === version)
        && observations.every(p => p.source !== 'manifest' || (validRange(p.version) && satisfies(version,p.version)));
      effectivePeers.set(name,resolved ? version : null);
    }
  }

  for (const {name,version} of selected) {
    const matches = evidence.filter(item => item.packageName === name);
    const item = matches[0];
    if(item?.diagnostic && item.source===registryUrl(name)) {
      const d=item.diagnostic;
      if(['request','http','body','json','shape','identity','versions','complete'].includes(d.stage)
        && ['none','request','http','body','deadline','size','json','shape','identity'].includes(d.failure)
        && Number.isSafeInteger(d.bytes) && d.bytes>=0 && Number.isSafeInteger(d.elapsedMs) && d.elapsedMs>=0
        && (d.httpStatus===undefined || Number.isInteger(d.httpStatus) && d.httpStatus>=100 && d.httpStatus<=599)) {
        (decision.registryDiagnostics??=[]).push({packageName:name,diagnostic:{stage:d.stage,failure:d.failure,bytes:d.bytes,elapsedMs:d.elapsedMs,...(d.httpStatus===undefined?{}:{httpStatus:d.httpStatus})}});
      }
    }
    if (matches.length !== 1 || !item || item.status !== 'available' || item.source !== registryUrl(name)
        || !Number.isFinite(Date.parse(item.fetchedAt))
        || Date.parse(decidedAt) - Date.parse(item.fetchedAt) > MAX_AGE_MS
        || Date.parse(item.fetchedAt) - Date.parse(decidedAt) > 60_000) {
      decision.status = 'unavailable'; decision.reasons.push(`Fresh official registry evidence unavailable: ${name}`); continue;
    }
    const metadataMatches = item.versions.filter(meta => meta.version === version);
    const metadata = metadataMatches[0];
    if (metadataMatches.length !== 1 || !metadata) {
      decision.status = 'unavailable'; decision.reasons.push(`Exact recipe version unavailable: ${name}@${version}`); continue;
    }
    decision.packages.push({...metadata,name,prerelease:prerelease(version) !== null,registrySource:item.source,fetchedAt:item.fetchedAt});
    if (metadata.deprecated) decision.reasons.push(`Deprecated recipe package: ${name}@${version}`);
    for (const [engine,range] of Object.entries(metadata.engines)) {
      if ((engine === 'node' || engine === 'npm') && !within(spec.runtime[engine],range)) {
        decision.reasons.push(`Incompatible ${engine} engine: ${name} requires ${range}; requested ${spec.runtime[engine]}`);
      }
    }
    for (const [peer,range] of Object.entries(metadata.peerDependencies)) {
      const present = effectivePeers.get(peer);
      if (present === null) {
        decision.reasons.push(`Unresolved retained peer: ${name} requires ${peer} ${range}; lock/manifest observations are missing, invalid or conflicting`);
      } else if ((!present && !metadata.optionalPeers.includes(peer)) || (present && (!validRange(range) || !satisfies(present,range)))) {
        decision.reasons.push(`Incompatible or missing peer: ${name} requires ${peer} ${range}`);
      }
    }
    for (const [dependency,range] of Object.entries(metadata.dependencies)) {
      const present = Object.hasOwn(pins,dependency) ? pins[dependency] : undefined;
      if (present && (!validRange(range) || !satisfies(present,range))) {
        decision.reasons.push(`Selected dependency conflict: ${name} requires ${dependency} ${range}`);
      }
    }
    const latest = item.distTags.latest;
    if (latest && valid(latest) && prerelease(latest)) {
      decision.observations.push(`${name} latest tag ${latest} is a prerelease, not stable; retaining exact recipe ${version}`);
    }
    const stable = item.versions.map(meta => meta.version).filter(v => valid(v) && !prerelease(v)).sort(rcompare)[0];
    if (stable && stable !== version) {
      decision.observations.push(`${name} newest observed stable ${stable}${major(stable) > major(version) ? ' (new major)' : ''}; not selected automatically (recipe pins ${version})`);
    }
  }

  if (spec.mode === 'inspect-and-complete') {
    if (!request.existing?.length || request.inventoryUncertainties?.length) {
      decision.reasons.push('Existing dependency inventory is missing or uncertain; repair cannot imply modernization');
    } else {
      let change = false;
      for (const {name,version} of selected) {
        const observations = request.existing.filter(p => p.name === name);
        if (!observations.length) continue; // New recipe requirement, not a hidden upgrade of an observed package.
        const locks = observations.filter(p => p.source === 'lock');
        if (!locks.length || locks.some(p => !valid(p.version) || p.version !== version)
            || observations.some(p => p.source === 'manifest' && (!validRange(p.version) || !satisfies(version,p.version)))) change = true;
      }
      if (change) {
        let approved = false;
        if (spec.dependencySelection.allowUpgrade && request.upgradeApproval) {
          try { assertApprovalScope(spec,request.upgradeApproval,'dependency-upgrade'); approved = true; } catch { /* fail closed */ }
        }
        if (!approved) decision.reasons.push('Existing dependency changes require allowUpgrade and a matching dependency-upgrade approval (major upgrades included)');
      }
    }
  }
  decision.metadataCompatible = decision.reasons.length === 0;
  if (decision.metadataCompatible) {
    // No catalog entry is integration-verified. Never promote metadata into support.
    decision.reasons.push('Metadata-compatible candidate only; integration-tested recipe support is pending');
  }
  return decision;
}
