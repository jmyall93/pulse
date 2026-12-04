import { sha } from './account-security.js';

const appOrigin='https://pulse.jeffmyall6.workers.dev';
const identityLaunch='https://reylex-id.jeffmyall6.workers.dev/identity/launch';
const identityRedeem='https://identity.pulse.internal/redeem';
const flowCookie='__Host-pulse_reylex';
const flowSec=5*60;
const sessionSec=30*60;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const identifier=/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const companyIdentifier=/^[a-z0-9][a-z0-9-]{0,62}$/;
const headers={
  'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
};
const base64url=bytes=>btoa(String.fromCharCode(...bytes))
  .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const secureCookie=(name,value,seconds)=>
  `${name}=${value}; Max-Age=${seconds}; Path=/; Secure; HttpOnly; SameSite=Lax`;
const clearFlow=()=>secureCookie(flowCookie,'',0);
const available=(request,env)=>new URL(request.url).origin===appOrigin&&
  !!env.PULSE_DB&&typeof env.REYLEX_ID?.fetch==='function';
const json=(body,status=200)=>new Response(JSON.stringify(body),
  {status,headers:{...headers,'Content-Type':'application/json'}});
function redirect(target,cookies) {
  const responseHeaders=new Headers({...headers,Location:target});
  for(const cookie of cookies)responseHeaders.append('Set-Cookie',cookie);
  return new Response(null,{status:303,headers:responseHeaders});
}
const failed=()=>redirect('/?reylex=unavailable',[clearFlow()]);
function singleCookie(request,name) {
  const values=(request.headers.get('Cookie')||'').split(';')
    .map(s=>s.trim()).filter(s=>s.startsWith(name+'='))
    .map(s=>s.slice(name.length+1));
  return values.length===1?values[0]:'';
}
async function begin(request,env) {
  if(!available(request,env))return failed();
  const verifier=base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
  const next=new URL(identityLaunch);
  next.searchParams.set('product','pulse');
  next.searchParams.set('challenge',base64url(new Uint8Array(digest)));
  return redirect(next.href,[secureCookie(flowCookie,verifier,flowSec)]);
}
async function callback(request,env) {
  if(!available(request,env))return failed();
  const codes=new URL(request.url).searchParams.getAll('code');
  const verifier=singleCookie(request,flowCookie);
  if(codes.length!==1||!tokenPattern.test(codes[0])||!tokenPattern.test(verifier))return failed();
  const upstream=await env.REYLEX_ID.fetch(new Request(identityRedeem,{
    method:'POST',
    headers:{'Content-Type':'application/json','Accept':'application/json'},
    body:JSON.stringify({code:codes[0],verifier}),
    redirect:'error'
  }));
  if(upstream.status!==200||!/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('Content-Type')||''))return failed();
  const {company_id:company,user_id:user}=await upstream.json()||{};
  if(typeof company!=='string'||!companyIdentifier.test(company)||company==='pulse-admin'||
     typeof user!=='string'||!identifier.test(user))return failed();

  // Enrollments never create, relink, or upgrade a native account. Make the
  // exact active tenant/user check part of the same statement as session minting.
  const session=crypto.randomUUID()+crypto.randomUUID();
  const written=await env.PULSE_DB.prepare(`INSERT INTO sessions(token_hash,user_id,expires_at)
    SELECT ?,u.id,? FROM users u INNER JOIN companies c ON c.id=u.company_id
    WHERE u.id=? AND u.company_id=? AND u.disabled_at IS NULL
      AND u.role IN ('admin','manager','supervisor','technician','viewer')`)
    .bind(await sha(session),Date.now()+sessionSec*1000,user,company).run();
  if(!written.meta.changes)return failed();
  return redirect('/',[clearFlow(),secureCookie('pulse_session',session,sessionSec)]);
}
export async function handleReylexId(request,env) {
  const path=new URL(request.url).pathname;
  if(request.method!=='GET')return json({error:'Not found.'},404);
  if(path==='/api/reylex/status')return json({enabled:available(request,env)});
  try {
    if(path==='/api/reylex/start')return await begin(request,env);
    if(path==='/api/reylex/callback')return await callback(request,env);
    return json({error:'Not found.'},404);
  }catch{
    // Authorization codes, verifiers and account matches are never reported
    // in an error body or application log.
    return failed();
  }
}
