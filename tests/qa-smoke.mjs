import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { onRequest, runPmScheduler } from '../src/api.js';

const sql = new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
const migrations = new URL('../migrations/', import.meta.url);
for (const file of readdirSync(migrations).filter(v=>v.endsWith('.sql')).sort()) {
  sql.exec(readFileSync(new URL(file,migrations),'utf8'));
}
function statement(text,args=[]) {
  return { bind:(...a)=>statement(text,a),
    first:async()=>sql.prepare(text).get(...args)??null,
    all:async()=>({results:sql.prepare(text).all(...args)}),
    run:async()=>({meta:{changes:Number(sql.prepare(text).run(...args).changes)}}) };
}
const db = { prepare:statement, async batch(commands) {
  sql.exec('BEGIN');
  try {
    const results=[];
    for (const command of commands) results.push(await command.run());
    sql.exec('COMMIT');
    return results;
  } catch(error) { sql.exec('ROLLBACK'); throw error; }
} };
const storage = new Map();
const files = {
  async put(key, stream) { storage.set(key, await new Response(stream).arrayBuffer()); },
  async get(key) { return storage.has(key)?{body:storage.get(key)}:null; },
  async delete(key) { storage.delete(key); }
};
let cookie='';
async function call(path, method='GET', data, status=200, extra={PULSE_FILES:files}) {
  const multipart=data instanceof FormData;
  const headers={Cookie:cookie,...(multipart?{}:{'Content-Type':'application/json'})};
  const response=await onRequest({request:new Request('https://pulse.test.invalid/api/'+path,{
    method,headers,body:data===undefined?undefined:multipart?data:JSON.stringify(data)}),env:{PULSE_DB:db,...extra}});
  const out=response.headers.get('Content-Type')?.includes('application/json')?await response.json():await response.text();
  assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(out)}`);
  const c=response.headers.get('set-cookie'); if(c)cookie=c.split(';')[0];
  return out;
}
let failures=0;
async function check(name,fn) {
  try { await fn(); console.log('PASS',name); }
  catch(e) { failures++; console.error('FAIL',name,e.message); }
}
const password='local-fixture-only-not-a-credential';
const auth={company_id:'pulse-demo',username:'qa-admin',password};
const data={};
await check('Fresh migrations / public health / setup / sign-in / invalid credentials',async()=>{
  assert.deepEqual(await call('health'),{ok:true});
  assert.equal((await call('setup-status')).needsSetup,true);
  await call('setup','POST',{...auth,name:'QA Admin',email:'qa-admin@example.invalid'});
  assert.equal((await call('setup-status')).needsSetup,false);
  await call('setup','POST',{...auth,name:'QA Admin',email:'qa-admin@example.invalid'},403);
  await call('login','POST',{...auth,password:'wrong'},401);
  data.admin=(await call('login','POST',auth)).user.id;
  assert.equal((await call('me')).user.role,'admin');
});
await check('Sites / user creation / site membership / audit entries',async()=>{
  data.site=(await call('sites','POST',{code:'QA',name:'QA Site'},201)).id;
  await call('users','POST',{name:'QA Tech',email:'qa-tech@example.invalid',username:'qa-tech',password,role:'technician'},201);
  data.tech=(await call('users')).users.find(u=>u.username==='qa-tech').id;
  await call('sites/members','POST',{site_id:data.site,user_id:data.tech});
  assert((await call('audit')).events.some(x=>x.action==='site.member_added'));
});
await check('Equipment library / asset registry / documents / readings',async()=>{
  const model=(await call('equipment','POST',{manufacturer:'QA',model:'QA Model'},201)).id;
  data.asset=(await call('assets','POST',{code:'QA01',name:'QA Motor',site_id:data.site,equipment_model_id:model},201)).id;
  await call('equipment/documents','POST',{equipment_model_id:model,title:'QA Reference',url:'https://example.invalid/manual.pdf'},201);
  await call('assets/meters','POST',{asset_code:'QA01',meter_name:'Runtime',value:123},201);
  assert.equal((await call('assets/meters')).readings[0].value,123);
  assert.equal((await call('assets/'+data.asset)).documents[0].title,'QA Reference');
  assert((await call('equipment')).equipment.some(x=>x.id===model));
});
await check('Work order create / assigned Start / parts stock / findings / close',async()=>{
  data.order=(await call('orders','POST',{title:'QA scheduled job',asset:'QA01',site_id:data.site,assigned_to:data.tech},201)).id;
  await call('orders/'+data.order,'PATCH',{status:'In Progress'});
  let w=(await call('orders')).orders.find(x=>x.id===data.order);
  assert.equal(w.status,'In Progress');assert.equal(w.assigned_to,data.tech);
  data.part=(await call('inventory','POST',{sku:'QA-001',name:'QA part',quantity:10,reorder_point:3},201)).id;
  await call('inventory/adjust','POST',{id:data.part,delta:2});
  await call('orders/'+data.order+'/complete','POST',{notes:'QA findings',hours:1.25,downtime_hours:0.5,failure_code:'Wear',parts:[{id:data.part,quantity:3}]});
  assert.equal((await call('inventory')).parts.find(x=>x.id===data.part).quantity,9);
  let a=(await call('orders/'+data.order+'/activity')).activity[0];
  assert.equal(a.notes,'QA findings');assert.equal(a.labor_hours,1.25);assert.equal(a.down_time_hours,0.5);
  await call('orders/'+data.order,'PATCH',{status:'Closed'});
  assert.equal((await call('assets/'+data.asset)).history[0].status,'Closed');
});
await check('PM draft / activation / scheduler and duplicate-run prevention',async()=>{
  data.today=new Date().toISOString().slice(0,10);
  const rec=await call('pm','POST',{title:'QA monthly PM',asset_code:'QA01',site_id:data.site,assigned_to:data.tech,schedule_unit:'month',schedule_interval:1,next_due:data.today},201);
  assert.equal(rec.enabled,false);
  await call('pm/'+rec.id,'PATCH',{enabled:true});
  assert.equal(await runPmScheduler(db),1);
  assert.equal(await runPmScheduler(db),0);
  data.generated=(await call('orders')).orders.find(x=>x.pm_id===rec.id);
  assert.equal(data.generated.assigned_to,data.tech);assert.equal(data.generated.pm_due_date,data.today);
  await call('pm/'+rec.id,'PATCH',{enabled:false});
});
await check('Planner saves dates and estimated labor',async()=>{
  await call('planning','POST',{work_order_id:data.generated.id,planned_date:'2027-01-14',estimated_hours:0,notes:'QA plan'});
  assert((await call('planning')).plans.some(x=>x.work_order_id===data.generated.id&&x.planned_date==='2027-01-14'&&x.estimated_hours===0));
});
await check('Inspection templates / pass, fail and not applicable results',async()=>{
  const {id}=await call('inspections/templates','POST',{title:'QA check',items:[{label:'Filter condition',type:'passfail'},{label:'Reading',type:'number'}]},201);
  for (const [choice,failed] of [['Pass',false],['Fail',true],['N/A',false]]) {
    const r=await call('inspections/results','POST',{template_id:id,work_order_id:data.generated.id,asset_code:'QA01',answers:[choice,42]},201);
    assert.equal(r.failed,failed);
  }
  assert.equal((await call('inspections/results')).results.filter(r=>r.template_id===id).length,3);
});
await check('Attachment upload / listing / retrieval with test storage / unconfigured storage',async()=>{
  const form=new FormData();
  form.set('entity','work_order');form.set('entity_id',data.generated.id);
  form.set('file',new Blob(['QA only'],{type:'text/plain'}),'test-note.txt');
  await call('files','POST',form,503,{});
  const {id}=await call('files','POST',form,201);
  assert((await call('files?entity=work_order&id='+data.generated.id)).files.some(x=>x.id===id));
  assert.equal(await call('files/'+id),'QA only');
});
await check('Support ticket / comment / article list / customer cannot change status',async()=>{
  const {id}=await call('support/tickets','POST',{title:'QA ticket',description:'Fixture only',kind:'Question'},201);
  await call('support/tickets/'+id+'/comments','POST',{message:'QA reply'},201);
  assert((await call('support/tickets')).tickets.some(x=>x.id===id));
  assert.equal((await call('support/tickets/'+id)).comments[0].message,'QA reply');
  assert((await call('support/articles')).articles.length>0);
  await call('support/tickets/status','PATCH',{id,status:'Closed'},403);
});
await check('Maintenance request intake / work order listing',async()=>{
  const {id}=await call('ticket','POST',{title:'QA intake',description:'QA request only',name:'QA Requester',email:'requester@example.invalid',location:'QA site'},201);
  assert((await call('orders')).orders.some(x=>x.id===id&&x.source==='Outside Request'));
});
await check('Report Builder / saved report / appearance preferences',async()=>{
  const {id}=await call('reports','POST',{name:'QA report',source:'orders'},201);
  assert((await call('reports')).reports.some(x=>x.id===id));
  await call('preferences','POST',{theme:'dark',density:'compact',accent:'teal'});
  assert.equal((await call('preferences')).preferences.theme,'dark');
});
await check('Navigation and chart choices survive a fresh sign-in',async()=>{
  const changes={visible:['dashboard','mywork'],widgets:['metrics'],charts:true,chartConfigs:[{type:'pie',metric:'wo_priority'}]};
  await call('workspace','POST',changes);
  await call('logout','POST',{});
  await call('me','GET',undefined,401);
  await call('login','POST',auth);
  assert.deepEqual((await call('workspace')).settings,changes);
});
await check('Migration imports three record types; duplicate check and imported orders are usable',async()=>{
  const as={kind:'assets',source:'Fiix',records:[{external_id:'old-a',code:'LEGACY01',title:'QA imported asset'}]};
  const pm={kind:'pm',source:'Fiix',records:[{external_id:'old-p',asset_code:'LEGACY01',title:'QA imported PM',next_due:'2027-02-01'}]};
  const wo={kind:'orders',source:'Fiix',records:[{external_id:'old-w',asset_code:'LEGACY01',title:'QA imported WO',status:'New'}]};
  for (const batch of [as,pm,wo]) {
    assert.equal((await call('migration/check','POST',batch)).newCount,1);
    assert.equal((await call('migration/import','POST',batch)).inserted,1);
    assert.equal((await call('migration/check','POST',batch)).duplicates.length,1);
    assert.equal((await call('migration/import','POST',batch)).skipped,1);
  }
  const imported=(await call('orders')).orders.find(x=>x.title==='QA imported WO');
  await call('orders/'+imported.id,'PATCH',{status:'In Progress'});
  await call('orders/'+imported.id+'/complete','POST',{notes:'Confirmed imported order completion'});
  assert.equal((await call('orders/'+imported.id+'/activity')).activity.length,1);
  const uuid='135dc844-d586-4458-9040-5d2b32e1a170';
  sql.prepare('UPDATE work_orders SET id=? WHERE id=?').run(uuid,imported.id);
  await call('orders/'+uuid,'PATCH',{status:'Closed'});
  await call('orders/'+uuid+'/activity');
});
await check('PMs and planner reject nonexistent calendar dates',async()=>{
  for (const d of ['2027-02-30','2027-13-01']) {
    await call('pm','POST',{title:'Bad date fixture',asset_code:'QA01',site_id:data.site,schedule_unit:'month',schedule_interval:1,next_due:d},400);
    await call('planning','POST',{work_order_id:data.generated.id,planned_date:d,estimated_hours:1},400);
  }
});
await check('Pass/fail inspections reject unsupported answer values',async()=>{
  const {id}=await call('inspections/templates','POST',{title:'QA validate answers',items:[{label:'OK?',type:'passfail'}]},201);
  await call('inspections/results','POST',{template_id:id,answers:['Unknown']},400);
});
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
const element={innerHTML:'',classList:{toggle(){}},addEventListener(){},querySelector(){return null;}};
const context=vm.createContext({console,document:{getElementById:()=>element,addEventListener(){},querySelectorAll:()=>[]},window:{pulseCalendarMonth:'2027-01'},URL,URLSearchParams});
vm.runInContext(scripts.map(x=>x[1]).join('\n').replace(/^init\(\);$/m,''),context);
const ui=(code)=>vm.runInContext(code,context);
await check('All application module renderers open without runtime errors',async()=>{
  ui("user={id:'qa',role:'admin',company_id:'pulse-demo',name:'QA'}");
  for(const route of ['dashboard','mywork','calendar','orders','pm','planner','inventory','inspections','assets','requests','reports','support','migration','settings']) {
    assert.match(ui(`page='${route}';content()`),/<h[23]\b/,`route: ${route}`);
  }
});
await check('Calendar shows scheduled date instead of the work order’s creation date',async()=>{
  ui("data={orders:{orders:[{id:'WO-QA',title:'QA Calendar Job',created_at:'2026-12-04T00:00:00Z'}]},planning:{plans:[{work_order_id:'WO-QA',planned_date:'2027-01-14'}]}}");
  const out=ui('calendarPage()');
  assert.match(out,/<strong>14<\/strong><div class="pulse-event" title="QA Calendar Job">/);
});
await check('Administration offers Add User only to administrators',async()=>{
  ui("user.role='admin';settingDetail('admin')");
  assert.match(element.innerHTML,/Add User/);
  ui("user.role='manager';settingDetail('admin')");
  assert.doesNotMatch(element.innerHTML,/Add User/);
});
await check('Saved reports can reopen their original source and name',async()=>{
  ui("data.reports={reports:[{id:'r-1',name:'QA saved PM report',source:'pm'}]};page='reports';loadSavedReport('r-1')");
  assert.match(element.innerHTML,/value="QA saved PM report"/);
  assert.match(element.innerHTML,/value="pm" selected/);
});
await check('Closed planner entries cannot silently retarget scheduling',async()=>{
  ui("filterSite='a';data.orders={orders:[{id:'WO-C',status:'Closed',site_id:'a'},{id:'WO-A',status:'New',site_id:'a'}]};data.planning={plans:[{work_order_id:'WO-C',status:'Closed',planned_date:'2027-04-01',title:'QA closed'},{work_order_id:'WO-B',status:'New',planned_date:'2027-04-01',title:'Other site'}]};");
  const output=ui('plannerV15()');
  assert.match(output,/QA closed/);
  assert.doesNotMatch(output,/Other site|scheduleWO[^>]*WO-C/);
  ui("toast=(message)=>{root.innerHTML=message};scheduleWO('WO-C')");
  assert.equal(element.innerHTML,'Only active work orders can be scheduled');
});
await check('Navigation rendering honors visibility choices',async()=>{
  ui("settings.visible=['dashboard','migration']");
  const nav=ui('nav()');
  assert.match(nav,/Migration Studio/);
  assert.match(nav,/Settings/);
  assert.doesNotMatch(nav,/My Work|Support Center/);
});
console.log(failures?`${failures} failed check groups`:'All check groups passed');
process.exitCode=failures?1:0;
