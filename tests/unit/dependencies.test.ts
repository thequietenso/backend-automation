import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkDependencies } from '../../src/dependencies/check.js';
import { fetchMetadata } from '../../src/dependencies/registry.js';
import { resolveDependencies, candidateRecipe } from '../../src/dependencies/resolve.js';
import { dependencyReport } from '../../src/dependencies/report.js';
import type { DependencyRequest, RegistryEvidence } from '../../src/contracts/dependencies.js';
import { validateSpec } from '../../src/spec/validate.js';
import { digestSpec } from '../../src/spec/render.js';
import { approveSpec, assertApprovalScope } from '../../src/spec/approval.js';

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/specs/notes.json', import.meta.url), 'utf8'));
// SYNTHETIC registry fixtures; these are not live release evidence.
const request = (): DependencyRequest => ({ spec: validateSpec({ ...fixture,
  dependencySelection: { strategy:'recipe-compatible', allowUpgrade:false,
    recipeId: candidateRecipe.id, packages: Object.entries(candidateRecipe.packages).map(([name,version]) => ({name,version})) } }) });
const evidence = (): RegistryEvidence[] => Object.entries(candidateRecipe.packages).map(([name,version]) => ({
  packageName:name, status:'available', source:`https://registry.npmjs.org/${encodeURIComponent(name)}`,
  fetchedAt:new Date().toISOString(), distTags:{ latest:version }, versions:[{
    version, engines:{node:'>=22'}, peerDependencies:{}, optionalPeers:[], dependencies:{}, deprecated:false,
  }],
}));
const change = (ev: RegistryEvidence[], name: string) => ev.find(e => e.packageName === name)!;
afterEach(() => vi.unstubAllGlobals());

