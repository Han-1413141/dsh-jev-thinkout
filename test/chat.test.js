import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupProgressMessages,
  groupAnchoredProgress,
  mergeProgress,
  projectProgress,
  progressStepLabel,
  progressTurnLabel,
  unwrapProgressValue,
} from '../web/chat.js';

function payload(nodes, overrides = {}, valueOverrides = {}) {
  return {
    ok: true,
    value: {
      enabled: true,
      configured: true,
      ...valueOverrides,
      state: {
        sessionId: 's1',
        issue: 'http_429',
        message: '正在调用工具 secrets',
        stats: { classified: 9, failures: 2 },
        tools: [{ name: 'shell', args: 'private' }],
        graph: { lastUpdatedAt: 1_728_000_000_000, nodes },
        ...overrides,
      },
    },
  };
}

test('projects only filtered node text and keeps tool/error details out of the chat body', () => {
  const projected = projectProgress(payload([
    { id: 'n1', text: '正在实现聊天投影。', turn: 2, step: 1, phase: 'implement', intent: 'active', lastAt: 1_728_000_100_000 },
    { id: 'n2', text: '   \n  ', turn: 2, step: 1 },
  ]), { sessionId: 's1' });

  assert.equal(projected.active, true);
  assert.equal(projected.messages.length, 1);
  assert.deepEqual(
    { text: projected.messages[0].text, turn: projected.messages[0].turn, step: projected.messages[0].step },
    { text: '正在实现聊天投影。', turn: '2', step: '1' },
  );
  const serialized = JSON.stringify(projected.messages);
  assert.equal(serialized.includes('http_429'), false);
  assert.equal(serialized.includes('正在调用工具'), false);
  assert.equal(serialized.includes('shell'), false);
  assert.equal('evidence' in projected.messages[0], false);
  assert.equal('graph' in projected.messages[0], false);
});

test('associates nodes with turn and step aliases and groups without mixing turns', () => {
  const projected = projectProgress(payload([
    { id: 'a', text: '先确认需求。', turn: 2, step: 1 },
    { id: 'b', text: '再实现。', turnId: 2, stepIndex: 2 },
    { id: 'c', text: '新的轮次。', turn: 3, assistantStep: 1 },
    { id: 'd', text: '没有轮次。' },
  ]), { sessionId: 's1' });
  const groups = groupProgressMessages(projected.messages);

  assert.deepEqual(groups.map(group => [group.key, group.messages.map(message => message.text)]), [
    ['turn:2', ['先确认需求。', '再实现。']],
    ['turn:3', ['新的轮次。']],
    ['tail', ['没有轮次。']],
  ]);
  assert.equal(progressTurnLabel('2'), '第 2 轮');
  assert.equal(progressStepLabel(2), '第 2 步');
  assert.equal(progressTurnLabel('turn:opaque'), '');
  assert.equal(progressStepLabel('step:opaque'), '');
});

test('repeated polling does not duplicate a node and a merged node updates in place', () => {
  const first = projectProgress(payload([
    { id: 'n1', text: '旧文本', turn: 1, step: 1 },
    { id: 'n2', text: '第二步', turn: 1, step: 2 },
  ]), { sessionId: 's1' });
  const once = mergeProgress(null, first);
  const again = mergeProgress(once, projectProgress(payload([
    { id: 'n1', text: '旧文本', turn: 1, step: 1 },
    { id: 'n2', text: '第二步', turn: 1, step: 2 },
  ]), { sessionId: 's1' }));

  assert.equal(again.messages.length, 2);
  assert.equal(again.messages[0], once.messages[0]);
  assert.equal(again.messages[1], once.messages[1]);

  const updated = mergeProgress(again, projectProgress(payload([
    { id: 'n1', text: '新文本', turn: 1, step: 1 },
    { id: 'n2', text: '第二步', turn: 1, step: 2 },
  ]), { sessionId: 's1' }));
  assert.equal(updated.messages.length, 2);
  assert.deepEqual(updated.messages.map(message => message.text), ['新文本', '第二步']);
  assert.equal(updated.messages[0].turn, '1');
  assert.equal(updated.messages[0].step, '1');
});

