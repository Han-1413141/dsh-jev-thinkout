import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDecisionRouter, decodeDecision, decisionRequest, selectedText } from '../src/decisions.js';
import { ProgressPipeline, statusLine } from '../src/pipeline.js';
import { combinedDecisionUsage } from '../src/screening.js';
import { apply } from '../src/host.js';

function deferred() {
  let resolve,reject;
  const promise=new Promise((ok,no)=>{resolve=ok;reject=no;});
  return {promise,resolve,reject};
}
const accountId = 'a'.repeat(32);
const fake = 'example-ephemeral-token';
function answer(mode='clef') {
  const result = {model:mode==='clef'?'clef-flash':'jev-1.13',answers:{
    activity:{type:'choice',choice:'verify',confidence:0.91},
    intent:{type:'choice',choice:'active',confidence:0.73},
    show:{type:'noul',noul:0.89},
  },usage:{input_tokens:870}};
  return mode==='clef'?{success:true,result}:result;
}
function turn(p,text,number=1,commit=true) {
  p.onEvent({type:'turn/start',data:{turn:number}});
  p.onEvent({type:'user/message',seq:10+number,
    data:{source:{kind:'user'},content:[{type:'text',text:'检查费用 ORIGINAL_GOAL'}]}});
  const frame = {attemptId:'demo',turn:number,step:1};
  p.onFrame({...frame,type:'start',revision:1});
  p.onFrame({...frame,type:'chunk',revision:2,chunk:{type:'reasoning-delta',index:0,text}});
  if(commit) {
    p.onFrame({...frame,type:'end',revision:3,outcome:{kind:'committed',eventType:'assistant/message'}});
    p.onEvent({type:'turn/end',data:{reason:{kind:'completed'}}});
  }
}
const phrase='核对场地费和印刷费，超出预算 180 元。';
const written={status:'正在核对活动费用',summary:'场地和印刷费合计超出预算 180 元。'};

