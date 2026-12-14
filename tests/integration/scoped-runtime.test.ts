import {authIntegration} from '../helpers/auth-integration.js';
authIntegration(['auth-session','resource-ownership','startup_logging','weak_argon2_profile'],'final-declared-runtime',undefined,{
 fixture:'fixtures/specs/projects-and-notes.json',harness:'tests/helpers/scoped-runtime.mjs',
 evidence:'.acceptance/final-fix-evidence',toolOwnedHarness:true,
});
