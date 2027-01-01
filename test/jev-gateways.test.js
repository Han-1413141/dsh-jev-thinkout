import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/core/redact.js';
import { createDecisionRouter, decodeDecision, providerError, selectedText } from '../src/decisions.js';
import { createNarrator } from '../src/narrator.js';
import { ProgressPipeline } from '../src/pipeline.js';
import { combinedDecisionUsage } from '../src/screening.js';

const gateways = [
  { mode:'edgeone', url:'https://ai-gateway.edgeone.link/v1/systemone',
    key:'fixture-edge-key', model:'@makers/jev', responseModel:'jev-1.13.0' },
  { mode:'qiniu', url:'https://api.qnaigc.com/v1/systemone',
    key:'fixture-qiniu-key', model:'jev-1.14', responseModel:'jev-1.14' },
];
const observation = '正在核对场地费，实际支出比预算多 180 元。';
const probe = '准备核对测试记录。';

function answer(model, score = 0.9, tokens = 125) {
  return {model, answers:{
    activity:{type:'choice', choice:'verify', confidence:0.91},
    intent:{type:'choice', choice:'active', confidence:0.87},
    show:{type:'noul', noul:score},
  }, usage:{input_tokens:tokens}};
}

function routerFor(t, transport, env = {}) {
  const router = createDecisionRouter({env, transport});
  t.after(() => router.dispose());
  return router;
}

test('Jev gateway keys stay on their own fixed endpoints and outside request bodies', async t => {
  const requests = [];
  const router = routerFor(t, async (_, url, key, body) => {
    requests.push({url,key,body});
    return answer(gateways.find(g => g.url === url)?.responseModel);
  }, {
    JEV_EDGEONE_API_KEY:'fixture-edge-key', MAKERS_MODELS_KEY:'fixture-alias-key',
    JEV_QINIU_API_KEY:'fixture-qiniu-key', JEV_OPENCODE_API_KEY:'fixture-oc-key',
  });
  for (const {mode,url,key,model} of gateways) {
    const result = await router.decide(mode, observation);
    assert.deepEqual(result, {activity:'verify',intent:'active',display:true,probability:0.9,inputTokens:125});
    const request = requests.at(-1);
    assert.equal(request.url, url);
    assert.equal(request.key, key);
    assert.deepEqual(Object.keys(request.body).sort(), ['model','questions','state']);
    assert.equal(request.body.model, model);
    assert.equal(request.body.state, observation);
    const {activity,intent,show} = request.body.questions;
    assert.deepEqual([activity.type,intent.type,show.type], ['choice','choice','noul']);
  }
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify([router.status(),requests.map(r => r.body)]), /fixture-/);
});

test('the Makers alias only enables EdgeOne and a missing gateway key never triggers transport', async t => {
  const calls = [];
  const transport = async (_, url, key) => {
    calls.push([url,key]);
    return answer('jev-1.13.0');
  };
  const qiniuOnly = routerFor(t, transport, {JEV_QINIU_API_KEY:'fixture-qiniu-key'});
  await assert.rejects(qiniuOnly.check('edgeone'), {code:'missing_key'});
  const router = routerFor(t, transport, {MAKERS_MODELS_KEY:'fixture-alias-key'});
  await assert.rejects(router.decide('qiniu', observation), {code:'missing_key'});
  await router.decide('edgeone', observation);
  await router.decide('opencode', observation);
  assert.deepEqual(calls, [
    [gateways[0].url,'fixture-alias-key'],
    ['https://opencode.ai/inference/systemone/v1/systemone',undefined],
  ]);
});

test('valid-looking answers from unsupported models cannot pass screening', () => {
  for (const {mode,responseModel} of gateways) {
    for (const model of [undefined, [responseModel], 'clef-flash', 'jev-1.999.999', 'jev-1.13-free',
      ...(mode === 'qiniu' ? ['jev-1.13.0','@makers/jev'] : [])]) {
      assert.throws(() => decodeDecision(mode, answer(model)), {code:'invalid_response'});
    }
  }
});

