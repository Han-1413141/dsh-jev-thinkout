import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { pluginDirectory } from '../src/credentials.js';
import { ProgressPipeline } from '../src/pipeline.js';
import { JevClient } from '../src/jev-client.js';
import { JEV_MODEL, JEV_ENDPOINT } from '../src/core/questions.js';
import { classifySummaries } from '../src/summary-classify.js';
import { localTopic } from '../src/local-progress.js';

const start = (turn=1) => ({type:'start', revision:1, attemptId:'s:1', turn, step:1});
const chunk = (revision,text) => ({type:'chunk', revision, attemptId:'s:1', chunk:{type:'reasoning-delta',text,index:0}});
const end = (revision,eventType='assistant/message') =>
  ({type:'end',revision,attemptId:'s:1',outcome:{kind:'committed',eventType}});
const userMessage = text => ({type:'user/message',seq:3,data:{source:{kind:'user'},content:[{type:'text',text}]}});

test('DSH paths honor a custom root, tilde and an empty override',()=>{
  const tail=path.join('plugin-data','jev-progress');
  assert.equal(pluginDirectory('  '), path.join(os.homedir(),'.dsh',tail));
  assert.equal(pluginDirectory('~/sandbox'), path.join(os.homedir(),'sandbox',tail));
  assert.equal(pluginDirectory('work'), path.resolve('work',tail));
});

test('local processing uses fixed phrases and never calls decision, translation or rewriting services',async()=>{
  let requests=0;
  const call=()=>{requests++;throw Error('unexpected request');};
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'local',client:{apiKey:'fixture',decide:call},
    translator:{resolve:call,translate:call},narrator:call});
  p.onEvent(userMessage('PRIVATE_CASE Verify requirements'));
  p.onFrame(start());
  p.onFrame(chunk(2,'梳理已知条件 PRIVATE_CASE\n比较所有可能\n核对结果\n'));
  p.onFrame(end(3));
  assert.ok(p.messages.some(m=>m.kind==='stage_summary'));
  assert.ok(p.graph.nodes.length>=3);
  p.onEvent({type:'todo/write',data:{todos:[{content:'PRIVATE_CASE',status:'in_progress'}]}});
  for (const [name,label] of [['read','读取文件'],['grep','查找内容']]) {
    p.onEvent({type:'tool/call',data:{name,callId:name,arguments:'{"path":"PRIVATE_CASE"}'}});
    assert.ok(p.snapshot().message.includes(label));
    p.onEvent({type:'tool/result',data:{message:{toolCallId:name,content:[{type:'text',text:'PRIVATE_CASE'}]}}});
    assert.equal(p.snapshot().message,'已收到工具结果');
  }
  p.onEvent({type:'assistant/message',data:{content:[{type:'text',text:'PRIVATE_CASE'}]}});
  p.onEvent({type:'turn/end',data:{reason:{kind:'completed'}}});
  await p.settle();
  assert.equal(requests,0);
  assert.equal(p.snapshot().message,'本轮已结束');
  assert.equal(p.snapshot().lightUsage.calls,0);
  assert.ok(!JSON.stringify(p.snapshot()).includes('PRIVATE_CASE'));
  assert.equal(localTopic('A blank page is 480 pixels wide.'),null);
  p.dispose();
});

test('committed assistant/attempt rolls back only the current instance even if the agent reuses its stream id',()=>{
  const make=()=>new ProgressPipeline({sessionId:'s',summaryMode:'local',client:{}});
  const first=make();
  first.onFrame(start());first.onFrame(chunk(2,'梳理任务需求\n核对结果\n'));first.onFrame(end(3));
  const snapshot=first.snapshot();first.dispose();
  const current=make();
  current.restore({...snapshot,summaryMode:'light'});
  assert.equal(current.summaryMode,'local');
  current.onFrame(start(2));current.onFrame(chunk(2,'正在调试\n核对结果\n'));
  current.onFrame(end(3,'assistant/attempt'));
  assert.ok(current.graph.nodes.filter(n=>n.turn===2).length>=2);
  assert.ok(current.graph.nodes.filter(n=>n.turn===2).every(n=>n.cancelled));
  assert.ok(current.graph.nodes.filter(n=>n.turn===1).every(n=>!n.cancelled));
  assert.ok(current.messages.filter(n=>n.turn===1).every(n=>!n.cancelled));
  current.dispose();
});

