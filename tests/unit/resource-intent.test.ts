import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { generateResources } from '../../src/generation/resources.js';
import { approveSpec, assertApprovalScope } from '../../src/spec/approval.js';
import { planCreate } from '../../src/generation/plan.js';
import { postgresStableRecipe } from '../../src/recipes/postgres-stable/index.js';
const fixture = () => JSON.parse(readFileSync('fixtures/specs/notes.json', 'utf8'));
function intent() {
  const s = fixture(); s.revision++;
  for (const r of s.resources) {
    r.kind = ['User', 'Session'].includes(r.name) ? 'internal-auth' : 'business';
    r.operations = r.kind === 'business' ? r.permissions.map((p: {operation: string}) => ({operation:p.operation, enabled:true,inputFields:['create','update'].includes(p.operation)?['title','body']:[],outputFields:p.operation==='delete'?[]:['id','title','body']})) : [];
    if (r.kind === 'internal-auth') r.permissions=[];
    r.filters=[]; r.sorts=[]; r.checks=[];
    for (const f of r.fields) if (f.name==='title') f.validation={minLength:1,maxLength:200}; else if(f.name==='body') f.validation={minLength:0,maxLength:10000};
  }
  return s;
}
it('accepts explicit CRUD intent, internal auth and missing operations', () => {
  const s=intent(); s.resources[0].operations=s.resources[0].operations.filter((o: {operation:string})=>o.operation!=='delete');
  s.resources[0].permissions=s.resources[0].permissions.filter((o: {operation:string})=>o.operation!=='delete');
  expect(validateSpec(s).resources[0]!.operations).toHaveLength(4);
});
it('rejects internal CRUD, private field exposure and unsupported custom rules', () => {
  for (const mutate of [
    (s: ReturnType<typeof intent>)=>s.resources[1].operations.push({operation:'list',enabled:true,inputFields:[],outputFields:['passwordHash']}),
    (s: ReturnType<typeof intent>)=>{s.resources[0].fields.push({name:'passwordHash',type:'string',required:false,unique:false});s.resources[0].operations[0].outputFields.push('passwordHash');},
    (s: ReturnType<typeof intent>)=>s.resources[0].checks.push({id:'custom-sql',sql:'SELECT 1'}),
  ]) {const s=intent();mutate(s);expect(()=>generateResources(s)).toThrow();}
});
it('rejects ignored internal-auth constraints before approval, generation and planning', async () => {
  for (const [model, field, validation] of [
    ['User', 'email', {minLength:1,maxLength:10}],
    ['User', 'email', {minLength:20,maxLength:10}],
    ['User', 'disabled', {minLength:0,maxLength:1}],
    ['Session', 'expiresAt', {minLength:0,maxLength:20}],
  ] as const) {
    const s = intent();
    s.resources.find((r: {name:string}) => r.name === model).fields.find((f: {name:string}) => f.name === field).validation = validation;
    expect(() => validateSpec(s)).toThrow(/internal auth.*validation/i);
    expect(() => generateResources(s)).toThrow();
    await expect(planCreate(s, postgresStableRecipe)).rejects.toThrow();
  }
});

it('approval rejects changed executable resource intent', () => {
  const s=validateSpec(intent()), approval=approveSpec(s,'implement');
  const changed=structuredClone(s); changed.revision++; changed.resources[0]!.operations[0]!.enabled=false;
  expect(()=>assertApprovalScope(changed,approval,'implement')).toThrow();
});
