import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../src/host.js';
import { StateStore } from '../src/state-store.js';

function fixture(t) {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinkout-default-'));
  const cleanup = [];
  for(const name of ['CLOUDFLARE_API_TOKEN','JEV_EDGEONE_API_KEY','MAKERS_MODELS_KEY','JEV_QINIU_API_KEY','JEV_OPENCODE_API_KEY']) {
    const saved=process.env[name];
    delete process.env[name];
    t.after(()=>{if(saved===undefined)delete process.env[name];else process.env[name]=saved;});
  }
  const close = () => cleanup.splice(0).forEach(fn => fn());
  t.after(() => {
    close();
    fs.rmSync(storageDir, { recursive:true, force:true });
  });

  async function start(config = {}, available = true) {
    close();
    const events = new Map(), endpoints = new Map(), flash = [];
    const connection = {fetch:{register:route => endpoints.set(route.path,route)}};
    let service;
    const llm = available ? {
      async prepareCall(config) {
        return {config, async *stream(request) {
          flash.push({config, input:JSON.parse(request.messages[0].content[0].text)});
          yield {type:'text-delta', text:JSON.stringify({
            status:'正在核对活动费用', summary:'场地和印刷费合计超出预算 180 元。',
          })};
          yield {type:'finish', reason:{kind:'stop'}};
        }};
      },
    } : {};
    await apply({
      llm,
      inject:([name],bind) => { if (name === 'connection') bind({get:() => connection}); },
      on:(name,fn) => events.set(name,fn),
      provide:(_,value) => {service = value;},
      effect:fn => cleanup.push(fn()),
    }, {storageDir, ...config});

    function request(sessionId,action,payload={}) {
      const method = 'jev-progress/' + action;
      return endpoints.get('/api/' + method).fetch(new Request('http://localhost/api/' + method, {
        method:'POST',
        body:JSON.stringify({type:'client-request',method,rpcId:'fixture',payload:{sessionId,...payload}}),
      }));
    }
    async function call(sessionId,action,payload,expectedError) {
      const response = await request(sessionId,action,payload);
      assert.equal(response.status,200);
      const {result} = await response.json();
      if(expectedError){
        assert.deepEqual(result,{ok:false,error:{code:expectedError}});
        return;
      }
      assert.equal(result.ok,true,JSON.stringify(result.error));
      return result.value;
    }
    const rpc = (id,mode,error) => call(id,mode ? 'mode' : 'state',{mode},error);
    return {rpc,call,request,service,flash,events};
  }
  return {start, close, store:new StateStore(storageDir)};
}

const human = (text,seq) => ({
  type:'user/message', seq, data:{source:{kind:'user'},content:[{type:'text',text}]},
});

for (const model of ['deepseek-v4-flash', 'deepseek-v4-pro']) {
  test(model + ' uses OpenCode then paid Flash on the first request without a mode RPC', async t => {
    const {rpc,service,events,flash} = await fixture(t).start();
    const session = {id:'new',log:[human('PRIVATE_HISTORY',1)]};
    assert.equal((await rpc(session.id)).summaryMode,'opencode');
    assert.equal(flash.length,0);
    const emit = event => events.get('session/event')(session,event);
    emit({type:'turn/start',data:{turn:2}});
    emit(human('检查活动费用 PRIVATE_QUERY',2));
    emit({type:'request/header',data:{header:{config:{provider:'deepseek-official',model}}}});
    const pipeline = service.sessions.get(session.id);
    assert.equal(pipeline.summaryMode,'opencode');
    assert.equal(pipeline.goalSeq,2);

    const seen = [];
    pipeline.screening.router = {async decide(provider,text) {
      seen.push({provider,text});
      return {display:true,activity:'verify',intent:'active',inputTokens:12};
    }};
    const frame = data => events.get('agent/assistant-stream')({
      agent:{session},frame:{attemptId:'demo',turn:2,step:1,...data},
    });
    frame({type:'start',revision:1});
    frame({type:'chunk',revision:2,chunk:{type:'reasoning-delta',index:0,text:'核对场地费和印刷费，超出预算 180 元。'}});
    frame({type:'end',revision:3,outcome:{kind:'committed',eventType:'assistant/message'}});
    emit({type:'turn/end',data:{reason:{kind:'completed'}}});
    await pipeline.settle();

    assert.deepEqual(seen.map(item => item.provider),['opencode']);
    assert.deepEqual(flash.map(item => item.config.model),['deepseek-flash']);
    assert.equal(flash[0].input.observation,seen[0].text);
    assert.doesNotMatch(JSON.stringify({seen,flash}),/PRIVATE_HISTORY|PRIVATE_QUERY/);
    assert.ok(pipeline.messages.some(m => m.kind === 'stage_summary' && m.text.includes('180')));
  });
}