test('changing mode discards a split line and keeps consuming the same live attempt',async()=>{
  const calls=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'local',client:{apiKey:'fixture',decide:async payload=>{
    calls.push(JSON.stringify(payload));throw Error('offline fixture');
  }}});
  p.onFrame(start());p.onFrame(chunk(2,'private partial '));
  p.setSummaryMode('jev');
  p.onFrame(chunk(3,'private tail\nChecking the new feature after switching.\n'));
  await p.settle();
  assert.equal(calls.length,1);assert.doesNotMatch(calls[0],/private partial|private tail/);
  assert.match(calls[0],/Checking the new feature/);
  p.setSummaryMode('local');p.onFrame(chunk(4,'比较可行方案\n'));p.onFrame(end(5));
  await p.settle();
  assert.equal(calls.length,1);
  assert.ok(p.messages.some(m=>m.text==='正在比较可行方案'));
  p.dispose();
});

test('System Duo wire format separates a single state from named batches and isolates bad items',async()=>{
  const records=[];
  const client=new JevClient({apiKey:'fixture',onUsage:r=>records.push(r),fetchImpl:async(url,opts)=>{
    assert.equal(url,JEV_ENDPOINT);
    assert.equal(new URL(url).hostname,'app.vllm-sr.ai');
    const request=JSON.parse(opts.body);
    assert.equal(request.model,JEV_MODEL);assert.equal(opts.redirect,'error');
    const ok={model:JEV_MODEL,answers:{choice:1}};
    if (!request.states) {
      assert.equal(request.state,'one');return Response.json(ok);
    }
    assert.deepEqual(Object.keys(request).sort(),['model','states']);
    assert.equal(request.states.p0.state,'zero');
    assert.equal(request.states.p1.state,'one');
    return Response.json({model:JEV_MODEL,states:{p0:ok,p1:{...ok,model:'invalid'},p2:ok},usage:{input_tokens:32}});
  }});
  await client.decide({state:'one',questions:{}});
  const {data}=await client.decide({state:'zero',questions:{},states:{p1:{state:'one',questions:{}},p2:{state:'two'}}});
  assert.equal(data.answers.choice,1);
  assert.equal(data.states.p1.answers,undefined);
  assert.equal(data.states.p2.answers.choice,1);
  assert.equal(records.length,2);assert.equal(records[1].usage.inputTokens,32);
});

test('a malformed batch with no first item does not become a successful decision',async()=>{
  const client=new JevClient({apiKey:'fixture',fetchImpl:async()=>Response.json({model:JEV_MODEL,states:{p1:{error:'bad'}}})});
  const result=await classifySummaries(client,[{text:'I am reviewing the task.'},{text:'I am checking the output.'}]);
  assert.ok(result.items.every(item=>item.error));
});

test('default mode builds a public paraphrase and recap without retaining source, including after reload',()=>{
  const p = new ProgressPipeline({sessionId:'s',client:{apiKey:'fixture'}});
  assert.equal(p.summaryMode,'local');
  p.onFrame(start());p.onFrame(chunk(2,'结合 PRIVATE_DATA 梳理班次限制\n核对人员安排\n'));p.onFrame(end(3));
  p.onEvent({type:'turn/end',data:{reason:'completed'}});
  const saved = p.snapshot();
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE_DATA/);
  assert.ok(saved.messages.some(m=>m.kind==='stage_summary' && m.local && m.text.includes('班次分配')));
  const restored = new ProgressPipeline({sessionId:'s'});
  restored.restore({...saved,taskGoal:'PRIVATE_DATA',summaryMode:'flash'});
  assert.equal(restored.turn,1);
  assert.equal(restored.snapshot().message,'本轮已结束');
  assert.equal(restored.summaryMode,'local');
  assert.equal(restored.taskGoal,'');
  p.dispose();restored.dispose();
});

