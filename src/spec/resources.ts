import type { BackendSpec } from '../contracts/spec.js';
const fail = (message: string): never => { throw new Error(`Unsupported resource intent: ${message}`); };
/** Deliberately narrow, name-independent scalar REST profile. No executable spec hooks. */
export function validateResources(spec: BackendSpec): void {
  const reserved = /password|token|secret|credential|apiKey|^(?:disabled|role)$/i;
  const names = new Set<string>();
  for (const r of spec.resources) {
    const key = r.name.toLowerCase();
    if (names.has(key) || !/^[A-Z][A-Za-z0-9]*$/.test(r.name)) fail('model names must be distinct PascalCase identifiers');
    names.add(key);
    if (['User','Session'].includes(r.name) !== (r.kind === 'internal-auth')) fail('User and Session are internal auth models only');
    if (r.kind === 'internal-auth') {
      if (r.fields.some(field => field.validation !== undefined)) fail('internal auth field validation is fixed by the auth recipe; custom validation is unsupported');
      if(r.operations.length || r.permissions.length || r.filters.length || r.sorts.length || r.checks.length) fail('internal auth has no generic CRUD');
      continue;
    }
    if(r.primaryKey !== 'id' || r.fields.find(f=>f.name==='id')?.type !== 'uuid' || !r.ownerField) fail('business profile requires UUID id and owner');
    if(!spec.relationships.some(rel=>rel.fromResource===r.name && rel.fromField===r.ownerField && rel.toResource==='User' && rel.toField==='id')) fail('owner must reference User.id');
    if(new Set(r.operations.map(o=>o.operation)).size!==r.operations.length) fail('duplicate operation');
    const safe = (name: string) => {
      const f=r.fields.find(f=>f.name===name);
      if(!f || f.private || reserved.test(name) || name===r.ownerField) fail('unknown or private field');
      return f!;
    };
    for(const f of r.fields) {
      if (['AND','OR','NOT','constructor','prototype','__proto__'].includes(f.name)) fail('reserved field');
      if(f.type==='string' && !f.private && !reserved.test(f.name) && (!f.validation || f.validation.minLength>f.validation.maxLength)) fail('strings require explicit bounded validation');
      if(f.validation && f.type!=='string') fail('length validation is string-only');
    }
    for(const o of r.operations) {
      if(new Set(o.inputFields).size!==o.inputFields.length || new Set(o.outputFields).size!==o.outputFields.length) fail('duplicate allowlist');
      if(o.enabled && !r.permissions.some(p=>p.operation===o.operation)) fail('enabled operation requires policy');
      for(const name of o.inputFields) { safe(name); if(name===r.primaryKey) fail('primary key is server generated'); }
      for(const name of o.outputFields) safe(name);
      if(!['create','update'].includes(o.operation) && o.inputFields.length) fail('only writes accept fields');
      if(o.operation==='delete' && o.outputFields.length) fail('delete returns success only');
      if(o.enabled && o.operation!=='delete' && !o.outputFields.length) fail('explicit response fields required');
      if(o.enabled && o.operation==='create' && r.fields.some(f=>f.required && ![r.primaryKey,r.ownerField].includes(f.name) && !o.inputFields.includes(f.name))) fail('required create field omitted');
    }
    if(new Set(r.filters.map(f=>f.field)).size!==r.filters.length || new Set(r.sorts).size!==r.sorts.length) fail('duplicate query fields');
    for(const filter of r.filters) {
      const f=safe(filter.field);
      if(new Set(filter.operators).size!==filter.operators.length) fail('duplicate filter operator');
      if(filter.operators.some(op=>op==='contains' && f.type!=='string' || ['gte','lte'].includes(op) && !['integer','datetime'].includes(f.type))) fail('filter operator/type mismatch');
    }
    for(const name of r.sorts) safe(name);
  }
  for(const rel of spec.relationships) {
    const source=spec.resources.find(r=>r.name===rel.fromResource)!, target=spec.resources.find(r=>r.name===rel.toResource)!;
    if(source.kind==='internal-auth' && !(source.name==='Session' && rel.fromField==='userId' && rel.toResource==='User' && rel.toField==='id')) fail('unsupported internal auth relationship');
    if(source.kind==='business' && rel.fromField!==source.ownerField && (target.kind!=='business' || rel.toField!=='id' || target.ownerField!==source.ownerField || rel.fromResource===rel.toResource)) fail('only owner-bound business parent references supported');
  }
}
