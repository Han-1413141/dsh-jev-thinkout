import test from 'node:test';
import assert from 'node:assert/strict';
import {ProgressPipeline} from '../src/pipeline.js';
import {asksForVerificationPlan,guardVerification,plannedVerification,verificationLabel} from '../src/verification.js';

function submit(p,goal,excerpt,turn=1) {
  p.onEvent({type:'turn/start',data:{turn}});
  p.onEvent({type:'user/message',seq:turn,data:{source:{kind:'user'},content:[{type:'text',text:goal}]}});
  const frame={turn,step:1,attemptId:'test-'+turn};
  p.onFrame({...frame,type:'start',revision:1});
  p.onFrame({...frame,type:'chunk',revision:2,chunk:{type:'reasoning-delta',index:0,text:excerpt}});
  p.onFrame({...frame,type:'end',revision:3,outcome:{kind:'committed',eventType:'assistant/message'}});
  p.onEvent({type:'turn/end',data:{reason:{kind:'completed'}}});
}

test('verification planning is recognized without changing genuine runs or unrelated actions',()=>{
  assert.equal(asksForVerificationPlan('复盘结账故障，说明怎么验证修复。'),true);
  for(const sample of ['计划验证重试是否只扣一次。','尚未执行回归测试。','建议在预发布环境验证。','How to verify the fix?','The tests have not yet started.'])
    assert.equal(plannedVerification(sample,'verify','active'),true,sample);
  for(const sample of ['已实际运行回归测试，12 条通过。','正在核对库存。','已验证重放不会重复扣款。','We ran the tests and 4 passed.'])
    assert.equal(plannedVerification(sample,'verify','planned',true),false,sample);
  assert.equal(plannedVerification('正在读取订单文件。','research','active',true),false);
  assert.equal(plannedVerification('核对库存。','verify','planned'),true);
  assert.deepEqual(guardVerification('正在验证修复','一共扣款 98 元。回归测试已通过。尚未运行压测。',true,'verify'),
    {status:verificationLabel,summary:'一共扣款 98 元。尚未运行压测。'});
});

for(const summaryMode of ['local','flash','opencode','clef','edgeone','qiniu']) {
  test(summaryMode+' keeps proposed replay tests out of active and completed claims',async t=>{
    const requests=[];
    const p=new ProgressPipeline({sessionId:'s',summaryMode,
      decisions:{async decide(){return {display:true,activity:'verify',intent:'active'};}},
      narrator:async input=>{
        requests.push(input.intent);
        return {status:'正在验证修复后的重复请求、超时重放及一致性',summary:'已验证重放不再扣款。',workItem:'重试检查'};
      }});
    t.after(()=>p.dispose());
    submit(p,'PRIVATE_GOAL 用短文说明怎么验证修复。','验证修复效果：同一请求重放两次，检查扣款次数和库存是否一致。');
    await p.settle();
    const snap=JSON.stringify(p.snapshot());
    assert.match(snap,/正在规划验证步骤/);
    assert.doesNotMatch(snap,/PRIVATE_GOAL|正在验证修复|已验证重放|正在核对条件/);
    assert.deepEqual(requests,summaryMode==='local'?[]:['planned']);
    assert.ok(p.graph.nodes.some(n=>n.intent==='planned'));
    assert.equal(p.snapshot().summaryAppearance,'tagged');
  });
}

test('a later real verification can replace planning without leaking the previous request',async t=>{
  const seen=[];
  const p=new ProgressPipeline({sessionId:'s',summaryMode:'flash',narrator:async input=>{
    seen.push(input.intent);
    return {status:'正在核对库存',summary:''};
  }});
  t.after(()=>p.dispose());
  submit(p,'怎么验证库存？','先核对库存和扣款记录。');await p.settle();
  submit(p,'检查库存。','正在核对库存和扣款记录。',2);await p.settle();
  assert.deepEqual(seen,['planned','active']);
  assert.ok(p.graph.nodes.some(n=>n.turn===2&&n.text==='正在核对库存'));
});

test('proposal recaps do not upgrade a guessed cause to a finding',()=>{
  const filtered=guardVerification('已定位重复扣款与库存差异原因',
    '复盘中确认重试未校验幂等键是根因；两笔记录仍需核查。网关因未校验幂等键，导致重复扣款。测试尚未实际执行。',
    true,'fix',true);
  assert.equal(filtered.status,'正在梳理可能原因');
  assert.equal(filtered.summary,'两笔记录仍需核查。测试尚未实际执行。');
  assert.equal(guardVerification('拟核查银行流水','可能是超时导致重试。',true,'verify',true).summary,'可能是超时导致重试。');
  assert.equal(guardVerification('正在规划回归测试，已通过','已通过。',true,'verify',true).status,verificationLabel);
});

test('a test case is not necessarily a plan and acceptance criteria are not a result',()=>{
  assert.equal(asksForVerificationPlan('核对费用。不要调用工具。'),false);
  for(const sentence of ['测试已通过但尚未部署。','计划中的测试已通过。']) {
    assert.equal(guardVerification('拟核查库存',sentence,true,'verify').summary,'');
  }
  const negative='数据已读取，文件尚未生成和检查。正在规划导出并核对总数。';
  assert.equal(guardVerification('正在梳理计划',negative,true,'plan').summary,negative);
  assert.equal(guardVerification('拟核查库存','暂未运行验证，测试已通过。',true,'verify').summary,'');
  for(const sample of ['已验证 12 个测试用例，全部通过。','已运行回归测试，结果符合预期行为。','已运行 12 条测试用例，全部通过。','We ran 12 test cases. All passed.']) {
    assert.equal(plannedVerification(sample,'verify','reported_done',true),false,sample);
  }
  assert.equal(plannedVerification('验收标准：测试通过，库存与订单一致。','verify','active',true),true);
  assert.deepEqual(guardVerification('正在检查扣款结果','检查已通过。',true,'plan',true),
    {status:verificationLabel,summary:''});
});

for (const summaryMode of ['opencode','clef','edgeone','qiniu']) {
  test(summaryMode+' falls back to the same local plan without persisting the source',async t=>{
    let calls=0;
    const p=new ProgressPipeline({sessionId:'s',summaryMode,
      decisions:{async decide(){throw Object.assign(Error(),{code:'timeout'});}},
      narrator:async()=>{calls++;}});
    t.after(()=>p.dispose());
    submit(p,'修复重复扣款。','PRIVATE_CHECK 下一步计划验证退款是否重复。');
    await p.settle();
    assert.equal(p.summaryMode,'local');
    assert.equal(calls,0);
    const snap=JSON.stringify(p.snapshot());
    assert.match(snap,/正在规划验证步骤/);
    assert.doesNotMatch(snap,/PRIVATE_CHECK|正在核对条件/);
  });
}