test('only explicit regional errors count, never quota, access or free-form text', () => {
  assert.equal(providerError(451), 'region');
  assert.equal(providerError(403, {error:{type:'RegionError'}}), 'region');
  assert.equal(providerError(400, {code:'unsupported_country_region_territory'}), 'region');
  assert.equal(providerError(403, {error:{code:'region_blocked'}}), 'region');
  for (const status of [400,401,402,403,429,500]) {
    const body = {error:{type:'access_denied',message:'RegionError unsupported_region'}};
    assert.equal(providerError(status,body), 'http_' + status);
  }
  assert.equal(providerError(429, {error:{type:'RegionError'}}), 'http_429');
});

test('only a successful fixed OpenCode check unblocks further observations', async t => {
  const calls = [];
  let errorCode = 'http_403', model = 'jev-1.13.0';
  const router = routerFor(t, async (_, url, key, body) => {
    calls.push([body.model,body.state]);
    if (body.model === 'jev-1.14') return answer('jev-1.14');
    if (errorCode) throw Object.assign(Error('private gateway response'), {code:errorCode, key});
    return answer(model);
  }, {JEV_QINIU_API_KEY:'fixture-qiniu-key', JEV_OPENCODE_API_KEY:'fixture-oc-key'});
  await assert.rejects(router.decide('opencode', observation), {code:'http_403',message:'http_403'});
  assert.equal(router.openCodeBlocked(), false);
  errorCode = 'region';
  await assert.rejects(router.decide('opencode', observation), error => {
    assert.equal(error.code, 'region');
    assert.equal(error.message, 'region');
    assert.doesNotMatch(JSON.stringify(error), /private|fixture-/);
    return true;
  });
  errorCode = null;
  router.add('opencode', {key:'fixture-new-key'});
  await assert.rejects(router.decide('opencode', '不要发送此段内容'), {code:'region'});
  await router.check('qiniu');
  assert.equal(router.openCodeBlocked(), true);
  model = 'jev-1.14';
  await assert.rejects(router.check('opencode'), {code:'invalid_response'});
  await assert.rejects(router.decide('opencode', observation), {code:'region'});
  model = 'jev-1.13.0';
  await router.check('opencode');
  assert.equal(router.openCodeBlocked(), false);
  await router.decide('opencode', observation);
  assert.deepEqual(calls, [
    ['jev-1.13-free',observation], ['jev-1.13-free',observation], ['jev-1.14',probe],
    ['jev-1.13-free',probe], ['jev-1.13-free',probe], ['jev-1.13-free',observation],
  ]);
});

test('a late successful observation cannot undo an OpenCode region block', async t => {
  let calls = 0, release;
  const inFlight = new Promise(resolve => { release = resolve; });
  const router = routerFor(t, async () => {
    if (++calls === 1) return inFlight;
    throw Object.assign(Error('private response'), {code:'region'});
  });
  const late = router.decide('opencode', observation);
  await assert.rejects(router.decide('opencode', '正在核对第二笔费用。'), {code:'region'});
  await assert.rejects(router.check('opencode'), {code:'provider_busy'});
  release(answer('jev-1.13.0'));
  await late;
  assert.equal(router.openCodeBlocked(), true);
  await assert.rejects(router.decide('opencode', observation), {code:'region'});
  assert.equal(calls, 2);
});

async function finishTurn(pipeline, text) {
  pipeline.onEvent({type:'turn/start',data:{turn:1}});
  pipeline.onEvent({type:'user/message',seq:1,
    data:{source:{kind:'user'},content:[{type:'text',text:'检查费用 PRIVATE_GOAL'}]}});
  const frame = {attemptId:'demo',turn:1,step:1};
  pipeline.onFrame({...frame,type:'start',revision:1});
  pipeline.onFrame({...frame,type:'chunk',revision:2,chunk:{type:'reasoning-delta',index:0,text}});
  pipeline.onFrame({...frame,type:'end',revision:3,outcome:{kind:'committed',eventType:'assistant/message'}});
  pipeline.onEvent({type:'turn/end',data:{reason:{kind:'completed'}}});
  await pipeline.settle();
  return pipeline.snapshot();
}