test('router isolates credentials, fixed endpoints and the free model',async t=>{
  const calls=[];
  const r=createDecisionRouter({env:{},transport:async (_agent,url,key,request)=>{
    calls.push({url,key,request});
    return answer(request.model==='clef-flash'?'clef':'opencode');
  }});
  t.after(()=>r.dispose());
  await assert.rejects(r.decide('clef',phrase),{code:'missing_key'});
  assert.throws(()=>r.add('clef',{key:fake,accountId:'bad/path'}),{code:'invalid_account_id'});
  assert.throws(()=>r.add('opencode',{key:'bad\nsecret'}),{code:'invalid_provider_key'});
  r.add('clef',{accountId,key:fake});
  assert.equal((await r.decide('clef',phrase)).inputTokens,870);
  await r.decide('opencode',phrase);
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,'https://api.cloudflare.com/client/v4/accounts/'+accountId+'/ai/run/@cf/cloudflare/clef-flash');
  assert.equal(calls[0].key,fake);
  assert.equal(calls[1].url,'https://opencode.ai/inference/systemone/v1/systemone');
  assert.equal(calls[1].key,undefined);
  assert.equal(calls[1].request.model,'jev-1.13-free');
  assert.deepEqual(Object.keys(calls[0].request).sort(),['model','questions','state']);
  assert.deepEqual(r.status(),{clef:{configured:true},opencode:{configured:false},edgeone:{configured:false},qiniu:{configured:false}});
  assert.throws(()=>decisionRequest('other',phrase),{code:'invalid_provider'});
});
test('malformed decisions, unknown models, errors and invalid probabilities fail closed',()=>{
  for (const patch of [
    r=>r.success=false, r=>r.result.model='unknown', r=>r.result.answers.activity.choice='__proto__',
    r=>r.result.answers.intent.choice='possibly',r=>r.result.answers.show.noul=1.01,
    r=>delete r.result.answers.show,r=>r.result.answers.activity.error='bad',
  ]) {
    const raw=answer();patch(raw);
    assert.throws(()=>decodeDecision('clef',raw),{code:'invalid_response'});
  }
  const clef=answer();
  clef.result.answers.show.noul=0.20;
  assert.equal(decodeDecision('clef',clef).display,true);
  clef.result.answers.show.noul=0.19;
  assert.equal(decodeDecision('clef',clef).display,false);
  const raw=answer('opencode');
  raw.answers.show.noul=0.49;
  assert.equal(decodeDecision('opencode',raw).display,false);
  raw.answers.activity.choice='none';raw.answers.show.noul=1;
  assert.equal(decodeDecision('opencode',raw).display,false);
});
test('timeouts bound caller wait even when the connection does not handle abort',async t=>{
  const r=createDecisionRouter({timeoutMs:30,env:{},transport:async()=>new Promise(()=>{})});
  const keepAlive=setTimeout(()=>{},1500);
  t.after(()=>{clearTimeout(keepAlive);r.dispose();});
  const pending=r.decide('opencode',phrase);
  assert.throws(()=>r.add('opencode',{key:fake}),{code:'provider_busy'});
  await assert.rejects(pending,{code:'timeout'});
  await assert.rejects(r.decide('opencode',phrase,AbortSignal.abort()),{code:'cancelled'});
});
test('masked observation goes to one selector and Flash only after enablement', async t=>{
  const seen=[],flash=[];
  const decisions={async decide(mode,text){seen.push([mode,text]);return decodeDecision(mode,answer(mode));}};
  const p=new ProgressPipeline({sessionId:'s',decisions,narrator:async input=>{flash.push(input);return written;}});
  t.after(()=>p.dispose());
  turn(p,phrase);await p.settle();assert.equal(seen.length+flash.length,0);
  p.setSummaryMode('opencode');
  const text=phrase+' password=fixture-secret https://example.org/page test@example.org C:\\Users\\demo\\file';
  turn(p,text+'\n~~~\nprivate code line\n~~~\n',2);
  await p.settle();
  assert.equal(seen.length,1);
  assert.equal(seen[0][0],'opencode');
  assert.equal(flash.length,1);
  assert.equal(seen[0][1],flash[0].text);
  assert.doesNotMatch(JSON.stringify([seen,flash,p.snapshot()]),/fixture-secret|example\.org|Users|private code|ORIGINAL_GOAL/);
  assert.equal(p.snapshot().decisionUsage.opencode.inputTokens,870);
  assert.equal(p.stats.narrated,1);
  assert.ok(p.messages.some(m=>m.kind==='stage_summary'&&m.text.includes('180')));
  const fresh=new ProgressPipeline({sessionId:'s',decisions});
  fresh.restore(p.snapshot());
  assert.equal(fresh.summaryMode,'local');assert.equal(fresh.snapshot().decisionUsage.opencode.calls,1);
  fresh.dispose();
  assert.equal(selectedText('-----BEGIN PRIVATE KEY-----'),'');
  assert.equal(selectedText('Z'.repeat(3001)),'');
});
for(const code of ['http_401','http_429','region','timeout','invalid_response','no_flash']) {
  test('failure '+code+' keeps local progress and prevents silent retries',async t=>{
    let calls=0;
    const decisions={async decide(){calls++;if(code==='no_flash')return decodeDecision('clef',answer());
      throw Object.assign(Error('private error'),{code});}};
    const p=new ProgressPipeline({sessionId:'s',summaryMode:'clef',decisions,narrator:async()=>{throw Error('private error');}});
    t.after(()=>p.dispose());
    turn(p,phrase);await p.settle();
    assert.equal(p.summaryMode,'local');
    assert.ok(p.messages.some(m=>m.kind==='stage_summary'));
    assert.match(p.snapshot().decisionFallback,/本机/);
    assert.doesNotMatch(JSON.stringify(p.snapshot()),/private error/);
    turn(p,phrase,2);await p.settle();assert.equal(calls,1);
  });
}
test('stopping a provider discards delayed replies and unsent observations',async t=>{
  const gate=deferred();
  let calls=0;
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'clef',
    decisions:{decide:()=>gate.promise},narrator:async()=>{calls++;return written;}});
  t.after(()=>p.dispose());
  turn(p,phrase+'\n接下来检查预算上限。\n',1,false);
  p.setSummaryMode('local');
  gate.resolve(decodeDecision('clef',answer()));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,0);
  assert.equal(p.snapshot().decisionUsage.clef.calls,1);
  assert.equal(p.snapshot().decisionFallback,'');
});
test('host does not return or persist provider keys, even if an old session is switched on',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jev-decision-'));
  const endpoints=new Map(),cleanup=[];
  const connection={fetch:{register:route=>endpoints.set(route.path,route)}};
  const ctx={llm:{prepareCall(){throw Error('unexpected call');}},on:()=>{},provide:()=>{},effect:f=>cleanup.push(f()),
    inject:(_names,fn)=>fn({get:name=>name==='connection'?connection:undefined})};
  t.after(()=>{cleanup.forEach(f=>f());fs.rmSync(dir,{recursive:true,force:true});});
  await apply(ctx,{storageDir:dir,outputPolicy:{frequency:'more'}});
  async function rpc(method,payload) {
    const name='jev-progress/'+method;
    const res=await endpoints.get('/api/'+name).fetch(new Request('http://localhost/api/'+name,
      {method:'POST',body:JSON.stringify({type:'client-request',method:name,rpcId:'a',payload:{sessionId:'s',...payload}})}));
    const body=await res.json();
    assert.ok(!JSON.stringify(body).includes(fake));
    return body.result;
  }
  const first=await rpc('state',{});
  assert.equal(first.value.state,null);
  assert.equal(first.value.flashLimit,8);
  assert.equal(first.value.summaryMode,'opencode');
  assert.ok((await rpc('mode',{mode:'local'})).ok);
  await rpc('policy',{policy:{frequency:'less',strictness:'strict',worth:.8}});
  const display=await rpc('policy',{policy:{detail:'detail'}});
  assert.equal(display.value.state.outputPolicy.detail,'detail');
  assert.equal(display.value.state.outputPolicy.worth,.8);
  assert.equal(display.value.state.flashLimit,2);
  assert.equal(display.value.flashLimit,2);
  const reset=await rpc('policy',{policy:{}});
  assert.equal(reset.value.state.outputPolicy.detail,'detail');
  assert.equal(reset.value.state.flashLimit,4);
  const added=await rpc('provider-key',{provider:'clef',accountId,key:fake});
  assert.equal(added.value.decisionProviders.clef.configured,true);
  assert.equal(added.value.summaryMode,'local');
  assert.equal((await rpc('provider-key',{provider:'other',key:fake})).ok,false);
  assert.equal((await rpc('mode',{mode:'clef'})).ok,true);
  assert.equal((await rpc('provider-key',{provider:'clef',accountId,key:fake})).error.code,'provider_busy');
  const serviceState=await rpc('state',{});
  assert.equal(serviceState.value.decisionProviders.clef.configured,true);
  cleanup.splice(0).forEach(f=>f());
  for (const item of fs.readdirSync(dir,{recursive:true})) {
    const file=path.join(dir,item);
    if(fs.statSync(file).isFile())assert.ok(!fs.readFileSync(file,'utf8').includes(fake));
  }
});

