import type { BackendSpec } from '../contracts/spec.js';
import type { ChangeSet, Recipe } from '../contracts/recipe.js';
import { postgresStableRecipe } from '../recipes/postgres-stable/index.js';
import { inspectCreateTarget } from './target.js';
import { canonicalJson } from '../spec/render.js';

/** Read-only planning: the existing canonical target must be empty except a regular .env,
 * or carry an exact, intact checkpoint from this plan. Never installs/runs target code. */
export async function planCreate(spec: BackendSpec, recipe: Recipe): Promise<ChangeSet> {
  if (recipe.id !== postgresStableRecipe.id) throw new Error('Unsupported create recipe');
  const plan = await postgresStableRecipe.prepare(spec);
  if (canonicalJson(await recipe.prepare(spec)) !== canonicalJson(plan)) throw new Error('Recipe intent differs from registered plan');
  await inspectCreateTarget(plan);
  return plan;
}
