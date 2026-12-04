import assert from 'node:assert/strict';
import { readFileSync,readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';
import { handleCompanyHQ } from '../src/platform-admin.js';
import { passwordHash } from '../src/account-security.js';

const sqlite=new DatabaseSync(':memory:');
const migrations=new URL('../migrations/',import.meta.url);
for(const name of readdirSync(migrations).filter(name=>name.endsWith('.sql')).sort()){
  sqlite.exec(readFileSync(new URL(name,migrations),'utf8'));
}
function prepare(sql,args=[]) {
  return {
    bind:(...next)=>prepare(sql,next),
    first:async()=>sqlite.prepare(sql).get(...args)??null,
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}}),
  };
}
const db={prepare,async batch(ops){
  sqlite.exec('BEGIN');
  try {
    const results=[];
    for(const op of ops)results.push(await op.run());
    sqlite.exec('COMMIT');
    return results;
  }catch(error){sqlite.exec('ROLLBACK');throw error;}
}};
const env={PULSE_DB:db};
const actor='owner@example.invalid';
const publicOrigin='https://pulse-public.fixture.invalid';
const password='local-fixture-initial-password';
const rootPassword='local-fixture-platform-password';
const replacement='local-fixture-replacement-password';
const fixture=(username,role='technician')=>({name:username,email:username+'@example.invalid',username,password,role});
async function call({path,method='GET',status=200,body,service=true,cookie='',as=actor,origin}){
  const headers=new Headers({'Content-Type':'application/json'});
  if(as)headers.set('X-Reylex-Actor',as);
  if(cookie)headers.set('Cookie',cookie);
  const request=new Request((origin||(service?'https://pulse.hq.internal':publicOrigin))+path,
    {method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  const response=await (service?handleCompanyHQ(request,env):worker.fetch(request,env,{}));
  const result=await response.json();
  assert.equal(response.status,status,[method,path,JSON.stringify(result)].join(' '));
  return {body:result,cookie:response.headers.get('Set-Cookie')?.split(';')[0]};
}
const pref='/api/platform-admin';
const company={id:'hq-test-company',name:'HQ test company',plan:'pilot',seat_limit:2,administrator:fixture('hq-company-admin','admin')};
await call({path:'/companies',status:403,as:''});
await call({path:'/companies',status:404,origin:'https://wrong.fixture.invalid'});
await call({path:'/login',method:'POST',status:404,body:{password}});
await call({path:'/companies?extra=yes',status:404});
await call({path:'/companies',method:'DELETE',status:404});
await call({path:pref+'/companies',method:'POST',status:503,service:false,body:company});

const created=(await call({path:'/companies',method:'POST',status:201,body:company})).body;
assert.equal(created.id,company.id);
const users='/companies/'+company.id+'/users';
const tech=(await call({path:users,method:'POST',status:201,body:fixture('hq-tech')})).body.id;
await call({path:users,method:'POST',status:409,body:fixture('hq-seat-limit')});
await call({path:'/companies/'+company.id,method:'PATCH',status:409,body:{name:company.name,seat_limit:1}});
await call({path:users+'/'+created.user_id,method:'PATCH',status:409,body:{role:'viewer',active:true}});
const livingUsers=(await call({path:users})).body.users;
assert.equal(livingUsers.length,2);
assert(livingUsers.every(u=>u.disabled_at===null&&!('password_hash' in u)&&!('salt' in u)));
const listing=(await call({path:'/companies'})).body.companies.find(c=>c.id===company.id);
assert.deepEqual([listing.seat_limit,listing.active_users,listing.total_users],[2,2,2]);

const rootSalt=crypto.randomUUID();
sqlite.prepare('INSERT INTO platform_admin_config(id,owner_user_id,salt,password_hash) VALUES(1,?,?,?)').run('fixture',rootSalt,await passwordHash(rootPassword,rootSalt));
await call({path:pref+'/companies',method:'POST',status:401,service:false,body:{...company,id:'blocked-attempt'}});
const platform=await call({path:pref+'/login',method:'POST',service:false,body:{company_id:'Pulse-Admin',username:'jmyall',password:rootPassword}});
const platformCompanies=(await call({path:pref+'/companies',service:false,cookie:platform.cookie})).body.companies;
assert.equal(platformCompanies.find(c=>c.id===company.id).active_users,2);
const publicUsers=(await call({path:pref+users,service:false,cookie:platform.cookie})).body.users;
assert.deepEqual(publicUsers,livingUsers);
const audit=(await call({path:pref+'/companies/'+company.id+'/audit',service:false,cookie:platform.cookie})).body.events;
assert(audit.some(e=>e.action==='company.created'&&e.actor==='reylex-hq:'+actor));
assert(audit.every(e=>!JSON.stringify(e).includes(password)));

const original=await call({path:'/api/login',method:'POST',service:false,body:{company_id:company.id,username:'hq-tech',password}});
await call({path:users+'/'+tech,method:'PATCH',body:{role:'manager',active:true,password:replacement}});
await call({path:'/api/me',status:401,service:false,cookie:original.cookie});
await call({path:'/api/login',method:'POST',status:401,service:false,body:{company_id:company.id,username:'hq-tech',password}});
await call({path:'/api/login',method:'POST',service:false,body:{company_id:company.id,username:'hq-tech',password:replacement}});
await call({path:'/companies/'+company.id,method:'PATCH',body:{name:company.name,plan:'pilot',seat_limit:3}});
await call({path:users,method:'POST',status:201,body:fixture('hq-third-seat')});
assert.equal((await call({path:pref+users,service:false,cookie:platform.cookie})).body.users.length,3);
console.log('PASS Company HQ provisioning creates PULSE Admin-visible companies and users, enforces seat and admin limits, rotates credentials, revokes prior sessions, and records the HQ actor in D1 without adding a public auth path');