test('a duplicated node id in one snapshot keeps one message with the latest text', () => {
  const projected = projectProgress(payload([
    { id: 'dup', text: '旧内容', turn: 1, step: 1 },
    { id: 'dup', text: '最新内容', turn: 1, step: 2 },
  ]), { sessionId: 's1' });
  assert.equal(projected.messages.length, 1);
  assert.equal(projected.messages[0].text, '最新内容');
  assert.equal(projected.messages[0].step, '2');
});

test('session scope is isolated and merging a different session never leaks messages', () => {
  const leaked = projectProgress(payload([
    { id: 's2n', text: '另一个会话的进度', turn: 1, step: 1 },
  ], { sessionId: 's2' }), { sessionId: 's1' });
  assert.equal(leaked.mismatch, true);
  assert.equal(leaked.active, false);
  assert.deepEqual(leaked.messages, []);

  const s1 = mergeProgress(null, projectProgress(payload([
    { id: 's1n', text: '本会话进度', turn: 1, step: 1 },
  ], { sessionId: 's1' }), { sessionId: 's1' }));
  const switched = mergeProgress(s1, projectProgress(payload([
    { id: 's2n', text: '另一个会话的进度', turn: 1, step: 1 },
  ], { sessionId: 's2' }), { sessionId: 's2' }));

  assert.deepEqual(switched.messages.map(message => message.text), ['另一个会话的进度']);
  assert.equal(switched.messages.some(message => message.text === '本会话进度'), false);
});

test('disabled or unconfigured state hides messages and clears prior UI messages', () => {
  const before = mergeProgress(null, projectProgress(payload([
    { id: 'n1', text: '旧进度', turn: 1, step: 1 },
  ]), { sessionId: 's1' }));
  for (const override of [{ enabled: false }, { configured: false }]) {
    const next = projectProgress(payload([], {}, override), { sessionId: 's1' });
    assert.equal(next.active, false);
    const merged = mergeProgress(before, next);
    assert.deepEqual(merged.messages, []);
  }
});

test('message retention is bounded and keeps the newest progress', () => {
  const nodes = Array.from({ length: 5 }, (_, index) => ({
    id: `n${index}`,
    text: `进度 ${index}`,
    turn: 1,
    step: index + 1,
  }));
  const merged = mergeProgress(null, projectProgress(payload(nodes), { sessionId: 's1' }), { maxMessages: 3 });
  assert.deepEqual(merged.messages.map(message => message.text), ['进度 2', '进度 3', '进度 4']);
});

test('unwrap accepts the RPC envelope and a failed envelope yields an inactive projection', () => {
  assert.equal(unwrapProgressValue({ ok: true, value: { enabled: true } }).enabled, true);
  assert.equal(unwrapProgressValue({ ok: false, error: { code: 'forbidden' } }), null);
  const failed = projectProgress({ ok: false, error: { code: 'forbidden', message: 'details' } }, { sessionId: 's1' });
  assert.equal(failed.active, false);
  assert.deepEqual(failed.messages, []);
});

test('summary presentation changes independently of the status icon and updates existing messages',()=>{
  const node={id:'summary',kind:'stage_summary',text:'已找到插入位置。',turn:1,step:4};
  const value=payload([node]);value.value.state.appearance='whale';value.value.state.summaryAppearance='plain';
  const before=projectProgress(value,{sessionId:'s1'});
  assert.equal(before.messages[0].summaryAppearance,'plain');
  assert.equal(before.messages[0].appearance,'whale');
  value.value.state.summaryAppearance='tagged';
  const after=mergeProgress(before,projectProgress(value,{sessionId:'s1'}));
  assert.equal(after.messages[0].summaryAppearance,'tagged');
  assert.notEqual(after.messages[0],before.messages[0]);
});

