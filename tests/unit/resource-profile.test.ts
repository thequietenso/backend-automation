import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { validateSpec } from '../../src/spec/validate.js';
import { generateResources } from '../../src/generation/resources.js';
import { approveSpec, assertApproved } from '../../src/spec/approval.js';
const fixture=()=>JSON.parse(readFileSync('fixtures/specs/projects-and-notes.json','utf8'));
it('generates generic business names and only enabled declared route methods',()=>{
 const s=fixture();for(const r of s.resources)if(r.name==='Tag')r.name='Bookmark';
 for(const rel of s.relationships){if(rel.fromResource==='Tag')rel.fromResource='Bookmark';if(rel.toResource==='Tag')rel.toResource='Bookmark';}
 const files=generateResources(validateSpec(s)),controller=files.find(f=>f.path==='src/bookmarks/bookmarks.controller.ts')!.content;
 expect(controller).toContain('BookmarksController');expect(controller).toContain('@Post()');expect(controller).not.toContain("@Get(':id')");expect(controller).not.toContain('@Patch');
 expect(files.some(f=>f.path==='src/users/users.controller.ts'||f.path==='src/sessions/sessions.controller.ts')).toBe(false);
});
it.each([
 ['private output',(s:any)=>{s.resources[0].fields[1].private=true;}],
 ['private filter',(s:any)=>{s.resources[0].filters.push({field:'ownerId',operators:['eq']});}],
 ['unknown sort',(s:any)=>{s.resources[0].sorts.push('noSuchField');}],
 ['typed filter',(s:any)=>{s.resources[1].filters.push({field:'id',operators:['contains']});}],
 ['unbounded string',(s:any)=>{delete s.resources[0].fields[1].validation;}],
 ['custom invariant',(s:any)=>{s.resources[0].checks=[{id:'run-sql',sql:'SELECT 1'}];}],
 ['duplicate operation',(s:any)=>{s.resources[0].operations.push(s.resources[0].operations[0]);}],
 ['missing create field',(s:any)=>{s.resources[0].operations[0].inputFields=[];}],
 ['credential field',(s:any)=>{s.resources[0].fields.push({name:'apiKey',type:'string',required:false,unique:false,validation:{minLength:1,maxLength:200}});s.resources[0].operations[0].outputFields.push('apiKey');}],
 ['internal relation',(s:any)=>{s.relationships.push({fromResource:'User',fromField:'id',toResource:'Project',toField:'id',onDelete:'restrict'});}],
])('fails closed: %s',(_name,amend)=>{const s=fixture();amend(s);expect(()=>generateResources(s)).toThrow();});
it('generated reference matches the complete enabled resource route set',()=>{
 const s=validateSpec(fixture()),reference=generateResources(s).find(f=>f.path==='RESOURCE_API.md');
 expect(reference).toBeDefined();
 const rows=reference!.content.split('\n').filter(line=>/^\| (GET|POST|PATCH|DELETE) \|/.test(line));
  const route=(op:string)=>({create:['POST',''],list:['GET',''],read:['GET','/:id'],update:['PATCH','/:id'],delete:['DELETE','/:id']} as Record<string,string[]>)[op]!;
 const expected=s.resources.filter(r=>r.kind==='business').flatMap(r=>r.operations.filter(o=>o.enabled).map(o=>{const [method,suffix]=route(o.operation);return `${method} /${s.api.prefix}/${s.api.version}/${r.route}${suffix}`;})).sort();
 expect(rows.map(row=>{const cells=row.split('|').map(c=>c.trim());return `${cells[1]} ${cells[2]}`;}).sort()).toEqual(expected);
});
it('binds every executable CRUD metadata category to old receipt invalidation even without revision change',()=>{
 const s=validateSpec(fixture()),receipt=approveSpec(s,'implement');
 for(const amend of [(v:any)=>{v.resources[0].operations[0].enabled=false;},(v:any)=>{v.resources[0].operations[1].outputFields=['id'];},(v:any)=>{v.resources[0].filters=[];},(v:any)=>{v.resources[0].sorts=[];},(v:any)=>{v.resources[0].checks[0].limit=3;},(v:any)=>{v.resources[0].fields[1].validation.maxLength=201;}]){
  const changed=structuredClone(s);amend(changed);expect(()=>assertApproved(validateSpec(changed),receipt)).toThrow(/approval|stale/i);
 }
});