test('planned status uses a single prefix and skips redundant wording',()=>{
  assert.equal(statusLine('拟核查扣款记录','active'),'拟核查扣款记录');
  assert.equal(statusLine('拟核查排班表','planned'),'拟核查排班表');
  assert.equal(statusLine('正在明确预算口径','planned'),'正在明确预算口径');
  assert.equal(statusLine('正在修改排班','planned'),'正在准备修改排班');
});

test('all filtered observations yield only a local subject, no Flash costs, with bounded calls',async t=>{
  let sent=0;
  const decisions={async decide(){return {activity:'none',display:false};}};
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',decisions,outputPolicy:{frequency:'less'},
    narrator:async()=>{sent++;return written;}});
  t.after(()=>p.dispose());
  turn(p,Array.from({length:30},(_,i)=>'第'+i+'个条目字号是 12 像素。').join('\n'));
  await p.settle();
  assert.equal(sent,0);
  assert.equal(p.snapshot().decisionUsage.opencode.calls,4);
  assert.ok(p.messages.some(m=>m.kind==='stage_summary'&&m.text.includes('费用明细')));
  assert.doesNotMatch(JSON.stringify(p.snapshot()),/字号/);
});

test('screened observations refine tool placeholders without declaring blockers', async t=>{
  const seen=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',
    decisions:{async decide(){return {activity:'research',intent:'blocked',display:true};}},
    narrator:async data=>{seen.push(data.text);return {status:'正在核对图录',summary:'新版图录提供了创作年代。'};}});
  t.after(()=>p.dispose());
  turn(p,'',1,false);
  p.onEvent({type:'tool/call',data:{name:'read',callId:'one',arguments:'{}'}});
  p.onFrame({type:'chunk',revision:3,attemptId:'demo',chunk:{type:'reasoning-delta',index:0,
    text:'正在查阅新版图录以确认创作年代。\n旧版图录中的另一项记录也需要对照。\n'}});
  await p.settle();
  assert.equal(seen.length,2);
  assert.ok(p.messages.some(m=>m.kind==='stage_summary'&&m.text.includes('新版图录')));
  assert.ok(p.graph.nodes.every(n=>n.intent!=='blocked'));
  assert.equal(p.snapshot().decisionUsage.opencode.missingUsage,2);
});
test('abandoning an attempt clears its queued items and allows a retry with the same opening paragraph',async t=>{
  const gate=deferred(),seen=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',decisions:{
    async decide(_,text){seen.push(text);if(seen.length===1)return gate.promise;return decodeDecision('opencode',answer('opencode'));}
  },narrator:async()=>written});
  t.after(()=>p.dispose());
  turn(p,[phrase,'第二项核对费用。','第三项核对费用。','第四项核对费用。',phrase,''].join('\n'),1,false);
  p.onFrame({type:'end',revision:3,attemptId:'demo',outcome:{kind:'abandoned'}});
  p.onFrame({type:'start',revision:4,attemptId:'retry',turn:1,step:1});
  p.onFrame({type:'chunk',revision:5,attemptId:'retry',chunk:{type:'reasoning-delta',index:0,text:phrase+'\n'}});
  gate.resolve({});
  await p.settle();
  assert.deepEqual(seen,[phrase,phrase]);
  assert.equal(p.stats.narrated,1);
  assert.equal(p.snapshot().decisionUsage.opencode.cancelled,1);
});