test('direct Flash mode bypasses JeV, redacts input and follows the request cap across mode changes',async()=>{
  let external=0;
  const inputs=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'flash',outputPolicy:{frequency:'less'},
    client:{apiKey:'',decide:()=>external++},translator:{resolve:()=>external++},
    narrator:async input=>{inputs.push(input);return {status:'正在核算每人活动费用',summary:'本阶段核对活动成本。'};}});
  p.onFrame(start());
  p.onFrame(chunk(2,'梳理预算约束 API_KEY=secret_fixture_key\n核对人数\n比较所有可能\n'));
  await p.settle();
  assert.equal(inputs.length,2);
  assert.doesNotMatch(JSON.stringify(inputs),/secret_fixture_key/);
  assert.ok(p.messages.some(m=>m.parts?.some(part=>part.text==='正在核算每人活动费用')));
  p.setSummaryMode('local');p.setSummaryMode('flash');
  p.onFrame(chunk(3,'分析接口，排查问题\n'));p.onFrame(end(4));
  await p.settle();
  assert.equal(inputs.length,2);assert.equal(external,0);
  p.dispose();
});

test('completed local flow uses the individual paraphrases and never asserts verification',async()=>{
  const {taskGraph}=await import('../web/graph.js');
  const {taskFlow}=await import('../web/flow-model.js');
  const p=new ProgressPipeline({sessionId:'s'});
  p.onFrame(start());p.onFrame(chunk(2,'梳理班次限制\n核对人员安排\n'));p.onFrame(end(3));
  const snapshot=p.snapshot();
  const projection=taskGraph(snapshot.graph,1,snapshot.messages);
  const model=taskFlow({...projection,historical:true});
  assert.ok(model.leaves.some(leaf=>leaf.title.includes('班次分配')));
  assert.ok(model.leaves.every(leaf=>leaf.status==='recorded'&&!leaf.title.includes('→')));
  assert.ok(model.groups.every(group=>group.status==='recorded'));
  p.dispose();
});

test('network consent cannot forward previously displayed goals, tasks, nodes or recaps',async()=>{
  const requests=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'flash',client:{apiKey:'fixture',
    decide:async body=>{requests.push(JSON.stringify(body));throw Error('fixture');}},
    narrator:async()=>({status:'正在测试 PRIVATE_PREVIOUS',summary:'旧内容 PRIVATE_PREVIOUS'})});
  p.onEvent(userMessage('预算 PRIVATE_PREVIOUS'));
  p.onFrame(start());
  p.onFrame(chunk(2,'梳理预算的具体约束和范围。\n'));
  await p.settle();
  assert.match(JSON.stringify(p.messages),/PRIVATE_PREVIOUS/);
  p.setSummaryMode('local');p.setSummaryMode('jev');
  p.onFrame(chunk(3,'Checking a public item in this new scope.\n'));
  await p.settle();
  assert.equal(requests.length,1);
  assert.doesNotMatch(requests[0],/PRIVATE_PREVIOUS/);
  assert.match(JSON.stringify(p.messages),/PRIVATE_PREVIOUS/);
  p.dispose();
});

test('same-frame Flash results respect source block and offset even in reverse completion order',async()=>{
  const resolve=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'flash',client:{apiKey:''},
    narrator:()=>new Promise(r=>resolve.push(r))});
  p.onFrame(start());
  const frame=chunk(2,'梳理预算约束\n核对人员安排\n');
  p.setOutputPolicy({frequency:'less'});
  frame.time=100;frame.chunk.index=2;
  p.onFrame(frame);
  const extra=chunk(3,'比较可行方案\n');
  extra.chunk.index=2;extra.time=101;
  p.onFrame(extra);
  assert.equal(resolve.length,2);
  resolve[1]({status:'正在核对人员安排',summary:'后段小结'});
  await Promise.resolve();
  resolve[0]({status:'正在梳理预算约束',summary:'前段小结'});
  await p.settle();
  const recap=p.messages.find(m=>m.kind==='stage_summary');
  assert.equal(recap.text,'后段小结');
  assert.equal(recap.blockIndex,2);
  assert.equal(recap.sourceOffset,frame.chunk.text.length);
  assert.equal(p.graph.nodes.at(-2).summaryMode,'flash');
  assert.equal(recap.summaryMode,'flash');
  p.dispose();
});