describe('dependency decisions (synthetic fixtures)', () => {
  it('latest_tag_prerelease_is_not_stable', () => {
    const ev = evidence(); const prisma = change(ev,'prisma');
    prisma.distTags.latest = '8.0.0-rc.1';
    prisma.versions.push({...prisma.versions[0]!, version:'8.0.0-rc.1'});
    const decision = resolveDependencies(request(), ev);
    expect(decision.metadataCompatible).toBe(true);
    expect(decision.packages.find(p => p.name === 'prisma')).toMatchObject({version:candidateRecipe.packages.prisma, prerelease:false});
    expect(decision.observations.join(' ')).toContain('8.0.0-rc.1');
  });
  it('requires_matching_recipe', () => {
    const req = request(); req.spec.dependencySelection.recipeId = 'unknown-recipe';
    expect(resolveDependencies(req,evidence())).toMatchObject({status:'blocked',metadataCompatible:false});
    const mismatch = request(); mismatch.spec.dependencySelection.packages[0]!.version = '99.0.0';
    expect(resolveDependencies(mismatch,evidence()).reasons.join(' ')).toContain('recipe');
  });
  it('rejects_engine_and_peer_conflicts', () => {
    const ev = evidence(); change(ev,'prisma').versions[0]!.engines.node = '>=99';
    change(ev,'@nestjs/core').versions[0]!.peerDependencies['@nestjs/common'] = '^99.0.0';
    const result = resolveDependencies(request(),ev);
    expect(result.metadataCompatible).toBe(false);
    expect(result.reasons.join(' ')).toMatch(/engine/); expect(result.reasons.join(' ')).toMatch(/peer/);
  });
  it('offline_is_unavailable', () => {
    expect(resolveDependencies({...request(),offline:true},evidence())).toMatchObject({status:'unavailable',metadataCompatible:false});
    expect(resolveDependencies(request(),[]).status).toBe('unavailable');
  });
  it('existing_major_upgrade_requires_approval', () => {
    const req = request(); req.spec.mode = 'inspect-and-complete';
    req.existing = [{name:'@nestjs/core',version:'11.0.0',source:'lock',evidence:{path:'package-lock.json',digest:'a'.repeat(64)}}];
    expect(resolveDependencies(req,evidence()).reasons.join(' ')).toContain('dependency-upgrade');
    req.spec.dependencySelection.allowUpgrade = true;
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
    req.upgradeApproval = approveSpec(req.spec,'implement');
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
    req.upgradeApproval = approveSpec(req.spec,'dependency-upgrade');
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(true);
    req.spec.revision++;
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
  });
  it('dependency_selection_change_invalidates_spec_digest', () => {
    const req = request(); const receipt = approveSpec(req.spec,'implement'); const digest = digestSpec(req.spec);
    req.spec.dependencySelection.packages[0]!.version = '99.0.0';
    expect(digestSpec(req.spec)).not.toBe(digest);
    expect(() => assertApprovalScope(req.spec,receipt,'implement')).toThrow(/stale/);
  });
  it('recipe_identity_change_invalidates_approval', () => {
    const req = request(); const receipt = approveSpec(req.spec,'implement');
    req.spec.dependencySelection.recipeId = 'different-recipe';
    expect(() => assertApprovalScope(req.spec,receipt,'implement')).toThrow(/stale/);
  });
  it('does_not_promote_metadata_to_integration_support', () => {
    const result = resolveDependencies(request(),evidence());
    expect(result).toMatchObject({status:'blocked',metadataCompatible:true,integrationStatus:'pending',recipeId:candidateRecipe.id});
    expect(result.reasons.join(' ')).toContain('integration');
    expect(JSON.parse(dependencyReport(result))).toEqual(result);
    expect(result.officialSources.length).toBeGreaterThan(3);
  });
  it('rejects_incomplete_extra_duplicate_and_prerelease_selections', () => {
    for (const kind of ['missing','extra','duplicate','prerelease']) {
      const req = request(); const pkgs = req.spec.dependencySelection.packages;
      if(kind === 'missing') pkgs.pop();
      if(kind === 'extra') pkgs.push({name:'unknown',version:'1.0.0'});
      if(kind === 'duplicate') pkgs.push({...pkgs[0]!});
      if(kind === 'prerelease') pkgs[0]!.version = '12.0.0-rc.1';
      expect(resolveDependencies(req,evidence()).metadataCompatible,kind).toBe(false);
    }
  });
  it('rejects_broad_runtime_overlap_and_unsupported_major', () => {
    for (const node of ['^20.0.0','^28.0.0','>=26.0.0','^26.0.0-rc.1']) {
      const req = request(); req.spec.runtime.node = node;
      expect(resolveDependencies(req,evidence()).metadataCompatible,node).toBe(false);
    }
    const ev = evidence(); change(ev,'prisma').versions[0]!.engines.node = '>=26.1.0';
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(false);
  });
  it('checks_required_and_present_optional_peers_and_npm_engines', () => {
    const ev = evidence(); const core = change(ev,'@nestjs/core').versions[0]!;
    core.peerDependencies.missing = '^1';
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(false);
    core.optionalPeers = ['missing'];
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(true);
    core.peerDependencies.pg = '^99'; core.optionalPeers.push('pg');
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(false);
    delete core.peerDependencies.pg; core.engines.npm = '>=99';
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(false);
  });
  it.each([
    { label:'incompatible lock', locks:['11.2.10'], manifests:['^11.0.0'], compatible:false },
    { label:'compatible lock and manifest', locks:['12.5.1'], manifests:['^12.0.0'], compatible:true },
    { label:'compatible lock only', locks:['12.5.1'], manifests:[], compatible:true },
    { label:'unresolved manifest range', locks:[], manifests:['^12.0.0'], compatible:false },
    { label:'unresolved exact manifest', locks:[], manifests:['12.5.1'], compatible:false },
    { label:'conflicting locks within peer range', locks:['12.5.1','12.5.2'], manifests:[], compatible:false },
    { label:'duplicate consistent locks', locks:['12.5.1','12.5.1'], manifests:['^12.0.0'], compatible:true },
    { label:'invalid lock', locks:['not-a-version'], manifests:[], compatible:false },
    { label:'range is not an exact lock', locks:['^12.0.0'], manifests:[], compatible:false },
    { label:'conflicting manifest', locks:['12.5.1'], manifests:['^11.0.0'], compatible:false },
    { label:'invalid manifest', locks:['12.5.1'], manifests:['not-a-range'], compatible:false },
  ])('checks_retained_optional_peers: $label', ({locks,manifests,compatible}) => {
    const req = request(); req.spec.mode = 'inspect-and-complete';
    req.spec.dependencySelection.allowUpgrade = true;
    req.upgradeApproval = approveSpec(req.spec,'dependency-upgrade');
    req.existing = [
      ...locks.map(version => ({name:'@nestjs/microservices',version,source:'lock' as const,
        evidence:{path:'package-lock.json',digest:'a'.repeat(64)}})),
      ...manifests.map(version => ({name:'@nestjs/microservices',version,source:'manifest' as const,
        evidence:{path:'package.json',digest:'b'.repeat(64)}})),
    ];
    const before = JSON.stringify(req);
    const ev = evidence(); const core = change(ev,'@nestjs/core').versions[0]!;
    core.peerDependencies['@nestjs/microservices'] = '^12.0.0';
    core.optionalPeers = ['@nestjs/microservices'];
    const result = resolveDependencies(req,ev);
    expect(result).toMatchObject({metadataCompatible:compatible,status:'blocked',integrationStatus:'pending'});
    if (!compatible) expect(result.reasons.join(' ')).toMatch(/peer.*@nestjs\/microservices/);
    else expect(result.reasons).toEqual(['Metadata-compatible candidate only; integration-tested recipe support is pending']);
    expect(result.packages.some(p => p.name === '@nestjs/microservices')).toBe(false);
    expect(JSON.stringify(req)).toBe(before); // Approval cannot silently upgrade retained peers.
    core.optionalPeers = [];
    expect(resolveDependencies(req,ev).metadataCompatible).toBe(compatible);
  });
  it('does_not_treat_object_prototype_names_as_selected_packages', () => {
    const ev = evidence();
    change(ev,'@nestjs/core').versions[0]!.peerDependencies.constructor = '^1';
    expect(resolveDependencies(request(),ev).metadataCompatible).toBe(false);
  });
  it('checks_selected_internal_dependency_constraints', () => {
    const ev = evidence(); change(ev,'@prisma/adapter-pg').versions[0]!.dependencies.pg = '^99';
    expect(resolveDependencies(request(),ev).reasons.join(' ')).toContain('dependency');
  });
  it('retains_manifest_and_lock_constraints_without_treating_ranges_as_locked_versions', () => {
    const req = request(); req.spec.mode = 'inspect-and-complete';
    req.existing = [{name:'pg',version:'^8.0.0',source:'manifest',evidence:{path:'package.json',digest:'b'.repeat(64)}},
      {name:'pg',version:candidateRecipe.packages.pg!,source:'lock',evidence:{path:'package-lock.json',digest:'c'.repeat(64)}}];
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(true);
    req.existing[1]!.version = '8.0.0';
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
    req.existing = [req.existing[0]!];
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
    req.existing = [];
    expect(resolveDependencies(req,evidence()).metadataCompatible).toBe(false);
  });
  it('rejects_stale_missing_duplicate_malformed_or_deprecated_metadata', () => {
    for(const kind of ['stale','missing','duplicate','malformed','deprecated','wrong-source','future']) {
      const ev = evidence(); const first = ev[0]!;
      if(kind === 'stale') first.fetchedAt = '2020-01-01T00:00:00Z';
      if(kind === 'future') first.fetchedAt = '2099-01-01T00:00:00Z';
      if(kind === 'missing') first.versions = [];
      if(kind === 'duplicate') ev.push(first);
      if(kind === 'malformed') first.versions[0]!.engines.node = 'banana';
      if(kind === 'deprecated') first.versions[0]!.deprecated = true;
      if(kind === 'wrong-source') first.source = 'https://example.com/';
      expect(resolveDependencies(request(),ev).metadataCompatible,kind).toBe(false);
    }
  });
  it('reports_new_stable_majors_without_selecting_them', () => {
    const ev = evidence(); const ts = change(ev,'typescript');
    ts.versions.push({...ts.versions[0]!,version:'99.0.0'}); ts.distTags.latest = '99.0.0';
    const result = resolveDependencies(request(),ev);
    expect(result.metadataCompatible).toBe(true);
    expect(result.observations.join(' ')).toContain('99.0.0');
    expect(result.packages.find(p=>p.name === 'typescript')!.version).toBe(candidateRecipe.packages.typescript);
  });
});

