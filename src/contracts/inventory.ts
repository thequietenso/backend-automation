/** Static observations only: no source bodies, secret values, or inferred policies. */
export interface FileEvidence { path: string; digest: string; }
export interface SignalEvidence extends FileEvidence { line: number; }
export interface PackageObservation {
  name: string;
  version: string;
  source: 'manifest' | 'lock';
  evidence: FileEvidence;
}
export type StaticBody = 'constant' | 'empty' | 'unknown';
export interface RouteStructure {
  guard: 'present' | 'absent' | 'unknown';
  body: StaticBody;
  delegate?: { module: string; className: string; member: string };
}
export type InventorySignal =
  | {kind: 'route'; method: string; route: string; evidence: SignalEvidence; structure?: RouteStructure}
  | {kind: 'service'; className: string; member: string; body: StaticBody; directNamedExport?: true; evidence: SignalEvidence}
  | {kind: 'schema'; model?: string; evidence: SignalEvidence}
  | {kind: 'auth' | 'test'; evidence: SignalEvidence};
export interface ProjectInventory {
  root: string;
  architecture: 'nestjs' | 'unknown';
  files: FileEvidence[];
  packages: PackageObservation[];
  lockfileVersion?: number;
  signals: InventorySignal[];
  uncertainties: string[];
}
