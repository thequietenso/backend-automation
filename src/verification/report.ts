import type { CheckResult } from '../contracts/evidence.js';
import { checkIds } from '../contracts/spec.js';

const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const evidencePattern = /^\.backend-kit\/check-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/;
const statuses = new Set(['passed', 'failed', 'blocked', 'skipped', 'not-applicable']);
function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function wellFormed(result: CheckResult): boolean {
  return !!result && typeof result.id === 'string' && idPattern.test(result.id) && typeof result.required === 'boolean'
    && statuses.has(result.status) && timestamp(result.startedAt) && timestamp(result.finishedAt)
    && result.finishedAt >= result.startedAt && Array.isArray(result.evidencePaths)
    && result.evidencePaths.every(path => typeof path === 'string' && evidencePattern.test(path))
    && (result.exitCode === undefined || Number.isSafeInteger(result.exitCode));
}
function satisfied(result: CheckResult): boolean {
  if (result.status === 'not-applicable') return !checkIds.includes(result.id as typeof checkIds[number])
    && typeof result.applicabilityRationale === 'string' && result.applicabilityRationale.trim().length > 0
    && result.applicabilityRationale.length <= 500 && result.exitCode === undefined;
  return result.status === 'passed' && result.exitCode === 0 && result.evidencePaths.length > 0;
}

/** Pure presentation, NOT an evidence authenticity checker or filesystem verifier.
 * Only caller-supplied structured runner fields are rendered. Free text, command/argv,
 * child output and arbitrary paths are withheld, even if a legacy caller labels them safe.
 * Core obligations are fixed by the supported recipe, so missing entries cannot pass.
 */
export function renderCompletion(results: CheckResult[]): { complete: boolean; markdown: string } {
  const ids = new Set<string>();
  results = Array.isArray(results) ? results : [];
  let valid = results.length > 0;
  for (const result of results) {
    if (!wellFormed(result) || ids.has(result.id)
      || (result.status === 'passed' && !satisfied(result))) valid = false;
    if (result && typeof result.id === 'string') ids.add(result.id);
  }
  const missing = checkIds.filter(id => !ids.has(id));
  const complete = valid && missing.length === 0
    && checkIds.every(id => results.find(result => result.id === id)?.required === true)
    && results.every(result => !result.required || satisfied(result));
  const lines = [complete ? '# Backend checks complete' : '# Backend incomplete', '',
    'Each runner check artifact links its immutable execution manifest: definition, symbolic registered command, spec, baseline, tool/source and environment names. Unsafe legacy argv and environment values remain withheld. This renderer does not authenticate caller JSON.',
    'A security audit is not runtime integration proof. Dependency metadata compatibility is not integration acceptance. Reports describe local scoped checks only, not broad recipe-matrix certification, deployment or publication.', '',
    '| Check intent | Required | Status | Started | Finished | Exit | Sanitized evidence |',
    '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const result of results) {
    if (!wellFormed(result)) { lines.push('| withheld-invalid-check | yes | blocked | withheld | withheld | unknown | withheld |'); continue; }
    lines.push(`| ${result.id} | ${result.required ? 'yes' : 'no'} | ${result.status} | ${result.startedAt} | ${result.finishedAt} | ${result.exitCode ?? 'unknown'} | ${result.evidencePaths.join(', ') || 'none'} |`);
    if(typeof result.executionManifestPath==='string' && /^\.backend-kit\/manifest-[a-f0-9-]{36}\.json$/.test(result.executionManifestPath))lines.push(`Execution manifest: ${result.executionManifestPath}`);
    if (result.status === 'not-applicable') lines.push(satisfied(result)
      ? 'Explicit applicability rationale supplied (text withheld); not a waiver of mandatory DB/auth acceptance.'
      : 'Applicability rationale missing/invalid or mandatory check cannot be waived.');
  }
  if (missing.length) lines.push('', `Missing expected checks: ${missing.join(', ')}.`);
  if (!valid) lines.push('', 'Invalid, incomplete or duplicate/conflicting result evidence; completion refused.');
  return { complete, markdown: lines.join('\n') + '\n' };
}
