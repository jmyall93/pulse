import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/worker.js';
import {passwordHash} from '../src/account-security.js';

const sqlite=new DatabaseSync(':memory:');
const migrations=new URL('../migrations/',import.meta.url);
for(const migration of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort()){
  sqlite.exec(readFileSync(new URL(migration,migrations),'utf8'));
}
function statement(text,args=[]){
  return {
    bind:(...params)=>statement(text,params),
    first:async()=>sqlite.prepare(text).get(...args)??null,
    all:async()=>({results:sqlite.prepare(text).all(...args)}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(text).run(...args).changes)}})
  };
}
const db={prepare:statement,async batch(operations){
  sqlite.exec('BEGIN');
  try{
    const results=[];
    for(const s of operations)results.push(await s.run());
    sqlite.exec('COMMIT');
    return results;
  }catch(e){sqlite.exec('ROLLBACK');throw e;}
}};
const domain='https://pulse.fixture.invalid';
const fakeSecret='LOCAL-ONLY-reylex-admin-fixture-2026';
const initialEmail='demo-admin@example.invalid';
const fakeUserPassword='LOCAL-ONLY-test-login-2026';
const env={PULSE_DB:db,ASSETS:{
  async fetch(req){
    assert.equal(new URL(req.url).pathname,'/admin-shell.txt');
    return new Response(readFileSync(new URL('../public/admin-shell.txt',import.meta.url),'utf8'));
  }
}};
const pref='/api/platform-admin';
async function call(path,{method='GET',data,session='',status=200,override={},headers={}}={}){
  const res=await worker.fetch(new Request(domain+path,{
    method,headers:{'Content-Type':'application/json',Cookie:session,...headers},
    body:data===undefined?undefined:JSON.stringify(data)
  }),{...env,...override},{});
  const content=res.headers.get('Content-Type')?.includes('application/json')?await res.json():await res.text();
  assert.equal(res.status,status,`${method} ${path}: ${JSON.stringify(content)}`);
  const set=res.headers.get('Set-Cookie');
  return {content,cookie:set?.split(';')[0],headers:res.headers};
}
const p=(path,options)=>call(pref+path,options);
const post=(path,data,session='',status=200)=>p(path,{method:'POST',data,session,status});
const patch=(path,data,session,status=200)=>p(path,{method:'PATCH',data,session,status});
const user=(username,role='viewer')=>({name:username,email:username+'@example.invalid',username,password:fakeUserPassword,role});
const login=(company,username,password=fakeUserPassword,status=200)=>call('/api/login',{method:'POST',data:{company_id:company,username,password},status});
const platformLogin={company_id:'Pulse-Admin',username:'jmyall',password:fakeSecret};

let out=await call('/admin');
assert(out.headers.get('Content-Security-Policy').includes("frame-ancestors 'none'"));
assert.equal(out.headers.get('Cache-Control'),'no-store');
assert.match(out.content,/Sign in to PULSE Admin/);
assert.doesNotMatch(out.content,/Work Orders|Preventive Maintenance|TEST SITE/i);
await p('/login',{method:'POST',data:platformLogin,status:503});
await p('/bootstrap',{status:404});
await p('/login',{method:'POST',data:platformLogin,headers:{Origin:'https://another.fixture.invalid'},status:403});
await call('/api/setup',{method:'POST',data:{...user('demo-admin','admin'),company_id:'pulse-demo',email:initialEmail}});
const demo=(await login('pulse-demo','demo-admin')).cookie;
const demoId=(await call('/api/me',{session:demo})).content.user.id;
await call('/api/users',{method:'POST',data:user('another-demo-admin','admin'),session:demo,status:201});
const otherDemo=(await login('pulse-demo','another-demo-admin')).cookie;
sqlite.prepare('INSERT INTO platform_admin_config(id,owner_user_id) VALUES(1,?)').run(demoId);
await p('/bootstrap',{session:otherDemo,status:404});
await post('/bootstrap',{password:fakeSecret},otherDemo,404);
await p('/bootstrap',{status:404});
assert.equal((await p('/bootstrap',{session:demo})).content.ready,true);
await post('/bootstrap',{password:'too short'},demo,400);
await post('/bootstrap',{password:fakeSecret},demo,201);
const stored=sqlite.prepare('SELECT password_hash,salt FROM platform_admin_config WHERE id=1').get();
assert.notEqual(stored.password_hash,fakeSecret);
assert.equal(stored.password_hash,await passwordHash(fakeSecret,stored.salt));
await post('/bootstrap',{password:fakeSecret},demo,404);
await p('/companies',{session:demo,status:401});
await login('Pulse-Admin','jmyall',fakeSecret,401);
out=await post('/login',platformLogin);
const root=out.cookie;
assert.match(out.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict/);
assert.match(out.headers.get('Set-Cookie'),/Path=\/api\/platform-admin; Secure/);
assert.equal((await p('/session',{session:root})).content.username,'jmyall');
await call('/api/orders',{session:root,status:401});
console.log('PASS owner-bound one-time setup, salted hash, separate admin page and scoped sessions');