test('Flash error replays an in-flight second decision locally without another provider',async t=>{
  const gate=deferred(),delayed=deferred();
  let calls=0;
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',decisions:{
    async decide(){if(++calls===2)return delayed.promise;return decodeDecision('opencode',answer('opencode'));}
  },narrator:async()=>gate.promise});
  t.after(()=>p.dispose());
  turn(p,phrase+'\n正在比较排班的可行方案。\n');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  gate.reject(Error('private'));
  await new Promise(resolve=>setImmediate(resolve));
  delayed.resolve({});
  await p.settle();
  assert.equal(p.summaryMode,'local');
  assert.ok(p.graph.nodes.some(n=>n.activity==='compare'));
  assert.equal(calls,2);
});
test('overview aggregates known and missing counts by provider without inventing a last latency',()=>{
  const states=[{decisionUsage:{opencode:{calls:5,failures:1,cancelled:1,latencyMs:700}}},
    {decisionUsage:{opencode:{calls:2,inputTokens:80,missingUsage:1},clef:{calls:1}}},{}];
  const result=combinedDecisionUsage(states);
  assert.equal(result.clef.calls,1);
  assert.deepEqual(result.opencode,{calls:7,failures:1,cancelled:1,missingUsage:1,inputTokens:80});
});

test('permission change at a partial opening delimiter never discloses protected lines', async t=>{
  const tick=String.fromCharCode(96);
  for (const [opening,rest] of [
    ['~~~js','\nprivateMethod(orderNumber)\n~~~'],
    [tick.repeat(4),'js\n'+tick.repeat(3)+'\nprivate text\n~~~\n'+tick.repeat(4)+'extra\nprivate method\n'+tick.repeat(4)],
    ['-----BEGIN RSA PRI','VATE KEY-----\nprivate content\n-----END RSA PRIVATE KEY-----'],
  ]) {
    const sent=[];
    const p=new ProgressPipeline({sessionId:'s',decisions:{async decide(_,text){sent.push(text);return {display:false};}}});
    t.after(()=>p.dispose());
    turn(p,opening,1,false);
    p.setSummaryMode('opencode');
    p.onFrame({type:'chunk',attemptId:'demo',revision:3,chunk:{type:'reasoning-delta',index:0,text:rest+'\n'+phrase+'\n'}});
    await p.settle();
    assert.deepEqual(sent,[phrase]);
  }
});
test('a short topic still produces a recap after a tool invocation without sending a fragment',async t=>{
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'clef'});
  t.after(()=>p.dispose());
  turn(p,'',1,false);
  p.onEvent({type:'tool/call',data:{name:'read',callId:'t'}});
  p.onFrame({type:'chunk',attemptId:'demo',revision:3,chunk:{type:'reasoning-delta',index:0,text:'核对预算。\n'}});
  p.onEvent({type:'turn/end',data:{reason:{kind:'completed'}}});
  await p.settle();
  assert.equal(p.snapshot().decisionUsage.clef.calls,0);
  assert.ok(p.messages.some(m=>m.kind==='stage_summary'&&m.text.includes('费用明细')));
});
test('a classifier guess does not veto the observed status returned by Flash',async t=>{
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'clef',
    decisions:{async decide(){return {display:true,activity:'produce_files',intent:'planned'};}},
    narrator:async()=>({status:'已排好两天班次',summary:'排班表标出了一个空缺。'})});
  t.after(()=>p.dispose());
  turn(p,'两天的班次已经排进同一工作簿。');await p.settle();
  assert.ok(p.messages.some(m=>m.text==='已排好两天班次'));
  assert.ok(!p.graph.nodes.some(n=>n.intent==='reported_done'));
});
test('automatic fallback keeps local checklist status and in-flight tool identity',async t=>{
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',
    decisions:{async decide(){throw Object.assign(Error(),{code:'timeout'});}}});
  t.after(()=>p.dispose());
  turn(p,'',1,false);
  p.onEvent({type:'todo/write',data:{todos:[{content:'ORIGINAL_GOAL',status:'in_progress'}]}});
  p.onEvent({type:'tool/call',data:{name:'read',callId:'t',arguments:'ORIGINAL_GOAL'}});
  p.onFrame({type:'chunk',attemptId:'demo',revision:3,chunk:{type:'reasoning-delta',index:0,text:phrase+'\n'}});
  await p.settle();
  assert.equal(p.summaryMode,'local');
  assert.equal(p.graph.tasks[0].status,'active');
  assert.equal(p.graph.tasks[0].title,'子任务 1');
  p.onEvent({type:'tool/result',data:{message:{toolCallId:'t',isError:true}}});
  assert.equal(p.snapshot().message,'工具执行出错');
  assert.doesNotMatch(JSON.stringify(p.snapshot()),/ORIGINAL_GOAL/);
});

