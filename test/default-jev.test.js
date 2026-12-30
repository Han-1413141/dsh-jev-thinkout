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

    async function rpc(sessionId,mode,expectedError) {
      const method = 'jev-progress/' + (mode ? 'mode' : 'state');
      const response = await endpoints.get('/api/' + method).fetch(new Request('http://localhost/api/' + method, {
        method:'POST',
        body:JSON.stringify({type:'client-request',method,rpcId:'fixture',payload:{sessionId,mode}}),
      }));
      const {result} = await response.json();
      if(expectedError){
        assert.equal(result.ok,false);
        assert.equal(result.error.code,expectedError);
        return;
      }
      assert.equal(result.ok,true,JSON.stringify(result.error));
      return result.value;
    }
    return {rpc,service,flash,events};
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
