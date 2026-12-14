import {readFile} from 'node:fs/promises';
import {expect,it} from 'vitest';
import {resourceContract,type HttpCall} from '../../src/verification/resource-contract.js';
import {validateSpec} from '../../src/spec/validate.js';
import type {BackendSpec} from '../../src/contracts/spec.js';

type Row=Record<string,unknown>;
const a={user:{id:'11111111-1111-4111-8111-111111111111'},accessToken:'synthetic-a'};
const b={user:{id:'22222222-2222-4222-8222-222222222222'},accessToken:'synthetic-b'};
async function subset(operation:'update'|'list'){
 const spec=validateSpec(JSON.parse(await readFile('fixtures/specs/notes.json','utf8')));
 const r=spec.resources[0]!;
 r.operations=r.operations.filter(o=>o.operation===operation);
 r.permissions=r.permissions.filter(p=>p.operation===operation);
 if(operation==='update')r.permissions[0]!.adminOverride=['admin'];
 r.fields.push({name:'privateMemo',type:'string',required:true,unique:false,private:true,validation:{minLength:1,maxLength:20}});
 return spec;
}
// Explicitly synthetic checker diagnostics: no live HTTP, Prisma or registry claim.
function diagnostic(spec:BackendSpec,fault='none'){
 const r=spec.resources[0]!,records=new Map<string,Row>(),roles=new Map<string,string>();
 let peak=0,cross=0,owner=0;const seen=new Set<unknown>();
 const matches=(row:Row,where:Row={})=>Object.entries(where).every(([k,v])=>typeof v==='object'&&v!==null&&'in' in v?(v as {in:unknown[]}).in.includes(row[k]):row[k]===v);
 const findMany=async(args:{where?:Row;orderBy?:Row;take?:number}={})=>[...records.values()].filter(row=>matches(row,args.where)).sort((x,y)=>String(x.id).localeCompare(String(y.id))).slice(0,args.take);
 const model={
  count:async()=>records.size,
  create:async({data}:{data:Row})=>{
   for(const f of r.fields.filter(f=>f.unique))if([...records.values()].some(row=>row[f.name]===data[f.name]))throw new Error('Synthetic unique collision');
   const row=structuredClone(data);records.set(String(row.id),row);peak=Math.max(peak,records.size);seen.add(row.active);return structuredClone(row);
  },
  findMany,
  findUniqueOrThrow:async({where}:{where:Row})=>structuredClone([...records.values()].find(row=>matches(row,where))!),
  findUnique:async({where}:{where:Row})=>structuredClone([...records.values()].find(row=>matches(row,where))??null),
  deleteMany:async({where}:{where:Row})=>{for(const [id,row] of records)if(matches(row,where))records.delete(id);},
 };
 const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
 const call:HttpCall=async(path,body,token,method='GET')=>{
  const [route,query]=path.split('?'),[base,id]=route!.split('/');
  const name=method==='PATCH'?'update':method==='POST'?'create':method==='DELETE'?'delete':id?'read':'list';
  const op=r.operations.find(o=>o.enabled&&o.operation===name);
  if(base!==r.route||!op)return response({},404);
  if(!token)return response({},401);
  const subject=token===a.accessToken?a.user.id:b.user.id,role=roles.get(subject)!;
  const p=r.permissions.find(p=>p.operation===name)!;
  if(!p.roles.includes(role))return response({},403);
  const project=(row:Row)=>Object.fromEntries(op.outputFields.map(n=>[n,row[n]??null]));
  if(name==='list'){
   const params=new URLSearchParams(query);
   if([...params.keys()].some(k=>!['limit','offset'].includes(k))||params.getAll('limit').length>1)return response({},400);
   const limit=Number(params.get('limit')??spec.api.pagination.defaultLimit),offset=Number(params.get('offset')??0);
   if(limit<1||limit>spec.api.pagination.maxLimit||offset<0)return response({},400);
   return response((await findMany({where:p.ownerOnly&&!p.adminOverride.includes(role)?{ownerId:subject}:{}})).slice(offset,offset+limit).map(project));
  }
  const data=body as Row;
  if(query||!id?.match(/^[a-f0-9-]{36}$/)||!data||!Object.keys(data).length)return response({},400);
  for(const [n,v] of Object.entries(data)){
   const f=r.fields.find(f=>f.name===n);
   if(!op.inputFields.includes(n)||!f||typeof v!=='string'||v.trim().length<(f.validation?.minLength??0)||v.length>(f.validation?.maxLength??100))return response({},400);
  }
  const row=records.get(id);
  if(!row||(p.ownerOnly&&row.ownerId!==subject&&!p.adminOverride.includes(role)))return response({},404);
  if(row.ownerId!==subject){
   cross++;
   if(fault==='noop')return response(project(row));
   Object.assign(row,data);
   if(fault==='private')return response({...project(row),privateMemo:row.privateMemo});
   if(fault==='incorrect')return response({...project(row),title:'incorrect'});
   if(fault==='owner')row.ownerId=subject;
  }else{owner++;Object.assign(row,data);}
  return response(project(row));
 };
 return {db:{user:{update:async({where,data}:{where:{id:string};data:{role:string}})=>{roles.set(where.id,data.role);}},note:model},call,records,seen,stats:()=>({peak,cross,owner})};
}
for(const fault of ['noop','private','incorrect','owner'])it(`rejects cross-owner 200 ${fault} before the owner's next update (synthetic diagnostic)`,async()=>{
 const spec=await subset('update'),h=diagnostic(spec,fault),phases:string[]=[];
 await expect(resourceContract(spec,h.db,h.call,a,b,line=>phases.push(line))).rejects.toThrow('Declared resource contract failed');
 expect(phases).toEqual(['resource-contract-failed:Note:update']);
 expect(h.stats().cross).toBe(1);
 // One earlier user-role owner positive, but no admin owner overwrite after the faulty cross-write.
 expect(h.stats().owner).toBe(1);
 expect(h.records.size).toBe(0);
});
it('accepts correct override, denied cross-user and owner update (synthetic diagnostic)',async()=>{
 const spec=await subset('update'),h=diagnostic(spec),phases:string[]=[];
 await resourceContract(spec,h.db,h.call,a,b,line=>phases.push(line));
 expect(h.stats()).toMatchObject({cross:1,owner:2});expect(phases[0]).toContain('update=roles/owner/projection/validation');
});
for(const profile of ['boolean','short-string'] as const)it(`allocates live unique ${profile} values independently of other fields across phases (synthetic diagnostic)`,async()=>{
 const spec=await subset('list'),r=spec.resources[0]!;
 r.fields=r.fields.filter(f=>f.name!=='body'&&f.name!=='privateMemo');
 r.fields.push({name:'active',type:profile==='boolean'?'boolean':'string',required:true,unique:true,...(profile==='short-string'?{validation:{minLength:1,maxLength:1}}:{})});
 r.operations[0]!.outputFields=['id','title','active'];
 const h=diagnostic(spec),phases:string[]=[];
 await resourceContract(validateSpec(spec),h.db,h.call,a,b,line=>phases.push(line));
 expect(h.stats().peak).toBe(profile==='boolean'?2:21);
 if(profile==='boolean')expect(h.seen).toEqual(new Set([true,false]));
 expect(phases[0]).toContain('query=filters/sorts/pagination/rejections');expect(h.records.size).toBe(0);
});
