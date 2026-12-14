import { validateSpec } from '../spec/validate.js';
import { renderSpec } from '../spec/render.js';
import { approveSpec } from '../spec/approval.js';
import { planCreate } from '../generation/plan.js';
import { applyChangeSet } from '../generation/apply.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { options, readJson, approveReview } from './io.js';
export async function createCommand(args: string[]): Promise<void> {
  const flags=options(args,{spec:'string',plan:'boolean'});
  const spec=validateSpec(await readJson(flags.spec as string));
  const plan=await planCreate(spec,postgresStableRecipe);
  process.stdout.write(renderSpec(spec));
  if(flags.plan) { console.log(JSON.stringify(plan,null,2));return; }
  await approveReview('Implement exact creation; trust local target for safe file writes only (no execution or database approval)',plan);
  const result=await applyChangeSet(plan,approveSpec(spec,'implement'),{
    canonicalApprovedRoot:spec.targetRoot,trustApproval:true,isolationApproval:false,
    baselineInputDigests:plan.expectedInputDigests,allowedOperations:['read','create'],environmentClassification:spec.database.environment});
  console.log(JSON.stringify(result));
}
