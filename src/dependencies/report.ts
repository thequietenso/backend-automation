import type { DependencyDecision } from '../contracts/dependencies.js';
/** Machine-readable stdout report. Persisting it is an explicit caller action. */
export function dependencyReport(decision:DependencyDecision):string { return `${JSON.stringify(decision,null,2)}\n`; }
