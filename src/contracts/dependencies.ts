import { z } from 'zod';
import type { BackendSpec } from './spec.js';
import type { Approval } from './approval.js';
import type { PackageObservation } from './inventory.js';

export const packageNameSchema = z.string().max(214).regex(/^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/);
export const dependencySelectionSchema = z.strictObject({
  strategy:z.literal('recipe-compatible'), recipeId:z.string().regex(/^[a-z][a-z0-9-]{0,127}$/),
  allowUpgrade:z.boolean(), packages:z.array(z.strictObject({name:packageNameSchema, version:z.string().regex(/^\d+\.\d+\.\d+$/)})),
});
export interface PackageMetadata {
  version:string;
  engines:Record<string,string>;
  peerDependencies:Record<string,string>;
  optionalPeers:string[];
  dependencies:Record<string,string>;
  deprecated:boolean;
}
export interface RegistryDiagnostic {
  stage:'request'|'http'|'body'|'json'|'shape'|'identity'|'versions'|'complete';
  failure:'none'|'request'|'http'|'body'|'deadline'|'size'|'json'|'shape'|'identity';
  /** Which tool-owned finite bound expired; never copied from transport errors. */
  deadlineKind?:'headers'|'idle'|'total';
  httpStatus?:number;
  bytes:number;
  elapsedMs:number;
}
export interface RegistryEvidence {
  packageName:string;
  status:'available' | 'unavailable';
  source:string;
  fetchedAt:string;
  diagnostic?:RegistryDiagnostic;
  distTags:Record<string,string>;
  versions:PackageMetadata[];
}
export interface OfficialSource { url:string; checkedAt:string; purpose:string; }
export interface DependencyRequest {
  spec:BackendSpec;
  offline?:boolean;
  existing?:PackageObservation[];
  inventoryUncertainties?:string[];
  upgradeApproval?:Approval;
}
export interface SelectedDependency extends PackageMetadata {
  name:string;
  prerelease:boolean;
  registrySource:string;
  fetchedAt:string;
}
export interface DependencyDecision {
  status:'supported' | 'blocked' | 'unavailable';
  metadataCompatible:boolean;
  integrationStatus:'pending' | 'verified';
  specDigest:string | null;
  recipeId:string;
  decidedAt:string;
  runtime:{node:string; npm:string};
  packages:SelectedDependency[];
  officialSources:OfficialSource[];
  reasons:string[];
  registryDiagnostics?:Array<{packageName:string;diagnostic:RegistryDiagnostic}>;
  observations:string[];
}