test('stopping one chat survives restart and cache eviction; reopening is explicit', async t => {
  const {start,close,store} = fixture(t);
  const first = await start();
  assert.equal((await first.rpc('paused')).summaryMode,'opencode');
  assert.equal((await first.rpc('paused','local')).summaryMode,'local');
  first.service.get('active').changed();
  close();
  fs.rmSync(store.filename('paused'), {force:true});
  const second = await start();
  assert.equal((await second.rpc('paused')).summaryMode,'local');
  assert.equal(second.service.get('paused').summaryMode,'local');
  assert.equal((await second.rpc('active')).summaryMode,'opencode');
  assert.equal((await second.rpc('other')).summaryMode,'opencode');
  assert.equal((await second.rpc('paused','opencode')).summaryMode,'opencode');
  assert.equal((await start()).service.get('paused').summaryMode,'opencode');
});

test('old display cache and provider failure do not silently restart online processing', async t => {
  const {start,store} = fixture(t);
  store.schedule({sessionId:'old',summaryMode:'opencode',modeVersion:1,presentation:'stage-summary-v3',
    graph:{nodes:[]},messages:[]});
  store.flush();
  const first = await start();
  assert.equal((await first.rpc('old')).summaryMode,'local');
  assert.equal(first.service.get('old').summaryMode,'local');
  const failed = first.service.get('failed');
  assert.equal(failed.summaryMode,'opencode');
  failed.screening.fallback('http_429');
  assert.equal(failed.summaryMode,'local');
  const second = await start();
  assert.equal((await second.rpc('failed')).summaryMode,'local');
  assert.equal(second.service.get('failed').summaryMode,'local');
});

test('disabled host or absent Flash capability never starts online', async t => {
  const {start} = fixture(t);
  for (const [config,available] of [[{enabled:false},true],[{naturalSummaries:false},true],[{},false]]) {
    const {rpc,service} = await start(config,available);
    const initial=await rpc('new');
    assert.equal(initial.summaryMode,'local');
    assert.equal(initial.flashAvailable,false);
    await rpc('new','opencode','narrator_unavailable');
    assert.equal(service.get('new').summaryMode,'local');
  }
});

test('bounded cache eviction preserves local and unreadable history as stop markers',async t=>{
  const {store,start}=fixture(t);
  for(const [id,body] of [['legacy',{modeVersion:1}],['local',{modeVersion:2,defaultJev:false}],['broken',null]]) {
    const file=store.filename(id);
    fs.writeFileSync(file,body ? JSON.stringify({...body,sessionId:id}) : '{');
    fs.utimesSync(file,1,1);
  }
  for(let n=0;n<32;n++)store.schedule({sessionId:'fresh-'+n,modeVersion:2,defaultJev:true,
    presentation:'stage-summary-v3',messages:[],graph:{nodes:[]}});
  store.flush();
  const {rpc}=await start();
  for(const id of ['legacy','local','broken']){
    assert.equal(fs.existsSync(store.filename(id)),false);
    assert.equal((await rpc(id)).summaryMode,'local');
  }
  assert.equal((await rpc('fresh-20')).summaryMode,'opencode');
});