describe('registry client (synthetic transport fixtures)', () => {
  it('validates_names_before_network_and_sanitizes_metadata', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      calls++; expect(url).toBe('https://registry.npmjs.org/%40nestjs%2Fcore'); expect(options.redirect).toBe('error');
      return new Response(JSON.stringify({name:'@nestjs/core','dist-tags':{latest:'1.0.0'},versions:{'1.0.0':{
        name:'@nestjs/core',version:'1.0.0',engines:{node:'>=22'},peerDependencies:{pg:'^8'},
        peerDependenciesMeta:{pg:{optional:true}},scripts:{install:'synthetic-private-value'},
        maintainers:[{email:'synthetic-private-value'}],dist:{tarball:'synthetic-private-value'},
      }}}));
    });
    await expect(fetchMetadata('https://invalid/private')).rejects.toThrow(/package/);
    expect(calls).toBe(0);
    const result = await fetchMetadata('@nestjs/core');
    expect(result).toMatchObject({status:'available',versions:[{version:'1.0.0',optionalPeers:['pg']}]});
    expect(JSON.stringify(result)).not.toContain('synthetic-private-value');
    expect(Number.isFinite(Date.parse(result.fetchedAt))).toBe(true);
  });
  it('retains bounded safe stage/status/byte diagnostics for each failure class', async () => {
    for (const kind of ['request','http','body','deadline','size','json','shape','identity'] as const) {
      vi.stubGlobal('fetch', async () => {
        if(kind==='request') throw new Error('PRIVATE_URL_secret');
        if(kind==='deadline') throw new DOMException('PRIVATE_URL_secret','TimeoutError');
        if(kind==='http') return new Response('PRIVATE_URL_secret',{status:503});
        if(kind==='body') return new Response(new ReadableStream({start(c){c.error(new Error('PRIVATE_URL_secret'));}}));
        if(kind==='size') return new Response(' '.repeat(65*1024*1024));
        if(kind==='json') return new Response('PRIVATE_URL_secret');
        if(kind==='shape') return new Response('{}');
        return new Response(JSON.stringify({name:'other','dist-tags':{},versions:{}}));
      });
      const result=await fetchMetadata('prisma');
      expect(result).toMatchObject({status:'unavailable',diagnostic:{failure:kind,bytes:expect.any(Number),elapsedMs:expect.any(Number),stage:expect.any(String)}});
      expect(JSON.stringify(result)).not.toContain('PRIVATE_URL_secret');
    }
  });
  it('classifies a deadline during body consumption with status and bytes, never exception text', async () => {
    vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(7));setTimeout(()=>c.error(new DOMException('PRIVATE_BODY_ERROR','TimeoutError')),5);}})));
    const result=await fetchMetadata('prisma');
    expect(result).toMatchObject({status:'unavailable',diagnostic:{stage:'body',failure:'deadline',httpStatus:200,bytes:7}});
    expect(result.diagnostic).not.toHaveProperty('deadlineKind'); // Transport error, not an expired tool timer.
    expect(JSON.stringify(result)).not.toContain('PRIVATE_BODY_ERROR');
  });
  it('accepts_bounded_large_packuments_seen_for_prisma_client', async () => {
    const body = JSON.stringify({name:'prisma','dist-tags':{latest:'1.0.0'},versions:{'1.0.0':{version:'1.0.0'}}});
    vi.stubGlobal('fetch', async () => new Response(' '.repeat(34*1024*1024) + body));
    expect((await fetchMetadata('prisma')).status).toBe('available');
  });
  it('uses_a_bounded_timeout_and_fails_closed_on_abort', async () => {
    let signal:AbortSignal|undefined;
    vi.stubGlobal('fetch', async (_url:string, options:RequestInit) => {
      signal=options.signal!;
      expect(signal).toBeInstanceOf(AbortSignal);
      throw new DOMException('synthetic-private-value','TimeoutError');
    });
    expect((await fetchMetadata('prisma')).status).toBe('unavailable');
    expect(signal!.aborted).toBe(true);
  });
  it('malformed_selected_metadata_cannot_be_promoted_to_available_selection', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({name:'prisma','dist-tags':{latest:'1.0.0'},
      versions:{'1.0.0':{version:'1.0.0',engines:{node:26}}}})));
    expect((await fetchMetadata('prisma')).versions).toEqual([]);
  });
  it.each(['network','http','json','shape','size'])('fails_closed_without_echoing_payloads: %s', async kind => {
    vi.stubGlobal('fetch', async () => {
      if(kind === 'network') throw new Error('synthetic-private-value');
      if(kind === 'http') return new Response('synthetic-private-value',{status:503});
      if(kind === 'json') return new Response('synthetic-private-value');
      if(kind === 'size') return new Response(' '.repeat(65*1024*1024) + JSON.stringify({
        name:'prisma','dist-tags':{latest:'1.0.0'},versions:{'1.0.0':{version:'1.0.0'}},
      }));
      return new Response(JSON.stringify({name:'other',versions:{}}));
    });
    const result = await fetchMetadata('prisma');
    expect(result.status).toBe('unavailable'); expect(JSON.stringify(result)).not.toContain('synthetic-private-value');
  });
});