const alpha='alpha-demo', beta='beta-demo';
const company=(id,administrator,seat_limit=2)=>({id,name:id,plan:'QA',seat_limit,administrator});
await post('/companies',company('pulse-admin',user('reserved')),root,400);
await post('/companies',company('rollback-test',{...user('duplicate'),email:initialEmail}),root,409);
const first=await post('/companies',company(alpha,user('alpha-owner')),root,201);
await post('/companies',company(beta,user('beta-owner')),root,201);
const list=await p('/companies',{session:root});
assert(!list.content.companies.some(x=>x.id==='rollback-test'));
const firstId=first.content.user_id;
const sec=(await post('/companies/'+alpha+'/users',user('alpha-tech','technician'),root,201)).content.id;
await post('/companies/'+alpha+'/users',user('alpha-extra'),root,409);
const alphaLogin=(await login(alpha,'alpha-owner')).cookie;
const betaLogin=(await login(beta,'beta-owner')).cookie;
await call('/api/users',{method:'POST',data:user('tenant-extra'),session:alphaLogin,status:409});
await patch('/companies/'+alpha,{name:'Alpha',plan:'QA',seat_limit:1},root,409);
assert.equal((await p('/companies/'+alpha+'/users',{session:root})).content.users.length,2);
assert.equal((await p('/companies/'+beta+'/users',{session:root})).content.users.length,1);
console.log('PASS company provisioning, atomic rollback and seat caps in both admin entry points');

await call('/api/assets',{method:'POST',data:{code:'A1',name:'Alpha fixture'},session:alphaLogin,status:201});
assert.equal((await call('/api/assets',{session:betaLogin})).content.assets.length,0);
assert.equal((await call('/api/assets',{session:alphaLogin})).content.assets[0].code,'A1');
await patch('/companies/'+beta+'/users/'+sec,{role:'viewer',active:true},root,404);
console.log('PASS separate company logins, asset visibility and scoped user management');

await patch('/companies/'+alpha+'/users/'+firstId,{role:'viewer',active:true},root,409);
await patch('/companies/'+alpha+'/users/'+firstId,{role:'admin',active:false},root,409);
const techSession=(await login(alpha,'alpha-tech')).cookie;
await patch('/companies/'+alpha+'/users/'+sec,{role:'manager',active:true},root);
await call('/api/me',{session:techSession,status:401});
let userSession=(await login(alpha,'alpha-tech')).cookie;
assert.equal((await call('/api/me',{session:userSession})).content.user.role,'manager');
const replacement='LOCAL-ONLY-new-test-login-2026';
await patch('/companies/'+alpha+'/users/'+sec,{role:'manager',active:true,password:replacement},root);
await call('/api/me',{session:userSession,status:401});
await login(alpha,'alpha-tech',fakeUserPassword,401);
userSession=(await login(alpha,'alpha-tech',replacement)).cookie;
await patch('/companies/'+alpha+'/users/'+sec,{role:'manager',active:false},root);
await call('/api/me',{session:userSession,status:401});
await login(alpha,'alpha-tech',replacement,401);
await patch('/companies/'+alpha,{name:'Alpha',plan:'QA',seat_limit:1},root);
await patch('/companies/'+alpha+'/users/'+sec,{role:'manager',active:true},root,409);
await patch('/companies/'+alpha,{name:'Alpha',plan:'Trial',seat_limit:3},root);
await patch('/companies/'+alpha+'/users/'+sec,{role:'manager',active:true},root);
await login(alpha,'alpha-tech',replacement);
assert((await p('/companies/'+alpha+'/audit',{session:root})).content.events.some(e=>e.action==='user.password_reset'));
const refreshed=(await p('/companies',{session:root})).content.companies.find(c=>c.id===alpha);
assert.equal(refreshed.plan,'Trial');assert.equal(refreshed.seat_limit,3);assert.equal(refreshed.active_users,2);
console.log('PASS role changes, password reset, disable/reactivate, last-admin protection and seat usage');

await post('/logout',{},root);
await p('/session',{session:root,status:401});
const beforeRotation=(await post('/login',platformLogin)).cookie;
const anotherSalt=crypto.randomUUID();
const rotated='LOCAL-ONLY-different-fixture-secret-for-rotation';
sqlite.prepare('UPDATE platform_admin_config SET salt=?,password_hash=? WHERE id=1').run(anotherSalt,await passwordHash(rotated,anotherSalt));
await p('/session',{session:beforeRotation,status:401});
await post('/login',{...platformLogin,password:rotated});
for(let i=0;i<12;i++)await p('/login',{method:'POST',data:{...platformLogin,password:'wrong'},headers:{'CF-Connecting-IP':'192.0.2.50'},status:401});
await p('/login',{method:'POST',data:platformLogin,headers:{'CF-Connecting-IP':'192.0.2.50'},status:429});
console.log('PASS credential rotation, logout invalidation and throttling');
