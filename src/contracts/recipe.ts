import type { BackendSpec } from './spec.js';
import type { CheckDefinition } from './evidence.js';

export type FileOperation =
  | { type: 'create'; path: string; content: string }
  /** Complete replacement; exact preimage is identified by digest, not substring matching. */
  | { type: 'patch'; path: string; expectedInputDigest: string; after: string };
/** Generated relative-path intent shares the same create/patch contract as ChangeSet operations. */
export type GeneratedFile = FileOperation;
export interface ChangeSet {
  /** Repair intent is revalidated by the shared dispatcher; create still re-renders its recipe. */
  repair?: import('./repair.js').RepairIntent;
  /** Complete validated source intent. */
  sourceSpec: BackendSpec;
  recipeId: string;
  specDigest: string;
  targetRoot: string;
  operations: FileOperation[];
  expectedInputDigests: Record<string, string>;
  affectedPaths: string[];
}
export interface ApplyResult {
  files: string[];
  checkpoint: { path: string; digest: string; status: 'applied' | 'unchanged' };
}
export interface Recipe {
  id: string;
  supports(selection: BackendSpec['dependencySelection']): boolean;
  prepare(spec: BackendSpec): Promise<ChangeSet>;
  checks(spec: BackendSpec): CheckDefinition[];
}
/** Discovery alone confers neither write nor execution authority. */
export interface WorkspaceContext {
  /** Process-local reviewed canonical project adapter. Never reconstructed from JSON. */
  projectContractBinding?:object;
  /** Trusted caller approval, bound to exact command intent; not a sandbox or identity proof. */
  executionApproval?: {
    scope: 'implement';
    checkDigests: Record<string, string>;
    allowDependencyLifecycleScripts: boolean;
  };
  /** Additional runtime-only values to redact; never serialized by the runner. */
  executionSecrets?: string[];
  /** Runtime-only explicit child environment. When present, no ambient values are inherited. */
  executionEnvironment?: Record<string, string>;
  /** Verified preimage snapshot of every repair target, required even in Git workspaces. */
  repairBackup?: import('./repair.js').RepairBackup;
  canonicalApprovedRoot: string;
  isolationApproval: boolean;
  trustApproval: boolean;
  baselineInputDigests: Record<string, string>;
  allowedOperations: Array<'read' | 'create' | 'patch' | 'execute'>;
  /** Runtime-only helper object; disposable classification alone confers no fixture authority. */
  disposableDatabase?: import('../verification/postgres.js').DisposableDatabase;
  environmentClassification: 'unknown' | 'disposable' | 'development' | 'test' | 'production';
}