test('a default needs explicit consent and only supports local or a decision provider',async t=>{
  const {start,store}=fixture(t);
  const {rpc,call,request}=await start();
  assert.equal((await rpc('new')).defaultSource,'opencode');
  assert.equal((await rpc('new','local')).defaultSource,'opencode');
  for(const mode of ['flash','native','light','jev']){
    assert.equal((await request('new','mode',{mode,makeDefault:true})).status,400);
  }
  assert.equal((await request('new','mode',{mode:'local',makeDefault:'true'})).status,400);
  assert.equal(fs.existsSync(store.defaultFile),false);
  assert.equal((await call('new','mode',{mode:'local',makeDefault:true})).defaultSource,'local');
  assert.equal((await call('new','mode',{mode:'flash',makeDefault:false})).defaultSource,'local');
  assert.equal((await rpc('other')).summaryMode,'local');
  const next=await start();
  assert.equal(next.service.get('fresh').summaryMode,'local');
  assert.equal((await next.call('fresh','mode',{mode:'opencode',makeDefault:true})).defaultSource,'opencode');
  assert.equal((await next.rpc('new')).summaryMode,'local');
});

test('a cached usage overview keeps the requesting chat and its own active source',async t=>{
  const {rpc,call}=await fixture(t).start();
  await rpc('paused','local');
  const first=await call('paused','overview');
  assert.equal(first.summaryMode,'local');
  const other=await call('other','overview');
  assert.equal(other.state.sessionId,'other');
  assert.equal(other.state.summaryMode,'opencode');
  assert.equal(other.summaryMode,other.state.summaryMode);
  assert.equal(other.defaultSource,'opencode');
});

for(const provider of ['clef','edgeone','qiniu']){
  test(provider+' defaults apply to new chats only and never persist credentials',async t=>{
    const {start,close,store}=fixture(t);
    const first=await start();
    await first.rpc('stopped','local');
    await first.rpc('original','opencode');
    await first.call('setup','mode',{mode:provider,makeDefault:true},'missing_key');
    assert.equal(fs.existsSync(store.defaultFile),false);
    const key='example-private-'+provider+'-token';
    const accountId='b'.repeat(32);
    async function configure(host) {
      const verify=provider!=='clef';
      if (verify) {
        const router=host.service.get('setup').screening.router;
        router.verifyKey=async(mode,auth)=>{
          assert.equal(mode,provider);
          assert.equal(auth.key,key);
        };
      }
      return host.call('setup','provider-key',{provider,key,accountId,verify});
    }
    const added=await configure(first);
    assert.equal(added.decisionProviders[provider].configured,true);
    assert.equal(added.defaultSource,'opencode');
    const chosen=await first.call('setup','mode',{mode:provider,makeDefault:true});
    assert.equal(chosen.defaultSource,provider);
    assert.equal(chosen.summaryMode,provider);
    assert.equal((await first.call('fresh-overview','overview')).summaryMode,provider);
    assert.equal(JSON.stringify([added,chosen]).includes(key),false);
    assert.deepEqual(JSON.parse(fs.readFileSync(store.defaultFile,'utf8')),{mode:provider});
    await first.call('setup','provider-key',{provider,key,accountId},'provider_busy');
    assert.equal(first.service.get('new').summaryMode,provider);
    assert.equal(first.service.get('original').summaryMode,'opencode');
    assert.equal(first.service.get('stopped').summaryMode,'local');
    close();
    for(const name of fs.readdirSync(store.directory)){
      const content=fs.readFileSync(path.join(store.directory,name),'utf8');
      assert.ok(!content.includes(key) && !content.includes(accountId));
    }
    const second=await start();
    const missing=await second.rpc('without-key');
    assert.equal(missing.defaultSource,provider);
    assert.equal(missing.summaryMode,'local');
    assert.equal(second.service.get('without-key').summaryMode,'local');
    await configure(second);
    for(const id of ['setup','new','stopped','without-key']){
      assert.equal(second.service.get(id).summaryMode,'local');
    }
    assert.equal(second.service.get('original').summaryMode,'opencode');
    assert.equal(second.service.get('with-key').summaryMode,provider);
    const unavailable=await start({},false);
    await configure(unavailable);
    assert.equal(unavailable.service.get('no-flash').summaryMode,'local');
    await unavailable.rpc('no-flash',provider,'narrator_unavailable');
  });
}

