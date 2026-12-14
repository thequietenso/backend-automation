// Tool-owned acceptance executable. Does not read target test scripts or .env files.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { randomUUID, createHmac } from 'node:crypto';
import { validateSpec } from '../spec/validate.js';
import type { BackendSpec } from '../contracts/spec.js';
import { resourceContract } from './resource-contract.js';

async function check(spec:BackendSpec, criterion:string):Promise<void>{
  let app:any,db:any;
  const password='Scoped-acceptance-password-789!';
  const credentials=[password,'Changed-scoped-password-987!',...Object.values(spec.environment).map(name=>process.env[name]!).filter(Boolean)];
  const logs:Buffer[]=[];let logBytes=0;
  const stdout=process.stdout.write,stderr=process.stderr.write;
  const capture=((chunk:string|Uint8Array,encodingOrCallback?:BufferEncoding|((error?:Error|null)=>void),callback?:(error?:Error|null)=>void)=>{
    const bytes=typeof chunk==='string'?Buffer.from(chunk,typeof encodingOrCallback==='string'?encodingOrCallback:'utf8'):Buffer.from(chunk);
    logBytes+=bytes.length;if(logBytes<=256*1024)logs.push(bytes);
    const done=typeof encodingOrCallback==='function'?encodingOrCallback:callback;if(done)queueMicrotask(()=>done());
    return true;
  }) as typeof process.stdout.write;
  // Application logs are checked BEFORE redaction and never forwarded raw. Only tool-owned
  // summaries go to the runner; logger:false alone is not a response/log privacy boundary.
  process.stdout.write=capture;process.stderr.write=capture;
  // Capture before loading ANY target/dependency module: module evaluation is startup too.
  const summaries:string[]=[];
  const report=(line:string)=>{summaries.push(line);};
  try{
    const require=createRequire(join(spec.targetRoot,'package.json'));
    require('reflect-metadata');
    const {NestFactory}=require('@nestjs/core');
    const {PrismaPg}=require('@prisma/adapter-pg');
    const argon2=require('argon2'); // native production Argon2, never an injected hash implementation
    const load=(file:string)=>import(pathToFileURL(join(spec.targetRoot,'dist',file)).href);
    const {PrismaClient}=await load('generated/prisma/client.js');
    const {AppModule}=await load('app.module.js');
    const {configureApplication}=await load('configure-app.js');
    db=new PrismaClient({adapter:new PrismaPg({connectionString:process.env[spec.environment.databaseUrl]})});
    app=await NestFactory.create(AppModule,{abortOnError:false,logger:false});
    configureApplication(app);await app.listen(0,'127.0.0.1');
    const base=`${await app.getUrl()}/${spec.api.prefix}/${spec.api.version}/`;
    const call=(path:string,body?:unknown,token?:string,method=body===undefined?'GET':'POST')=>fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const account=async()=>{
      const email=`${randomUUID()}@scoped.invalid`;
      const registered=await call('auth/register',{email,password});assert.equal(registered.status,201);
      const user=await registered.json() as any;
      assert.deepEqual(Object.keys(user).sort(),['email','id','role']);assert.equal(user.role,spec.auth.registrationRole);
      const login=await call('auth/login',{email,password});assert.equal(login.status,200);
      const session=await login.json() as any;
      assert.deepEqual(Object.keys(session).sort(),['accessToken','expiresIn','refreshToken']);
      credentials.push(session.accessToken,session.refreshToken);
      return {user,email,...session};
    };
    const history=await db.$queryRawUnsafe('SELECT count(*)::int AS count FROM "_prisma_migrations"');
    assert.equal(history[0].count,1);
    if(criterion==='auth-session'){
      const sentinel='CRED76291';credentials.push(sentinel);
      for(const route of ['login','register','refresh','change-password']){
        for(const body of [sentinel+'{"password":"invalid"}',`{"refreshToken":"${sentinel}"`]){
          const response=await fetch(base+'auth/'+route,{method:'POST',headers:{'content-type':'application/json'},body});
          assert.equal(response.status,400);assert.equal((await response.text()).includes(sentinel),false);
        }
      }
      const a=await account();
      assert.deepEqual(await (await call('auth/me',undefined,a.accessToken)).json(),a.user);
      assert.equal((await call('auth/login',{email:a.email,password:'wrong-password'})).status,401);
      const row=await db.user.findUniqueOrThrow({where:{id:a.user.id}});
      credentials.push(row.passwordHash);
      // Verify the stored native PHC result, not target policy metadata that could lie.
      const phc=/^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(row.passwordHash);
      assert.ok(phc);
      assert.deepEqual(phc.slice(1,4).map(Number),[spec.auth.passwordPolicy.memoryKiB,spec.auth.passwordPolicy.iterations,spec.auth.passwordPolicy.parallelism]);
      assert.equal(Buffer.from(phc[4]!,'base64').length,16);
      assert.equal(Buffer.from(phc[5]!,'base64').length,32);
      assert.equal(await argon2.verify(row.passwordHash,password),true);
      const session=await db.session.findFirstOrThrow({where:{userId:a.user.id}});
      credentials.push(session.tokenHash);
      assert.notEqual(session.tokenHash,a.refreshToken);assert.match(session.tokenHash,/^[a-f0-9]{64}$/);
      assert.ok(Math.abs(session.expiresAt.getTime()-Date.now()-spec.auth.refreshToken.lifetimeSeconds*1000)<15000);
      const claims=JSON.parse(Buffer.from(a.accessToken.split('.')[1],'base64url').toString());
      assert.equal(claims.exp-claims.iat,spec.auth.accessToken.lifetimeSeconds);
      assert.equal(claims.iss,spec.auth.accessToken.issuer);assert.equal(claims.aud,spec.auth.accessToken.audience);
      const sign=(changes:Record<string,unknown>,secret=process.env[spec.environment.accessTokenSecret]!,alg='HS256')=>{
        const head=Buffer.from(JSON.stringify({alg,typ:'JWT'})).toString('base64url');
        const body=Buffer.from(JSON.stringify({...claims,...changes})).toString('base64url');
        return `${head}.${body}.${createHmac(alg==='HS384'?'sha384':'sha256',secret).update(`${head}.${body}`).digest('base64url')}`;
      };
      for(const token of [undefined,'invalid',a.accessToken+'x',a.refreshToken,sign({exp:1}),sign({iss:'wrong'}),sign({aud:'wrong'}),sign({},'wrong-key'),sign({},undefined,'HS384')])
        assert.equal((await call('auth/me',undefined,token)).status,401);
      assert.equal((await call('auth/register',{email:`${randomUUID()}@scoped.invalid`,password,role:'admin'})).status,400);
      const rotated=await call('auth/refresh',{refreshToken:a.refreshToken});assert.equal(rotated.status,200);
      const next=await rotated.json() as any;assert.notEqual(next.refreshToken,a.refreshToken);
      credentials.push(next.accessToken,next.refreshToken);
      assert.equal((await call('auth/me',undefined,a.accessToken)).status,401);
      assert.equal((await call('auth/me',undefined,next.accessToken)).status,200);
      assert.equal((await call('auth/refresh',{refreshToken:a.refreshToken})).status,401);
      assert.equal((await call('auth/me',undefined,next.accessToken)).status,401);
      assert.equal((await call('auth/refresh',{refreshToken:next.refreshToken})).status,401);
      const b=await account();
      const otherRole=spec.auth.roles.find(r=>r!==spec.auth.registrationRole);
      if(otherRole){await db.user.update({where:{id:b.user.id},data:{role:otherRole}});assert.equal((await (await call('auth/me',undefined,b.accessToken)).json() as any).role,otherRole);}
      await db.user.update({where:{id:b.user.id},data:{role:'unapproved-role'}});
      assert.equal((await call('auth/me',undefined,b.accessToken)).status,401);
      assert.equal((await call('auth/refresh',{refreshToken:b.refreshToken})).status,401);
      const c=await account();
      assert.equal((await call('auth/logout',{},c.accessToken)).status,200);
      assert.equal((await call('auth/me',undefined,c.accessToken)).status,401);
      assert.equal((await call('auth/refresh',{refreshToken:c.refreshToken})).status,401);
      const d=await account();await db.user.update({where:{id:d.user.id},data:{disabled:true}});
      assert.equal((await call('auth/me',undefined,d.accessToken)).status,401);
      assert.equal((await call('auth/login',{email:d.email,password})).status,401);
      const e=await account();
      assert.equal((await call('auth/change-password',{currentPassword:password,newPassword:'Changed-scoped-password-987!'},e.accessToken)).status,200);
      assert.equal((await call('auth/me',undefined,e.accessToken)).status,401);
      assert.equal((await call('auth/refresh',{refreshToken:e.refreshToken})).status,401);
      report('auth-session: register/login/me; native Argon2; private malformed credential parser; signature/expiry; rotation/replay/logout; live role/disabled/session/password revocation passed');
    }else if(criterion==='resource-ownership'){
      await resourceContract(spec,db,call,await account(),await account(),report);
      report('resource-ownership: declared operations/absence; real HTTP/Prisma; roles/overrides; projections; relationships; queries; invariants passed');
    }else throw new Error('Unknown criterion');
  }finally{
    try{
      try{await app?.close();}finally{await db?.$disconnect();}
      assert.ok(logBytes<=256*1024);
      const captured=Buffer.concat(logs).toString('utf8');
      for(const secret of credentials.filter(value=>typeof value==='string'&&value.length))assert.equal(captured.includes(secret),false);
      assert.equal(/\$argon2id\$|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(captured),false);
    }finally{process.stdout.write=stdout;process.stderr.write=stderr;}
  }
  // Only publish positive tool summaries after runtime AND teardown privacy checks pass.
  for(const line of summaries)stdout.call(process.stdout,line+'\n');
}
try{await check(validateSpec(JSON.parse(process.argv[2]!)),process.argv[3]!);}
catch{console.error('Scoped production acceptance failed (diagnostics withheld to protect runtime credentials)');process.exitCode=1;}
