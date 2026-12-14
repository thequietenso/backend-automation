import {authIntegration} from '../helpers/auth-integration.js';
const options={harness:'tests/helpers/followup-runtime.mjs',evidence:'.acceptance/followup-evidence',toolOwnedHarness:true};
authIntegration(['followup_positive','followup_native_auth','cross_update_noop','cross_update_private','cross_update_incorrect','cross_update_owner'],'followup-cross-update',spec=>{
 const r=spec.resources.find(r=>r.kind==='business')!;
 r.operations=r.operations.filter(o=>o.operation==='update');r.permissions=r.permissions.filter(p=>p.operation==='update');
 r.permissions[0]!.adminOverride=['admin'];
 r.fields.push({name:'privateMemo',type:'string',required:true,unique:false,private:true,validation:{minLength:1,maxLength:20}});
},options);
for(const type of ['boolean','short-string'] as const)authIntegration(['followup_positive'],`followup-finite-${type}`,spec=>{
 const r=spec.resources.find(r=>r.kind==='business')!;
 r.fields=r.fields.filter(f=>f.name!=='body');
 r.fields.push({name:'active',type:type==='boolean'?'boolean':'string',required:true,unique:true,...(type==='short-string'?{validation:{minLength:1,maxLength:1}}:{})});
 r.operations=r.operations.filter(o=>o.operation==='list');r.operations[0]!.outputFields=['id','title','active'];
 r.permissions=r.permissions.filter(p=>p.operation==='list');
 r.filters=[{field:'active',operators:['eq']}];r.sorts=['title','active'];
},options);
authIntegration(['followup_positive'],'followup-finite-writes',spec=>{
 const r=spec.resources.find(r=>r.kind==='business')!;
 r.fields=r.fields.filter(f=>f.name!=='body');
 r.fields.push({name:'active',type:'boolean',required:true,unique:true});
 r.fields.push({name:'code',type:'string',required:true,unique:true,validation:{minLength:1,maxLength:1}});
 for(const op of r.operations){if(op.operation==='create'||op.operation==='update')op.inputFields=['title','active','code'];if(op.operation!=='delete')op.outputFields=['id','title','active','code'];}
 r.permissions.find(p=>p.operation==='update')!.adminOverride=['admin'];
 r.checks=[{id:'max-owned-records',limit:1}];
},options);
