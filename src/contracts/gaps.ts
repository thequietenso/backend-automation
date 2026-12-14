import type { ProjectInventory, SignalEvidence } from './inventory.js';
export type GapCategory = 'implemented' | 'partial' | 'missing' | 'uncertain' | 'outside-scope';
/** Categories describe the named static requirement, never runtime acceptance. */
export interface GapFinding {
  requirementId: string;
  category: GapCategory;
  confidence: 'high' | 'medium' | 'low';
  evidence: SignalEvidence[];
  summary: string;
  limitations: string[];
}
export interface GapReport {
  inventory: ProjectInventory;
  specDigest?: string;
  runtimeVerified: false;
  findings: GapFinding[];
  clarifications: string[];
  limitations: string[];
}