test('detail selection stays local, survives restore and never changes either request cap',async t=>{
  let sent=0;
  const decisions={async decide(){sent++;return decodeDecision('opencode',answer('opencode'));}};
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'opencode',decisions,narrator:async()=>written});
  const fresh=new ProgressPipeline({sessionId:'s',decisions});
  t.after(()=>{p.dispose();fresh.dispose();});
  assert.equal(p.outputPolicy.detail,'key');
  turn(p,phrase);await p.settle();
  const ledger=JSON.stringify(p.snapshot().decisionUsage);
  for(const detail of ['brief','key','detail']) {
    p.setOutputPolicy({...p.outputPolicy,detail});
    assert.equal(p.snapshot().flashLimit,4);
    assert.equal(JSON.stringify(p.snapshot().decisionUsage),ledger);
    assert.equal(p.stats.narrated,1);
  }
  fresh.restore(p.snapshot());
  assert.equal(fresh.outputPolicy.detail,'detail');
  assert.equal(fresh.summaryMode,'local');
  fresh.setOutputPolicy({detail:'unknown'});
  assert.equal(fresh.outputPolicy.detail,'key');
  assert.equal(sent,1);
});

test('local tool transitions coalesce consecutive repeats but preserve returning to a task',t=>{
  const p=new ProgressPipeline({sessionId:'s'});
  t.after(()=>p.dispose());
  p.onEvent({type:'turn/start',data:{turn:1}});
  for(const [i,name] of ['read','read','edit','read'].entries()) {
    p.onEvent({type:'tool/call',data:{name,callId:String(i)}});
  }
  const parts=p.messages.flatMap(m=>m.parts??[]);
  assert.equal(parts.length,3);
  assert.equal(new Set(parts.map(row=>row.actionId)).size,3);
  assert.deepEqual(p.graph.nodes.map(row=>row.activity),['research','implement','research']);
});

test('local and Flash selection keep different subjects of the same action',async t=>{
  for (const summaryMode of ['local','flash']) {
    let requests=0;
    const p=new ProgressPipeline({sessionId:'s',summaryMode,narrator:async()=>{requests++;return written;}});
    t.after(()=>p.dispose());
    turn(p,'先核对预算。\n再次核对预算。\n接着核对排班。\n返回核对预算。');
    await p.settle();
    const rows=p.messages.flatMap(m=>m.parts??[]).filter(row=>row.activity==='verify');
    assert.deepEqual(rows.map(r=>r.subject),['预算分配','班次分配','预算分配']);
    assert.equal(requests,summaryMode==='flash'?3:0);
  }
});

test('distinct search tools and a long sequence of edits retain all actions within the history limit',t=>{
  const p=new ProgressPipeline({sessionId:'s'});
  t.after(()=>p.dispose());
  p.onEvent({type:'turn/start',data:{turn:1}});
  const tools=['glob','grep','grep',...Array.from({length:26},(_,i)=>i%2?'edit':'read')];
  for (const [i,name] of tools.entries())p.onEvent({type:'tool/call',data:{name,callId:String(i)}});
  const rows=p.messages.flatMap(m=>m.parts??[]);
  assert.ok(p.messages.every(m=>(m.parts?.length??0)<=12));
  assert.equal(rows.length,28);
  assert.deepEqual(rows.filter(r=>r.activity==='search').map(r=>r.text),['正在查找文件','正在查找内容']);
  assert.equal(new Set(rows.map(row=>row.actionId)).size,28);
});