test('an evicted OpenCode chat does not opt in to a different new-chat default',async t=>{
  const {start,store}=fixture(t);
  const first=await start();
  await first.rpc('old','opencode');
  fs.utimesSync(store.filename('old'),1,1);
  for(let n=0;n<32;n++)store.schedule({sessionId:'push-'+n});
  store.flush();
  assert.equal(fs.existsSync(store.filename('old')),false);
  assert.equal(store.sourceFor('old',store.read('old'),'clef'),'opencode');
  assert.equal(store.sourceFor('new',store.read('new'),'clef'),'clef');
  store.setPaused('old',true);
  assert.equal(store.sourceFor('old',store.read('old'),'clef'),'local');
});

test('invalid defaults stay local and a failed default write cannot prevent a stop',async t=>{
  const {start,store}=fixture(t);
  for(const value of ['{', '{"mode":"flash"}','{}']){
    fs.writeFileSync(store.defaultFile,value);
    const {rpc}=await start();
    assert.equal((await rpc('new')).summaryMode,'local');
  }
  fs.unlinkSync(store.defaultFile);
  const {call,rpc,service}=await start();
  assert.equal(service.get('first').summaryMode,'opencode');
  fs.mkdirSync(store.defaultFile);
  await call('first','mode',{mode:'local',makeDefault:true},'default_save_failed');
  assert.equal((await rpc('first')).summaryMode,'local');
  assert.equal((await rpc('first')).defaultSource,'opencode');
  assert.equal((await (await start()).rpc('first')).summaryMode,'local');
});

test('provider-check sends only the provider and admits only public failure codes',async t=>{
  const {rpc,call,service,flash}=await fixture(t).start();
  await rpc('private-id','local');
  const router=service.get('private-id').screening.router;
  const seen=[];
  let failure;
  router.check=async (...args)=>{
    seen.push(args);
    if(failure)throw Object.assign(Error('private response'),{code:failure});
    return {text:'private response'};
  };
  const payload={provider:'edgeone',text:'private request',key:'private key'};
  assert.deepEqual(await call('private-id','provider-check',{provider:'flash'}),{probeError:'invalid_provider'});
  const checked=await call('private-id','provider-check',payload);
  assert.deepEqual(seen,[['edgeone']]);
  assert.doesNotMatch(JSON.stringify(checked),/private (request|response|key)/);
  assert.equal(checked.summaryMode,'local');
  assert.equal(checked.defaultSource,'opencode');
  for(const code of ['region','http_401','http_402','http_403','http_429','invalid_response',
    'timeout','network','missing_key','provider_busy','invalid_provider']){
    failure=code;
    assert.deepEqual(await call('private-id','provider-check',payload),{probeError:code});
  }
  failure='http_500';
  assert.deepEqual(await call('private-id','provider-check',payload),{probeError:'provider_check_failed'});
  assert.equal(flash.length,0);
});

test('a region block prevents new automatic OpenCode sessions until an explicit check succeeds',async t=>{
  const {rpc,call,service}=await fixture(t).start();
  const initial=service.get('failed');
  const router=initial.screening.router;
  let blocked=true;
  router.openCodeBlocked=()=>blocked;
  router.check=async provider=>{if(provider==='opencode')blocked=false;};
  initial.screening.fallback('region');
  const state=await rpc('blocked');
  assert.equal(state.openCodeBlocked,true);
  assert.equal(state.defaultSource,'opencode');
  assert.equal(state.summaryMode,'local');
  assert.equal(service.get('blocked').summaryMode,'local');
  await rpc('blocked','opencode','region');
  assert.equal((await call('failed','provider-check',{provider:'clef'})).openCodeBlocked,true);
  const checked=await call('failed','provider-check',{provider:'opencode'});
  assert.equal(checked.openCodeBlocked,false);
  assert.equal(checked.summaryMode,'local');
  assert.equal((await rpc('blocked')).summaryMode,'local');
  assert.equal(service.get('after-check').summaryMode,'opencode');
  assert.equal((await rpc('failed','opencode')).summaryMode,'opencode');
});

