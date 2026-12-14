import semver from 'semver';
import type { Recipe } from '../../contracts/recipe.js';
import type { BackendSpec } from '../../contracts/spec.js';
import { candidateRecipe } from '../../dependencies/recipes.js';
import { validateSpec } from '../../spec/validate.js';
import { digestSpec } from '../../spec/render.js';
import { scaffoldOperations } from './scaffold.js';
import { registerCheck } from '../../execution/manifest.js';

/** Compile-verified scaffold; full PostgreSQL/auth/CRUD integration remains pending. */
export const postgresStableRecipe: Recipe = {
  id: candidateRecipe.id,
  supports(selection) {
    return selection.strategy === 'recipe-compatible' && selection.recipeId === candidateRecipe.id
      && !selection.allowUpgrade && selection.packages.length === Object.keys(candidateRecipe.packages).length
      && new Set(selection.packages.map(p => p.name)).size === selection.packages.length
      && selection.packages.every(p => Object.hasOwn(candidateRecipe.packages, p.name) && candidateRecipe.packages[p.name] === p.version);
  },
  async prepare(input) {
    const spec = validateSpec(input);
    if (spec.mode !== 'create' || !this.supports(spec.dependencySelection)
      || !semver.subset(spec.runtime.node, candidateRecipe.node) || !semver.subset(spec.runtime.npm, candidateRecipe.npm)
      || !semver.satisfies(candidateRecipe.packages.npm!, spec.runtime.npm)) {
      throw new Error('Unsupported create recipe or runtime/dependency intent');
    }
    const operations = await scaffoldOperations(spec);
    return { sourceSpec: spec, recipeId: this.id, specDigest: digestSpec(spec), targetRoot: spec.targetRoot,
      operations, expectedInputDigests: {}, affectedPaths: operations.map(op => op.path) };
  },
  checks(spec: BackendSpec) {
    return [
      { id: 'scaffold-generate', argv: ['node_modules/prisma/build/index.js', 'generate'] },
      { id: 'scaffold-build', argv: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'] },
      { id: 'scaffold-test', argv: ['--test', 'tests/environment.test.mjs'] },
    ].map(check => registerCheck({ ...check, executable: process.execPath, workingDirectory: spec.targetRoot,
      environmentAllowlist: ['PATH'], timeoutMs: 60_000, required: true, dependencyLifecycleScripts: true },spec));
  },
};