for (const {mode,model,key,responseModel} of gateways) {
  test(mode + ' screens two lines, forwards only the accepted one to Flash and separates usage', async t => {
    const trace = [], inputs = [];
    const detail = '明细表的字号为 12 像素。';
    const decisions = routerFor(t, async (_, url, auth, body) => {
      trace.push([body.model,body.state]);
      return body.state === detail ? answer(responseModel,0.49,50) : answer(responseModel,0.50,125);
    });
    decisions.add(mode,{key});
    const narrator = createNarrator({
      async prepareCall(config) {
        return {config, async *stream(request) {
          const input = JSON.parse(request.messages[0].content[0].text);
          inputs.push(input);
          trace.push([request.model,input.observation]);
          yield {type:'text-delta',text:JSON.stringify({status:'正在核对活动费用',summary:'场地费超出预算 180 元。'})};
          yield {type:'usage',usage:{inputTokens:27,outputTokens:11}};
          yield {type:'finish',reason:{kind:'stop'}};
        }};
      },
    }, {onUsage:record => pipeline.lightUsage.add(record)});
    const pipeline = new ProgressPipeline({sessionId:'demo',summaryMode:mode,decisions,narrator});
    t.after(() => pipeline.dispose());
    const state = await finishTurn(pipeline, detail + '\n' + observation + ' https://private.example/file');
    const masked = observation + ' [链接]';
    assert.deepEqual(trace, [[model,detail],[model,masked],['deepseek-flash',masked]]);
    assert.doesNotMatch(JSON.stringify([inputs,state]), /PRIVATE_GOAL|private\.example|字号|fixture-/);
    assert.equal(state.summaryMode, mode);
    assert.equal(state.stats.classified, 2);
    assert.equal(state.stats.suppressed, 1);
    assert.equal(state.stats.narrated, 1);
    assert.ok(state.messages.some(m => m.kind === 'stage_summary' && m.text.includes('场地费超出预算 180 元')));
    const usage = combinedDecisionUsage([state]);
    assert.deepEqual(usage[mode], {calls:2,failures:0,cancelled:0,missingUsage:0,inputTokens:175});
    for (const other of Object.keys(usage)) if (other !== mode) assert.equal(usage[other].calls, 0);
    assert.equal(state.lightUsage.successful, 1);
    assert.equal(state.lightUsage.totalTokens, 38);
  });

  test(mode + ' returns to local progress without publishing gateway errors or calling Flash', async t => {
    let calls = 0, rewrites = 0;
    const decisions = routerFor(t, async () => {
      calls++;
      throw Object.assign(Error('PRIVATE_RESPONSE ' + key), {code:'PRIVATE_FAILURE'});
    });
    decisions.add(mode,{key});
    const pipeline = new ProgressPipeline({sessionId:'demo',summaryMode:mode,decisions,narrator:async () => {rewrites++;}});
    t.after(() => pipeline.dispose());
    const state = await finishTurn(pipeline, observation + '\n正在核对第二笔费用。');
    assert.equal(calls, 1);
    assert.equal(rewrites, 0);
    assert.equal(state.summaryMode, 'local');
    assert.equal(state.decisionUsage[mode].failures, 1);
    assert.match(state.decisionFallback, /无法连接.*本机/);
    assert.doesNotMatch(JSON.stringify(state), /PRIVATE_|fixture-/);
  });
}

test('a failed key check sends only the probe and never replaces a working Jev credential', async t => {
  for(const {mode,key,url,responseModel} of gateways) {
    const seen=[];
    const router=routerFor(t,async (_,endpoint,token,body)=>{
      seen.push([endpoint,token,body.state]);
      if(token==='fixture-replacement') throw Object.assign(Error('private'),{code:'http_401'});
      return answer(responseModel);
    });
    router.add(mode,{key});
    await assert.rejects(router.verifyKey(mode,{key:'fixture-replacement'}),{code:'http_401'});
    await router.decide(mode,observation);
    assert.deepEqual(seen,[[url,'fixture-replacement',probe],[url,key,observation]]);
  }
});

test('gateway credential aliases are masked even when their values are short',()=>{
  for (const name of ['MAKERS_MODELS_KEY','JEV_EDGEONE_API_KEY','JEV_QINIU_API_KEY']) {
    const value='fixture-abcd1234';
    const fields={[name]:value};
    for (const line of [name+'='+value,JSON.stringify(fields),'$env:'+name+'="'+value+'"']) {
      assert.doesNotMatch(selectedText(line),/fixture-abcd/);
      assert.match(selectedText(line),/REDACTED/);
    }
    assert.equal(redact(fields)[name],'[REDACTED]');
  }
});
