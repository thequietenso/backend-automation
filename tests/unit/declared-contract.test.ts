import {expect,it} from 'vitest';
import {readFile} from 'node:fs/promises';
import {resourceContract,type HttpCall} from '../../src/verification/resource-contract.js';
import {validateSpec} from '../../src/spec/validate.js';

it('the tool-owned absence criterion rejects a disabled read leaking an existing owned fixture',async()=>{
 const spec=validateSpec(JSON.parse(await readFile('fixtures/specs/notes.json','utf8')));
 const r=spec.resources.find(r=>r.kind==='business')!;r.operations=[];r.permissions=[];r.filters=[];r.sorts=[];r.checks=[];
 const records=new Map<string,Record<string,unknown>>();
 const model={
  count:async()=>records.size,
  create:async({data}:{data:Record<string,unknown>})=>{records.set(String(data.id),data);return data;},
  deleteMany:async({where}:{where:{id:{in:string[]}}})=>{for(const id of where.id.in)records.delete(id);},
 };
 const db={user:{update:async()=>({})},[r.name[0]!.toLowerCase()+r.name.slice(1)]:model};
 const call:HttpCall=async(path,_body,_token,method)=>new Response('{}',{status:method==='GET'&&path.startsWith(r.route+'/')&&records.has(path.split('/')[1]!)?200:404});
 const a={user:{id:'11111111-1111-4111-8111-111111111111'},accessToken:'synthetic-a'},b={user:{id:'22222222-2222-4222-8222-222222222222'},accessToken:'synthetic-b'};
 // Synthetic acceptance-program counterexample, NOT a live backend/DB result.
 await expect(resourceContract(spec,db,call,a,b,()=>{})).rejects.toThrow('Declared resource contract failed');
 expect(records.size).toBe(0);
});