test('standard mode shares one block per folded source group; expanded mode restores source placement',()=>{
  const messages=[
    {id:'plan',kind:'plan_summary',step:1},
    {id:'finding',kind:'stage_summary',step:4},
    {id:'result',kind:'stage_summary',step:7},
  ];
  const foldedHeader={};
  const standard=groupAnchoredProgress(messages,()=>({el:foldedHeader,after:true,folded:true}));
  assert.equal(standard.length,1);
  assert.deepEqual(standard[0].messages.map(message=>message.id),['plan','finding','result']);
  assert.equal(standard[0].folded,true);
  const sourceRows=new Map(messages.map(message=>[message.step,{}]));
  const detailed=groupAnchoredProgress(messages,message=>({el:sourceRows.get(message.step),after:true}));
  assert.deepEqual(detailed.map(group=>group.messages.map(message=>message.id)),[['plan'],['finding'],['result']]);
  assert.equal(detailed.every(group=>!group.folded),true);
  // The independent task overview must not be absorbed into progress history.
  const overview={id:'overview',kind:'task_summary',step:1};
  const sameLocation=groupAnchoredProgress([overview,...messages],()=>({el:foldedHeader,after:true,folded:true}));
  assert.equal(sameLocation.length,2);
  assert.deepEqual(sameLocation[0].messages,[overview]);
});

test('session ids use the full RPC identity and a missing state clears previous summaries', () => {
  const sessionId = 's'.repeat(150);
  const value = payload([{ id: 'sum', text: '已完成检查', kind: 'stage_summary' }], { sessionId });
  const before = projectProgress(value, { sessionId });
  assert.equal(before.messages.length, 1);
  assert.equal(projectProgress(value, { sessionId: sessionId.slice(0, 120) }).mismatch, true);
  assert.deepEqual(mergeProgress(before, projectProgress({ state: null }, { sessionId })).messages, []);
});

test('a changed source time reorders a summary even if its contents are unchanged', () => {
  const summary = { id: 'sum', kind: 'stage_summary', text: '已完成检查' };
  const project = sourceAt => projectProgress(payload([], { messages: [null, { ...summary, sourceAt }] }));
  const before = project(100);
  const after = mergeProgress(before, project(200));
  assert.equal(after.messages[0].sourceAt, 200);
  assert.notEqual(before.messages[0], after.messages[0]);
});

test('recap source respects the rewrite flag and historical Flash display caches',()=>{
  for (const [extra,source] of [
    [{summaryMode:'flash'},'Flash'],
    [{summaryMode:'flash',rewritten:false},'本机'],
    [{summaryMode:'clef',rewritten:true},'Flash'],
    [{summaryMode:'opencode',rewritten:false},'本机'],
  ]) {
    const row={id:'recap-1',kind:'stage_summary',step:1,turn:1,local:true,text:'已完成费用核对。',...extra};
    const view=projectProgress(payload([],{messages:[row]}),{sessionId:'s1'});
    assert.equal(view.messages[0].summarySource,source);
  }
});

test('brief, key and detail reuse public records without mixing turns or exposing a cancelled attempt',()=>{
  const summary='重复扣款已确认。库存只减了一次。流水号有两条。';
  const rows=[
    {id:'p0',kind:'progress',activity:'verify',text:'上一轮动作',turn:1,step:1,sourceAt:20},
    {id:'p1',kind:'progress',activity:'verify',text:'核对扣款',turn:2,step:1,sourceAt:30},
    {id:'p2',kind:'progress',activity:'fix',text:'排查库存',turn:2,step:2,sourceAt:40},
    {id:'r1',kind:'stage_summary',turn:2,step:2,text:summary,sourceAt:41,local:true,rewritten:true},
    {id:'p3',kind:'progress',activity:'thinking',local:true,text:'等待',turn:2,step:3,sourceAt:42},
  ];
  const node={id:'a',turn:2,step:1,firstAt:32,local:true,rewritten:true,summaryMode:'clef',
    text:'核对流水号',summary:'发现两笔独立流水。',raw:'PRIVATE',attemptId:'PRIVATE'};
  const nodes=[node,{...node,id:'b',cancelled:true,text:'PRIVATE'},
    {...node,id:'c',rewritten:false,text:'PRIVATE'},{...node,id:'d',turn:4,text:'PRIVATE'},
    {...node,id:'e',text:'排查库存',summary}];
  const render=detail=>projectProgress(payload(nodes,{messages:rows,outputPolicy:{detail}}),{sessionId:'s1'});
  const brief=render('brief'),key=render('key'),detail=render('detail');
  assert.deepEqual(brief.messages.map(m=>m.text),['上一轮动作','排查库存','重复扣款已确认。']);
  assert.equal(key.messages.find(m=>m.kind==='stage_summary').text,'重复扣款已确认。库存只减了一次。');
  assert.ok(detail.messages.some(m=>m.text===summary));
  assert.ok(detail.messages.some(m=>m.text==='核对流水号'));
  assert.equal(detail.messages.filter(m=>m.text==='排查库存').length,1);
  assert.doesNotMatch(JSON.stringify(detail),/PRIVATE/);
  assert.equal(mergeProgress(detail,brief).messages.length,3);
  assert.equal(rows[3].text,summary);
});
test('compact recaps keep qualifications and decimal amounts intact',()=>{
  const text='现有报价 2.35 元。仅在预付时有效。第三项。';
  const view=projectProgress(payload([],{messages:[{id:'one',kind:'stage_summary',turn:1,text}],outputPolicy:{detail:'brief'}}));
  assert.equal(view.messages[0].text,'现有报价 2.35 元。仅在预付时有效。');
  assert.equal(view.messages[0].fullRecap,text);
});

