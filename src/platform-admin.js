import { sha, passwordHash, roles, provisionUser, validNewPassword, isConstraint } from './account-security.js';

const prefix='/api/platform-admin';
const cookieName='__Secure-pulse_platform';
const ttl=90*60;
const adminCompany='Pulse-Admin';
const adminUser='jmyall';
const invalidSecret=/^(.)\1+$|password|changeme|letmein/i;
const securePassword = p=>typeof p==='string'&&p.length>=24&&p.length<=128&&p.trim().length>=24&&!invalidSecret.test(p);
const authCookie=(token,maxAge)=>`${cookieName}=${token}; Path=${prefix}; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
const json=(payload,status=200,headers={})=>new Response(JSON.stringify(payload),{
  status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}
});
const error=(message,status)=>json({error:message},status);
const str=(value,max)=>typeof value==='string'&&value.trim().length<=max?value.trim():'';
const companyPattern=/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const userPattern=/^[a-z0-9._-]{2,80}$/;
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const seatCount=value=>Number.isInteger(value)&&value>=1&&value<=1000000;
const planName=value=>str(value,50)||'demo';
const jsonBody=async request=>{
  if(!/^application\/json(?:[ ;]|$)/i.test(request.headers.get('Content-Type')||''))return null;
  try {
    const raw=await request.text();
    if(raw.length>16384)return null;
    const data=JSON.parse(raw);
    return data&&typeof data==='object'&&!Array.isArray(data)?data:null;
  }catch{return null;}
};
const cookieToken=request=>request.headers.get('Cookie')?.match(/(?:^|;\s*)__Secure-pulse_platform=([0-9a-f]{64})(?:;|$)/)?.[1];
function equalHex(a,b) {
  if(a.length!==b.length)return false;
  let different=0;
  for(let i=0;i<a.length;i++) different|=a.charCodeAt(i)^b.charCodeAt(i);
  return different===0;
}
function userDetails(input, role) {
  const name=str(input?.name,100), email=str(input?.email,180).toLowerCase();
  const username=str(input?.username,80).toLowerCase(), password=input?.password;
  if(!name||!emailPattern.test(email)||!userPattern.test(username)||!roles.includes(role)||!validNewPassword(password))return null;
  return {name,email,username,password,role};
}
const entry=(db,company,action,id,actor=adminUser)=>db.prepare('INSERT INTO platform_admin_audit(id,company_id,action,entity_id,actor) VALUES(?,?,?,?,?)')
  .bind(crypto.randomUUID(),company,action,id,actor);
const activeUsers = `SELECT COUNT(*) FROM users u WHERE u.company_id=companies.id AND u.disabled_at IS NULL`;

export async function handlePlatformAdmin(request,env,currentTenant) {
  const db=env.PULSE_DB;
  if(!db)return error('Platform database is not configured.',503);
  const url=new URL(request.url), method=request.method, path=url.pathname.slice(prefix.length);
  const source=request.headers.get('Origin');
  if(!['GET','HEAD'].includes(method)&&((source&&source!==url.origin)||request.headers.get('Sec-Fetch-Site')==='cross-site'))return error('Cross-site request not allowed.',403);
  try {
    const now=Date.now();
    const config=await db.prepare('SELECT owner_user_id,salt,password_hash FROM platform_admin_config WHERE id=1').first();
    if(path==='/bootstrap'&&['GET','POST'].includes(method)) {
      const owner=config&&!config.password_hash&&await currentTenant(request,db);
      if(!owner||owner.id!==config.owner_user_id||owner.company_id!=='pulse-demo'||owner.role!=='admin')
        return error('Platform setup is not available with this session.',404);
      if(method==='GET')return json({ready:true,company_id:adminCompany,username:adminUser});
      const data=await jsonBody(request);
      if(!securePassword(data?.password))return error('Generate a new password of at least 24 characters.',400);
      const salt=crypto.randomUUID(), hash=await passwordHash(data.password,salt);
      const changed=await db.prepare(`UPDATE platform_admin_config SET salt=?,password_hash=?,initialized_at=CURRENT_TIMESTAMP
        WHERE id=1 AND owner_user_id=? AND password_hash IS NULL AND EXISTS (
          SELECT 1 FROM users WHERE id=? AND company_id='pulse-demo' AND role='admin' AND disabled_at IS NULL
        )`).bind(salt,hash,owner.id,owner.id).run();
      if(!changed.meta.changes)return error('Setup is no longer available.',409);
      await entry(db,'pulse-demo','platform_admin.initialized',adminUser).run();
      return json({ok:true},201);
    }
    if(!config?.password_hash||!config.salt)return error('Platform sign-in has not been set up by the operator.',503);
    const epoch=await sha('pulse-platform-admin-v1:'+config.salt+':'+config.password_hash);
    if(path==='/login'&&method==='POST') {
      const data=await jsonBody(request);
      if(!data)return error('Send a valid sign-in request.',400);
      const address=request.headers.get('CF-Connecting-IP')||'unknown';
      const limitMs=15*60*1000, window=Math.floor(now/limitMs), expiry=(window+1)*limitMs;
      const key=await sha(epoch+':'+address+':'+window);
      // Per-client limit. Keep expired attempts and sessions from accumulating.
      const row=await db.prepare(`INSERT INTO platform_admin_login_attempts(key,expires_at,attempts)
        VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 WHERE attempts<12 RETURNING attempts`).bind(key,expiry).first();
      if(!row)return json({error:'Too many sign-in attempts. Try again later.'},429,{'Retry-After':String(Math.ceil((expiry-now)/1000))});
      const password=typeof data.password==='string'&&data.password.length<=128?data.password:'';
      const supplied=await passwordHash(password,config.salt);
      if(str(data.company_id,64).toLowerCase()!==adminCompany.toLowerCase()||str(data.username,80).toLowerCase()!==adminUser||!equalHex(supplied,config.password_hash))
        return error('Invalid company ID, username or password.',401);
      const token=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
      await db.batch([
        db.prepare('DELETE FROM platform_admin_sessions WHERE expires_at<=? OR credential_hash<>?').bind(now,epoch),
        db.prepare('DELETE FROM platform_admin_login_attempts WHERE expires_at<=? OR key=?').bind(now,key),
        db.prepare('INSERT INTO platform_admin_sessions(token_hash,credential_hash,expires_at) VALUES(?,?,?)').bind(await sha(token),epoch,now+ttl*1000)
      ]);
      return json({ok:true},200,{'Set-Cookie':authCookie(token,ttl)});
    }
    const token=cookieToken(request);
    const tokenHash=token&&await sha(token);
    const auth=tokenHash&&await db.prepare('SELECT 1 FROM platform_admin_sessions WHERE token_hash=? AND credential_hash=? AND expires_at>?')
      .bind(tokenHash,epoch,now).first();
    if(!auth)return error('Sign in to PULSE Admin.',401);
    if(path==='/session'&&method==='GET')return json({company_id:adminCompany,username:adminUser});
    if(path==='/logout'&&method==='POST') {
      await db.prepare('DELETE FROM platform_admin_sessions WHERE token_hash=?').bind(tokenHash).run();
      return json({ok:true},200,{'Set-Cookie':authCookie('',0)});
    }
    return await handleCompanyOperations(request,db,path,adminUser);
  }catch(e) {
    console.error('PULSE platform administration request failed',method,e.name);
    return error('Platform administration request failed. Check configuration and D1 migrations.',500);
  }
}

async function handleCompanyOperations(request,db,path,actor) {
  const {method}=request;
  if(path==='/companies'&&method==='GET') {
    const result=await db.prepare(`SELECT companies.*, (${activeUsers}) AS active_users,
      (SELECT COUNT(*) FROM users WHERE company_id=companies.id) AS total_users FROM companies ORDER BY name,id`).all();
    return json({companies:result.results});
  }
  if(path==='/companies'&&method==='POST') {
    const data=await jsonBody(request);
    const id=str(data?.id,63).toLowerCase(), name=str(data?.name,150), seats=data?.seat_limit, first=userDetails(data?.administrator,'admin');
    if(!companyPattern.test(id)||id===adminCompany.toLowerCase()||!name||!seatCount(seats)||!first)
      return error('Enter a company ID (3–63 letters, numbers or hyphens), name, seat limit and a complete first administrator with a 12-character minimum password.',400);
    const uid=crypto.randomUUID(), salt=crypto.randomUUID(), hash=await passwordHash(first.password,salt);
    try {
      await db.batch([
        db.prepare('INSERT INTO companies(id,name,plan,seat_limit) VALUES(?,?,?,?)').bind(id,name,planName(data.plan),seats),
        db.prepare('INSERT INTO users(id,name,email,password_hash,salt,role,company_id,username) VALUES(?,?,?,?,?,?,?,?)')
          .bind(uid,first.name,first.email,hash,salt,'admin',id,first.username),
        entry(db,id,'company.created',id,actor),entry(db,id,'user.created',uid,actor)
      ]);
    } catch(e) { if(isConstraint(e))return error('Company ID or initial user email is already in use.',409); throw e; }
    return json({id,user_id:uid},201);
  }
  const match=path.match(/^\/companies\/([a-z0-9-]+)(?:\/(users|audit)(?:\/([0-9a-f-]+))?)?$/);
  if(!match)return error('Not found.',404);
  const [,company,area,userId]=match;
  const exists=await db.prepare('SELECT id FROM companies WHERE id=?').bind(company).first();
  if(!exists)return error('Company not found.',404);
  if(!area&&method==='PATCH') {
    const data=await jsonBody(request);
    const name=str(data?.name,150), seats=data?.seat_limit;
    if(!name||!seatCount(seats))return error('Enter a valid company name and seat limit.',400);
    const result=await db.prepare(`UPDATE companies SET name=?,plan=?,seat_limit=? WHERE id=? AND (${activeUsers})<=?`)
      .bind(name,planName(data.plan),seats,company,seats).run();
    if(!result.meta.changes)return error('Disable users before lowering the seat limit below current usage.',409);
    await entry(db,company,'company.updated',company,actor).run();
    return json({ok:true});
  }
  if(area==='audit'&&!userId&&method==='GET') {
    const result=await db.prepare('SELECT action,entity_id,actor,created_at FROM platform_admin_audit WHERE company_id=? ORDER BY created_at DESC,id DESC LIMIT 60').bind(company).all();
    return json({events:result.results});
  }
  if(area==='users'&&!userId&&method==='GET') {
    const result=await db.prepare('SELECT id,name,email,username,role,disabled_at FROM users WHERE company_id=? ORDER BY name,id').bind(company).all();
    return json({users:result.results});
  }
  if(area==='users'&&!userId&&method==='POST') {
    const data=await jsonBody(request);
    const details=userDetails(data,data?.role);
    if(!details)return error('Enter a name, unique email, username, role, and a password of at least 12 characters.',400);
    try {
      const id=await provisionUser(db,company,details);
      if(!id)return error('All seats are in use. Increase the limit or disable a user first.',409);
      await entry(db,company,'user.created',id,actor).run();
      return json({id},201);
    } catch(e){if(isConstraint(e))return error('This email or company username is already in use.',409);throw e;}
  }
  if(area==='users'&&userId&&method==='PATCH') {
    const data=await jsonBody(request);
    if(!data||!roles.includes(data.role)||typeof data.active!=='boolean')
      return error('Select a role and account status.',400);
    const before=await db.prepare('SELECT role,disabled_at FROM users WHERE id=? AND company_id=?').bind(userId,company).first();
    if(!before)return error('User not found in this company.',404);
    const hasPassword=Object.hasOwn(data,'password');
    if(hasPassword&&!validNewPassword(data.password))return error('Use a new password of at least 12 characters.',400);
    const salt=hasPassword?crypto.randomUUID():null, hash=salt?await passwordHash(data.password,salt):null;
    const active=data.active?1:0;
    const result=await db.prepare(`UPDATE users AS target SET role=?,
      disabled_at=CASE WHEN ?=1 THEN NULL ELSE COALESCE(disabled_at,CURRENT_TIMESTAMP) END,
      salt=COALESCE(?,salt),password_hash=COALESCE(?,password_hash)
      WHERE id=? AND company_id=?
      AND (?=0 OR target.disabled_at IS NULL OR (
        SELECT COUNT(*) FROM users u WHERE u.company_id=target.company_id AND u.disabled_at IS NULL
      ) < (SELECT seat_limit FROM companies WHERE id=target.company_id))
      AND (target.role<>'admin' OR target.disabled_at IS NOT NULL OR (?='admin' AND ?=1) OR EXISTS (
        SELECT 1 FROM users u WHERE u.company_id=target.company_id AND u.id<>target.id AND u.role='admin' AND u.disabled_at IS NULL
      ))`).bind(data.role,active,salt,hash,userId,company,active,data.role,active).run();
    if(!result.meta.changes)return error('An available seat and at least one active company administrator are required.',409);
    if(!active||hasPassword||before.role!==data.role)await db.prepare('DELETE FROM sessions WHERE user_id=?').bind(userId).run();
    await entry(db,company,hasPassword?'user.password_reset':'user.updated',userId,actor).run();
    return json({ok:true});
  }
  return error('Not found.',404);
}

/**
 * Called only from the named Cloudflare entrypoint. The binding is the
 * capability; an actor header on the public Worker never grants access.
 * HQ must authenticate and authorize its owner before constructing a request.
 */
export async function handleCompanyHQ(request,env) {
  const db=env.PULSE_DB;
  if(!db)return error('Platform database is not configured.',503);
  const {origin,pathname,search}=new URL(request.url);
  const email=str(request.headers.get('X-Reylex-Actor'),180);
  if(!emailPattern.test(email))return error('Missing authenticated Company HQ actor.',403);
  if(origin!=='https://pulse.hq.internal'||search||
    !['GET','POST','PATCH'].includes(request.method)||
    !(pathname==='/companies'||pathname.startsWith('/companies/')))return error('Not found.',404);
  try {
    return await handleCompanyOperations(request,db,pathname,'reylex-hq:'+email.toLowerCase());
  }catch(e) {
    console.error('PULSE Company HQ administration request failed',request.method,e.name);
    return error('Platform administration request failed. Check configuration and D1 migrations.',500);
  }
}