test('verifying a gateway key reports a safe diagnostic, leaves the mode unchanged and never invokes Flash',async t=>{
  const {rpc,call,service,flash}=await fixture(t).start();
  await rpc('draft','local');
  const router=service.get('draft').screening.router;
  const payload={provider:'edgeone',key:'fixture-verified-key',verify:true};
  router.verifyKey=async()=>{throw Object.assign(Error('private response'),{code:'http_401'});};
  assert.deepEqual(await call('draft','provider-key',payload),{probeError:'http_401'});
  assert.equal(router.status().edgeone.configured,false);
  router.verifyKey=async(mode,{key})=>{assert.equal(mode,'edgeone');assert.equal(key,payload.key);};
  const value=await call('draft','provider-key',payload);
  assert.equal(value.decisionProviders.edgeone.configured,true);
  assert.equal(value.summaryMode,'local');
  assert.equal(value.defaultSource,'opencode');
  assert.doesNotMatch(JSON.stringify(value),/fixture-verified-key/);
  assert.equal(flash.length,0);
});

test('the first-use guide persists dismissal without consenting, probing or resetting preferences',async t=>{
  const {start,store}=fixture(t);
  let host=await start();
  assert.equal((await host.rpc('welcome')).showWelcome,true);
  assert.deepEqual(await host.call('welcome','dismiss-welcome'),{saved:true});
  assert.equal(fs.existsSync(store.defaultFile),false);
  assert.equal(fs.statSync(store.welcomeFile).size,0);
  assert.equal(host.service.sessions.size,0);
  host=await start();
  const state=await host.rpc('another');
  assert.equal(state.showWelcome,false);
  assert.equal(state.summaryMode,'opencode');
  assert.equal(state.openCodeBlocked,false);
});

test('choosing a source completes setup once, including when a default already exists',async t=>{
  const {start,store}=fixture(t);
  const host=await start();
  const state=await host.call('setup','mode',{mode:'local',makeDefault:true});
  assert.equal(state.showWelcome,false);
  fs.unlinkSync(store.welcomeFile);
  assert.equal((await (await start()).rpc('new')).showWelcome,false);
});

test('an empty offline chat stays offline after an OpenCode connection test succeeds',async t=>{
  const {rpc,call,service,flash}=await fixture(t).start();
  const router=service.get('other').screening.router;
  let blocked=true;
  router.openCodeBlocked=()=>blocked;
  router.check=async()=>{blocked=false;};
  assert.equal((await rpc('empty')).summaryMode,'local');
  assert.equal(service.sessions.has('empty'),false);
  const value=await call('empty','provider-check',{provider:'opencode'});
  assert.equal(value.openCodeBlocked,false);
  assert.equal(value.summaryMode,'local');
  assert.equal((await rpc('empty')).summaryMode,'local');
  assert.equal(service.get('empty').summaryMode,'local');
  assert.equal((await rpc('new')).summaryMode,'opencode');
  assert.equal(flash.length,0);
});

test('domestic gateway credentials cannot skip verification through the legacy RPC',async t=>{
  const {call,service}=await fixture(t).start();
  const router=service.get('setup').screening.router;
  for (const provider of ['edgeone','qiniu']) {
    for (const verify of [false,undefined,'true']) {
      await call('setup','provider-key',{provider,key:'example-test-key',verify},'verification_required');
      assert.equal(router.status()[provider].configured,false);
    }
  }
});