describe('dependency check orchestration', () => {
  it('offline_and_unknown_recipe_never_issue_GETs', async () => {
    const get = vi.fn(async () => { throw new Error('Network must not run'); });
    vi.stubGlobal('fetch', get);
    expect((await checkDependencies(request().spec,true)).status).toBe('unavailable');
    const req = request(); req.spec.dependencySelection.recipeId = 'unknown-recipe';
    expect((await checkDependencies(req.spec,false)).status).toBe('blocked');
    expect(get).not.toHaveBeenCalled();
  });
  it('uses_static_manifest_and_lock_inventory_to_guard_existing_projects', async () => {
    const req = request(); req.spec.mode = 'inspect-and-complete';
    req.spec.targetRoot = new URL('../../fixtures/projects/inventory',import.meta.url).pathname;
    const ev = evidence();
    vi.stubGlobal('fetch', async (url:string) => {
      const e = ev.find(e => e.source === url)!;
      return new Response(JSON.stringify({name:e.packageName,'dist-tags':e.distTags,
        versions:Object.fromEntries(e.versions.map(m => [m.version,m]))}));
    });
    const result = await checkDependencies(req.spec,false);
    expect(result.metadataCompatible).toBe(false);
    expect(result.reasons.join(' ')).toContain('dependency-upgrade');
    req.spec.dependencySelection.allowUpgrade = true;
    expect(await checkDependencies(req.spec,false,approveSpec(req.spec,'dependency-upgrade')))
      .toMatchObject({metadataCompatible:true,status:'blocked',integrationStatus:'pending'});
  });
  it('serializes full response lifetimes without retries or weaker packuments', async () => {
    let active=0,maximum=0,calls=0;
    const ev=evidence();
    vi.stubGlobal('fetch', async (url:string) => {
      calls++; active++; maximum=Math.max(maximum,active);
      const e=ev.find(e=>e.source===url)!;
      const bytes=new TextEncoder().encode(JSON.stringify({name:e.packageName,'dist-tags':e.distTags,versions:Object.fromEntries(e.versions.map(m=>[m.version,m]))}));
      return new Response(new ReadableStream({async start(c){await new Promise(r=>setTimeout(r,5));c.enqueue(bytes);active--;c.close();}}));
    });
    const result=await checkDependencies(request().spec,false);
    expect(result.metadataCompatible).toBe(true);
    expect(calls).toBe(ev.length);
    expect(maximum).toBe(1);
  });
  it('checks_the_whole_set_using_read_only_GETs', async () => {
    const ev = evidence();
    vi.stubGlobal('fetch', async (url:string) => {
      const e = ev.find(e => e.source === url)!;
      return new Response(JSON.stringify({name:e.packageName,'dist-tags':e.distTags,
        versions:Object.fromEntries(e.versions.map(m => [m.version,m]))}));
    });
    expect(await checkDependencies(request().spec,false)).toMatchObject({metadataCompatible:true,status:'blocked'});
  });
});

describe('dependency CLI', () => {
  const cli = new URL('../../dist/cli.js',import.meta.url).pathname;
  const path = new URL('../../fixtures/specs/notes.json',import.meta.url).pathname;
  it('offline_command_returns_structured_unavailable_without_refresh', () => {
    const result = spawnSync(process.execPath,[cli,'dependencies','check','--spec',path,'--offline'],{encoding:'utf8',timeout:5000});
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({status:'unavailable',metadataCompatible:false});
  });
  it('rejects_unknown_duplicate_and_execution_options', () => {
    for(const options of [['--install'],['--spec',path],['--offline','--offline']]) {
      const result = spawnSync(process.execPath,[cli,'dependencies','check','--spec',path,...options],{encoding:'utf8'});
      expect(result.status).toBe(1); expect(result.stdout).toBe('');
    }
  });
});