test('short observations retain a vocabulary-only recap when Flash returns status alone or fails',async()=>{
  for (const mode of ['local','empty','failed']) {
    let calls=0;
    const p=new ProgressPipeline({sessionId:'s',summaryMode:mode==='local'?'local':'flash',
      narrator:async()=>{
        calls++;
        if(mode==='failed')throw Error('fixture');
        return {status:'正在测算各项开支',summary:''};
      }});
    p.onEvent(userMessage('PRIVATE_GOAL 活动预算 1200 元'));
    p.onFrame(start());
    p.onFrame(chunk(2,'PRIVATE_LINE 360 + 28 * 30 + 70\n'));
    p.onFrame(end(3));
    await p.settle();
    const recaps=p.messages.filter(m=>m.kind==='stage_summary');
    assert.deepEqual(recaps.map(m=>m.text),['本阶段涉及预算分配。']);
    assert.equal(calls,mode==='local'?0:1);
    assert.doesNotMatch(JSON.stringify(p.messages.map(m=>m.text)),/PRIVATE_|1200|360/);
    assert.doesNotMatch(JSON.stringify(p.snapshot()),/PRIVATE_/);
    p.dispose();
  }
});

test('a single recognized action is enough for a local recap, an unknown topic is not',()=>{
  const p=new ProgressPipeline({sessionId:'s'});
  p.onFrame(start());
  p.onFrame(chunk(2,'An unrecognized ordinary sentence.\n'));
  assert.ok(!p.messages.some(m=>m.kind==='stage_summary'));
  p.onFrame(chunk(3,'核对结果\n'));
  assert.equal(p.messages.find(m=>m.kind==='stage_summary').text,'本阶段涉及结果核对。');
  p.dispose();
});

test('a greeting or a generic person count is not evidence of a staffing task',()=>{
  for(const goal of ['Good morning, what is 2+2?', '每个人分两颗糖，一共要多少？']){
    const p=new ProgressPipeline({sessionId:'s'});
    p.onEvent(userMessage(goal));
    p.onFrame(start());p.onFrame(chunk(2,'I should add these two numbers.\n'));p.onFrame(end(3));
    assert.ok(!p.messages.some(m=>m.kind==='stage_summary'));
    assert.doesNotMatch(JSON.stringify(p.messages),/班次分配|人员安排/);
    p.dispose();
  }
  assert.equal(localTopic('Which morning shift?').subject,'班次分配');
  assert.equal(localTopic('餐费每人 28 元，检查预算').subject,'预算分配');
});

test('the recap keeps the latest actions when a long turn enters another step',()=>{
  const p=new ProgressPipeline({sessionId:'s'});
  p.onFrame(start());p.onFrame(chunk(2,'梳理需求\n比较方案\n查阅资料\n排查问题\n'));p.onFrame(end(3));
  p.onFrame({...start(),step:2,attemptId:'s:2',revision:4});
  p.onFrame({...chunk(5,'核对结果\n整理最终答复\n'),attemptId:'s:2'});
  const recaps=p.messages.filter(m=>m.kind==='stage_summary');
  assert.equal(recaps.length,2);
  assert.equal(recaps[1].step,2);
  assert.equal(recaps[1].text,'本阶段涉及资料查阅、问题排查、结果核对、答复整理。');
  p.dispose();
});

test('a status-only rewrite stays out of local recaps and the next rewrite context',async()=>{
  const calls=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'flash',narrator:async input=>{
    calls.push(input);
    return {status:'正在检查 STATUS_MARKER',summary:''};
  }});
  p.onFrame(start());p.onFrame(chunk(2,'梳理需求\n'));
  await p.settle();
  assert.match(JSON.stringify(p.messages),/STATUS_MARKER/);
  p.onFrame(chunk(3,'核对结果\n'));
  await p.settle();
  assert.equal(calls.length,2);
  assert.doesNotMatch(JSON.stringify(calls[1]),/STATUS_MARKER/);
  const recap=p.messages.find(m=>m.kind==='stage_summary');
  assert.equal(recap.text,'本阶段涉及条件梳理、结果核对。');
  p.dispose();
});

test('a later explicit subject does not repeat the introductory topic in chat',()=>{
  const p=new ProgressPipeline({sessionId:'s'});
  p.onEvent(userMessage('书店周末排班'));
  p.onFrame(start());
  p.onFrame(chunk(2,'There are a few details in this example.\n梳理班次限制\n核对排班\n早班\n费用\n'));
  const lines=p.messages.flatMap(m=>m.parts??[]).map(part=>part.text);
  assert.equal(lines.filter(text=>text==='正在分析班次分配').length,1);
  assert.ok(lines.includes('正在核对班次分配'));
  assert.ok(lines.includes('正在分析费用明细'));
  p.dispose();
});
