import assert from 'node:assert/strict';
import { readFileSync,readdirSync } from 'node:fs';
import { createHash,randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';
import { passwordHash } from '../src/account-security.js';

const sqlite=new DatabaseSync(':memory:');
const migrations=new URL('../migrations/',import.meta.url);
for(const name of readdirSync(migrations).filter(name=>name.endsWith('.sql')).sort())
  sqlite.exec(readFileSync(new URL(name,migrations),'utf8'));
function prepare(sql,args=[]) {
  return {
    bind:(...next)=>prepare(sql,next),first:async()=>sqlite.prepare(sql).get(...args)??null,
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}}),
  };
}
const db={prepare};
const origin='https://pulse.jeffmyall6.workers.dev';
const putCompany=sqlite.prepare('INSERT INTO companies(id,name,seat_limit) VALUES(?,?,?)');
putCompany.run('pilot-one','Pilot one',10);
putCompany.run('pilot-two','Pilot two',10);
putCompany.run('pulse-admin','Reserved platform ID',10);
const putUser=sqlite.prepare('INSERT INTO users(id,name,email,password_hash,salt,role,company_id,username,disabled_at) VALUES(?,?,?,?,?,?,?,?,?)');
const password='synthetic-local-password',salt='synthetic-local-salt',hash=await passwordHash(password,salt);
const fixture=(id,company,disabled=null)=>putUser.run(id,id,id+'@example.invalid',hash,salt,'admin',company,id,disabled);
fixture('active-one','pilot-one');
fixture('other-company','pilot-two');
fixture('inactive','pilot-one','2026-01-01');
fixture('platform-owner','pulse-admin');
const codes=new Map();
let calls=0;
const service={async fetch(request){
  calls++;
  assert.equal(request.url,'https://identity.pulse.internal/redeem');
  assert.equal(request.method,'POST');
  assert.equal(request.headers.get('Cookie'),null);
  const {code,verifier}=await request.json();
  const record=codes.get(code);
  if(!record||record.challenge!==createHash('sha256').update(verifier).digest('base64url'))
    return Response.json({error:'not redeemable'},{status:404});
  codes.delete(code);
  return Response.json(record.response);
}};
const env={PULSE_DB:db,REYLEX_ID:service};
const fetcher=(path,init={},runtime=env)=>worker.fetch(new Request(origin+path,init),runtime,{});
const status=await fetcher('/api/reylex/status',{}, {PULSE_DB:db});
assert.deepEqual(await status.json(),{enabled:false});
assert.deepEqual(await (await fetcher('/api/reylex/status')).json(),{enabled:true});
assert.deepEqual(await (await worker.fetch(new Request('https://other.fixture.invalid/api/reylex/status'),env,{})).json(),{enabled:false});
assert.equal((await fetcher('/api/reylex/start',{}, {PULSE_DB:db})).headers.get('Location'),'/?reylex=unavailable');
assert.equal((await fetcher('/api/reylex/callback',{method:'POST'})).status,404);
assert.equal((await fetcher('/api/reylex/redeem')).status,404);

async function start(result) {
  const flow=await fetcher('/api/reylex/start');
  assert.equal(flow.status,303);
  assert.equal(flow.headers.get('Cache-Control'),'no-store');
  assert.equal(flow.headers.get('Referrer-Policy'),'no-referrer');
  const login=new URL(flow.headers.get('Location'));
  assert.equal(login.origin,'https://reylex-id.jeffmyall6.workers.dev');
  assert.equal(login.pathname,'/identity/launch');
  assert.deepEqual([...login.searchParams.keys()],['product','challenge']);
  assert.equal(login.searchParams.get('product'),'pulse');
  const set=flow.headers.getSetCookie()[0];
  assert.match(set,/^__Host-pulse_reylex=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  const cookie=set.split(';')[0];
  const challenge=createHash('sha256').update(cookie.split('=')[1]).digest('base64url');
  assert.equal(login.searchParams.get('challenge'),challenge);
  const code=randomBytes(32).toString('base64url');
  codes.set(code,{challenge,response:result});
  return {code,cookie};
}
const getSessionCount=()=>Number(sqlite.prepare('SELECT count(*) AS c FROM sessions').get().c);
const callback=(code,cookie)=>fetcher('/api/reylex/callback?code='+code,{headers:cookie?{Cookie:cookie}:{}});
async function rejected(response) {
  assert.equal(response.status,303);
  assert.equal(response.headers.get('Location'),'/?reylex=unavailable');
  const all=response.headers.getSetCookie();
  assert.equal(all.length,1);
  assert.match(all[0],/^__Host-pulse_reylex=; Max-Age=0;/);
}

const good=await start({company_id:'pilot-one',user_id:'active-one'});
await rejected(await callback(good.code,''));
assert.equal(calls,0);
await rejected(await callback(good.code,good.cookie+'; '+good.cookie));
assert.equal(calls,0);
await rejected(await callback(good.code+'&code='+good.code,good.cookie));
assert.equal(calls,0);
const other=await start({company_id:'pilot-one',user_id:'active-one'});
await rejected(await callback(good.code,other.cookie));
assert.equal(calls,1);
assert.equal(getSessionCount(),0);
const success=await callback(good.code,good.cookie);
assert.equal(success.status,303);
assert.equal(success.headers.get('Location'),'/');
const native=success.headers.getSetCookie().find(s=>s.startsWith('pulse_session='));
assert.match(native,/^pulse_session=[^;]+; Max-Age=1800; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
assert(success.headers.getSetCookie().some(c=>/^__Host-pulse_reylex=; Max-Age=0;/.test(c)));
const now=Date.now();
const row=sqlite.prepare('SELECT user_id,expires_at FROM sessions').get();
assert.equal(row.user_id,'active-one');
assert(row.expires_at>=now+1795000&&row.expires_at<=now+1800000);
let profile=await fetcher('/api/me',{headers:{Cookie:native.split(';')[0]}});
assert.equal((await profile.json()).user.company_id,'pilot-one');
await rejected(await callback(good.code,good.cookie));
for(const match of [
 {company_id:'pilot-one',user_id:'other-company'},
 {company_id:'pilot-one',user_id:'inactive'},
 {company_id:'pilot-missing',user_id:'no-user'},
 {company_id:'pulse-admin',user_id:'platform-owner'},
 null,
]){
  const no=await start(match);
  await rejected(await callback(no.code,no.cookie));
}
assert.equal(getSessionCount(),1);

// An SSO customer cookie cannot become the standalone platform operator.
const platform=await fetcher('/api/platform-admin/companies',{headers:{Cookie:native.split(';')[0]}});
assert([401,503].includes(platform.status)); // no platform operator was configured
const local=await fetcher('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({company_id:'pilot-two',username:'other-company',password})},{PULSE_DB:db});
assert.equal(local.status,200);
assert.match(local.headers.get('Set-Cookie'),/Max-Age=604800/);
const localUser=await fetcher('/api/me',{headers:{Cookie:local.headers.get('Set-Cookie').split(';')[0]}});
assert.equal((await localUser.json()).user.id,'other-company');
console.log('PASS REYLEX ID pilot: bound transport, private PKCE verifiers, exact tenant and native account selection, replay protection, active users only, 30-minute session; standalone local auth unchanged');
