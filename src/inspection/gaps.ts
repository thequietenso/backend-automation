import { posix } from 'node:path';
import type { InventorySignal, ProjectInventory } from '../contracts/inventory.js';
export type Route = Extract<InventorySignal, {kind:'route'}>;
/** Join only already-inventoried syntax, never resolve/read/import a target module. */
export function delegatedBodies(inventory: ProjectInventory, route: Route) {
  const link = route.structure?.delegate;
  if (!link) return [];
  const target = posix.normalize(posix.join(posix.dirname(route.evidence.path), link.module));
  if (target.startsWith('../') || posix.isAbsolute(target)) return [];
  const stem = target.replace(/\.(?:js|mjs|cjs|ts|mts|cts)$/, '');
  const candidates = inventory.files.filter(f=>[stem+'.ts',stem+'.mts',stem+'.cts',stem+'.tsx'].includes(f.path));
  if (candidates.length !== 1) return [];
  return inventory.signals.filter((s): s is Extract<InventorySignal,{kind:'service'}> => s.kind === 'service'
    && s.directNamedExport === true && s.evidence.path === candidates[0]!.path && s.className === link.className && s.member === link.member);
}
export function matchesRoute(route: Route, base: string, operation: string): boolean {
  const method = {create:'POST',read:'GET',list:'GET',update:'PATCH',delete:'DELETE'}[operation];
  if (route.method !== method) return false;
  const parts = route.route.split('/').filter(Boolean);
  const expected = operation === 'create' || operation === 'list' ? [base] : [base,':id'];
  return parts.length === expected.length && parts.every((p,i)=> expected[i] === ':id' ? /^:[A-Za-z][A-Za-z0-9_]*$/.test(p) : p === expected[i]);
}
