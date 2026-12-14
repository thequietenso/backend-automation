import {fileURLToPath} from 'node:url';
// Legacy repair fixture only: use the public install's config boundary, with no
// retries and a 30s per-request network cap inside the unchanged 180s child cap.
export function repairNpmArguments(npm:string,args:string[]):string[]{
  return [npm,'--userconfig=/dev/null',`--globalconfig=${fileURLToPath(new URL('../../templates/npm-global.ini',import.meta.url))}`,
    '--fetch-retries=0','--fetch-timeout=30000',...args];
}