test('key view keeps separate payment and inventory actions plus their findings in source order',()=>{
  const nodes=['扣款','库存'].map((workItem,i)=>({id:String(i),local:true,rewritten:true,turn:1,step:1,
    activity:'verify',workItem,phase:'verify',sourceAt:30+i,text:'核对'+workItem,summary:workItem+'有差异。'}));
  const last=nodes[1];
  const messages=[{...last,kind:'progress'}, {...last,id:'r',kind:'stage_summary',text:last.summary}];
  const project=detail=>projectProgress(payload(nodes,{messages,outputPolicy:{detail}})).messages.map(row=>row.text);
  for(const mode of ['key','detail'])assert.deepEqual(project(mode),['核对扣款','扣款有差异。','核对库存','库存有差异。']);
  assert.deepEqual(project('brief'),['核对库存','库存有差异。']);
});
test('routine local topics stay in detail; compact views preserve limitations and sentence boundaries',()=>{
  const render=(text,detail)=>projectProgress(payload([],{messages:[
    {turn:1,sourceAt:1,id:'n',text,kind:'stage_summary'},
    {turn:1,sourceAt:2,id:'t',kind:'stage_summary',text:'本阶段涉及预算分配。',local:true,rewritten:false}
  ],outputPolicy:{detail}})).messages.map(m=>m.text);
  assert.deepEqual(render('第一项。\n第二项。\n第三项。','key'),['第一项。第二项。']);
  assert.deepEqual(render('修复已上线。尚未通过回归测试。','brief'),['修复已上线。尚未通过回归测试。']);
  assert.deepEqual(render('报价 2.35 元。库存充足。但仅限预付。','key'),['报价 2.35 元。但仅限预付。']);
  assert.equal(render('汇总已更新。','detail').length,2);
});

test('a proposed check remains an action and never hides the last concrete finding',()=>{
  const base={turn:1,step:1,phase:'verify',local:true,rewritten:true,workItem:'流水',activity:'verify'};
  const nodes=[
    {...base,id:'a',sourceAt:1,text:'核对扣款',summary:'发现两笔扣款。'},
    {...base,id:'b',sourceAt:2,text:'整理核查项',summary:'拟核查重试是否复用了同一请求标识。'},
  ];
  const messages=[{...nodes[1],kind:'progress'}, {...nodes[1],id:'r',kind:'stage_summary',text:nodes[1].summary}];
  const render=detail=>projectProgress(payload(nodes,{messages,outputPolicy:{detail}})).messages.map(m=>m.text);
  for(const level of ['brief','key'])assert.deepEqual(render(level),['发现两笔扣款。','整理核查项']);
  assert.ok(render('detail').includes(nodes[1].summary));
  for (const level of ['brief','key']) {
    for (const fact of ['拟核查重试，但尚未收到流水。','计划任务重复执行了两次。','计划已取消，预算超支 30 元。']) {
      messages[1].text=fact;
      assert.ok(render(level).includes(fact));
    }
    messages[1].text='拟核查扣款是否已完成。';
    assert.ok(render(level).includes('发现两笔扣款。'));
  }
});
