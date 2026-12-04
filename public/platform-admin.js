'use strict';
const el=id=>document.getElementById(id);
const prefix='/api/platform-admin';
let current=null, companies=[], selected=null, managed=null, users=[], viewRevision=0;
const labelRole=role=>({admin:'Company admin',manager:'Manager',supervisor:'Supervisor',technician:'Technician',viewer:'Viewer'})[role]||role;
const dataOf=form=>Object.fromEntries(new FormData(form));
function flash(text='',ok=false) {
  el('notice').hidden=!text||ok;el('notice').textContent=ok?'':text;
  el('status').hidden=!text||!ok;el('status').textContent=ok?text:'';
}
function make(tag,text) {
  const n=document.createElement(tag);
  if(text!==undefined)n.textContent=text;
  return n;
}
function sessionState(session) {
  current=session;el('initial-setup').hidden=true;
  el('signin').hidden=Boolean(session);el('workspace').hidden=!session;
  el('logout').hidden=!session;el('identity').hidden=!session;
  el('identity').textContent=session?session.username+' · '+session.company_id:'';
  if(!session) {
    viewRevision++;companies=[];selected=null;users=[];managed=null;
    el('companies').replaceChildren();el('users').replaceChildren();el('audit').replaceChildren();
    el('company-content').hidden=true;el('empty-company').hidden=false;
    for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  }
}
async function call(route,method='GET',data) {
  const res=await fetch(prefix+route,{method,credentials:'same-origin',
    ...(data===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
  const out=await res.json().catch(()=>({}));
  if(!res.ok){
    if(res.status===401&&route!=='/login')sessionState(null);
    const e=new Error(out.error||'PULSE Admin could not complete the request.');
    e.status=res.status;throw e;
  }
  return out;
}
function action(label,handler) {
  const b=make('button',label);
  b.type='button';b.className='quiet';b.addEventListener('click',handler);
  return b;
}
function bind(form,handler) {
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    const container=form.closest('dialog'), warning=container?.querySelector('.dialog-error');
    if(warning)warning.textContent='';
    flash();
    const submit=form.querySelector('[type=submit]');submit.disabled=true;
    try{await handler(dataOf(form),form);}
    catch(error){if(warning&&container.open)warning.textContent=error.message;else flash(error.message);}
    finally{submit.disabled=false;}
  });
}
function renderSidebar() {
  const list=el('companies');
  list.replaceChildren(...companies.map(c=>{
    const li=make('li');
    const b=action(c.name,()=>choose(c.id).catch(e=>flash(e.message)));
    const cap=make('small',c.id+' · '+c.active_users+' / '+c.seat_limit+' seats');
    b.append(cap);if(selected===c.id)b.setAttribute('aria-current','true');li.append(b);return li;
  }));
}
async function loadCompanies(preferred=selected) {
  const result=await call('/companies');companies=result.companies;
  const id=companies.find(x=>x.id===preferred)?.id||companies[0]?.id;
  if(id)await choose(id);else renderSidebar();
}
async function choose(id) {
  const c=companies.find(x=>x.id===id);if(!c)return;
  const rev=++viewRevision;selected=id;renderSidebar();
  el('company-content').hidden=true;el('empty-company').textContent='Loading company…';el('empty-company').hidden=false;
  const [people,audit]=await Promise.all([call('/companies/'+id+'/users'),call('/companies/'+id+'/audit')]);
  if(rev!==viewRevision||!current)return;
  users=people.users;
  el('company-id').textContent=c.id;el('company-name').textContent=c.name;
  el('used-seats').textContent=c.active_users;el('seat-limit').textContent=c.seat_limit;
  el('available-seats').textContent=Math.max(0,c.seat_limit-c.active_users);
  for(const k of ['name','plan','seat_limit'])el('edit-company').elements[k].value=c[k];
  el('users').replaceChildren(...users.map(u=>{
    const tr=make('tr'), who=make('td'), last=make('td');
    who.append(make('strong',u.name),make('small',u.username+' · '+u.email));
    last.append(action('Manage',()=>openUser(u)));
    tr.append(who,make('td',labelRole(u.role)),make('td',u.disabled_at?'Disabled':'Active'),last);return tr;
  }));
  el('audit').replaceChildren(...(audit.events.length?audit.events.map(e=>make('li',e.created_at+' UTC · '+e.action.replaceAll('.',' ')+' · '+e.actor)):[make('li','No platform changes recorded yet.')]));
  el('empty-company').hidden=true;el('company-content').hidden=false;
}
function openUser(user=null) {
  const form=el('manage-user');form.reset();
  managed={company:selected,user:user?.id||null};
  el('user-dialog-title').textContent=user?'Manage '+user.name:'Add a company user';
  el('create-user-fields').hidden=Boolean(user);
  for(const key of ['name','email','username'])form.elements[key].disabled=Boolean(user);
  el('active-label').hidden=!user;
  el('pw-label').textContent=user?'New password (leave blank to keep current password)':'Initial password';
  form.elements.password.required=!user;
  if(user){form.elements.role.value=user.role;form.elements.active.value=String(!user.disabled_at);}
  form.querySelector('.dialog-error').textContent='';
  el('user-dialog').showModal();
}
bind(el('login'),async(data,form)=>{
  try{await call('/login','POST',data);}
  finally{form.elements.password.value='';}
  sessionState(await call('/session'));await loadCompanies();
});
el('logout').addEventListener('click',async()=>{
  try{await call('/logout','POST',{});sessionState(null);flash();}
  catch(e){flash(e.message);}
});
el('new-company').addEventListener('click',()=>{
  el('create-company').reset();el('create-company').querySelector('.dialog-error').textContent='';
  el('new-company-dialog').showModal();
});
el('add-user').addEventListener('click',()=>openUser());
for(const d of document.querySelectorAll('dialog')){
  d.querySelector('[data-close]').addEventListener('click',()=>d.close());
  d.addEventListener('close',()=>d.querySelector('form').reset());
}
bind(el('create-company'),async(data,form)=>{
  const response=await call('/companies','POST',{id:data.id,name:data.name,plan:data.plan,seat_limit:Number(data.seat_limit),
    administrator:{name:data.admin_name,email:data.admin_email,username:data.admin_username,password:data.admin_password}});
  form.reset();el('new-company-dialog').close();await loadCompanies(response.id);
  flash('Company and first administrator created.',true);
});
bind(el('edit-company'),async data=>{
  const id=selected;
  await call('/companies/'+id,'PATCH',{...data,seat_limit:Number(data.seat_limit)});
  await loadCompanies(id);flash('Company subscription settings saved.',true);
});
bind(el('manage-user'),async(data,form)=>{
  const target=managed;
  if(target.user){
    const update={role:data.role,active:data.active==='true'};
    if(data.password)update.password=data.password;
    await call('/companies/'+target.company+'/users/'+target.user,'PATCH',update);
  }else{
    await call('/companies/'+target.company+'/users','POST',{name:data.name,email:data.email,username:data.username,role:data.role,password:data.password});
  }
  form.reset();el('user-dialog').close();await loadCompanies(target.company);flash('User saved.',true);
});
const bootstrap=el('bootstrap-form'), passwordField=bootstrap.elements.password;
el('generate-password').addEventListener('click',()=>{
  const bytes=crypto.getRandomValues(new Uint8Array(24));
  passwordField.value=btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_');
  passwordField.type='password';el('show-password').textContent='Show';bootstrap.elements.saved.checked=false;
  flash('Password generated. Save it privately before continuing.',true);
});
el('show-password').addEventListener('click',()=>{
  if(!passwordField.value)return;
  passwordField.type=passwordField.type==='password'?'text':'password';
  el('show-password').textContent=passwordField.type==='password'?'Show':'Hide';
});
el('copy-password').addEventListener('click',async()=>{
  if(!passwordField.value)return;
  try{await navigator.clipboard.writeText(passwordField.value);flash('Copied. Save it in your password manager and clear your clipboard afterward.',true);}
  catch{flash('Clipboard access is unavailable. Use Show to copy the password manually.');}
});
bind(bootstrap,async(data,form)=>{
  if(!data.password||!data.saved)throw new Error('Generate and save the password first.');
  try{
    await call('/bootstrap','POST',{password:data.password});
    history.replaceState(null,'','/admin');
    el('initial-setup').hidden=true;el('signin').hidden=false;
    await call('/login','POST',{company_id:'Pulse-Admin',username:'jmyall',password:data.password});
    sessionState(await call('/session'));await loadCompanies();
    flash('Platform password set.',true);
  }finally{form.reset();passwordField.type='password';}
});
(async()=>{
  if(new URLSearchParams(location.search).get('setup')==='1'){
    try{await call('/bootstrap');el('signin').hidden=true;el('initial-setup').hidden=false;}
    catch(e){flash(e.message);}
    return;
  }
  try{sessionState(await call('/session'));await loadCompanies();}
  catch(e){if(e.status!==401)flash(e.message);}
})();
