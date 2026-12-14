export interface CheckResult {
  id: string;
  required: boolean;
  status: 'passed' | 'failed' | 'blocked' | 'skipped' | 'not-applicable';
  command?: { executable: string; argv: string[] };
  startedAt: string;
  finishedAt: string;
  exitCode?: number;
  evidencePaths: string[];
  executionManifestPath?: string;
  executionManifestDigest?: string;
  summary: string;
  /** Explicit trusted applicability decision; never waives mandatory DB/auth checks. */
  applicabilityRationale?: string;
  /** Sanitized Markdown aggregate; not an additional passing check or execution receipt. */
  completionReportPath?: string;
}
/** Registered trusted code constructs execution details; specifications contain IDs only. */
export interface CheckDefinition {
  id: string;
  executable: string;
  argv: string[];
  workingDirectory: string;
  environmentAllowlist: string[];
  timeoutMs: number;
  required: boolean;
  /** Trusted callers must mark commands that can run package/dependency lifecycle scripts. */
  dependencyLifecycleScripts: boolean;
}

/** Minimal retry state: never stores command arguments, environment, or child output. */
export interface ExecutionState {
  version: 1;
  root: string;
  inputDigests: Record<string, string>;
  checks: Record<string, { definitionDigest: string; status: CheckResult['status'] | 'running'; executionManifestPath?:string|undefined; executionManifestDigest?:string|undefined; evidencePath?:string|undefined }>;
  invalidated: boolean;
}
