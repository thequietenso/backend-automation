import {authIntegration} from '../helpers/auth-integration.js';

// Real registered runtime checks, independent of live packument availability.
// Public CLI/registry acceptance remains a separate mandatory gate.
const harness={harness:'tests/helpers/scoped-runtime.mjs',evidence:'.acceptance/final-fix-evidence',toolOwnedHarness:true};
authIntegration(['auth-session','resource-ownership'],'final-notes-runtime',undefined,harness);
authIntegration(['auth-session','resource-ownership'],'final-subsets-runtime',spec=>{
 const project=spec.resources.find(r=>r.name==='Project')!;
 project.operations=project.operations.filter(o=>o.operation==='read'||o.operation==='list');project.checks=[];
 const note=spec.resources.find(r=>r.name==='Note')!;
 note.operations=note.operations.filter(o=>o.operation==='update'||o.operation==='delete');
 for(const permission of note.permissions){permission.roles=['admin'];permission.adminOverride=['admin'];}
 const tag=spec.resources.find(r=>r.name==='Tag')!;
 tag.operations.find(o=>o.operation==='create')!.outputFields=['title'];
 for(const permission of tag.permissions)permission.roles=['admin'];
},{...harness,fixture:'fixtures/specs/projects-and-notes.json'});
