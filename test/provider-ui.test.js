import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionError, sourceWarning, decisionModeStatus, progressBarLabel, takeProviderCredentials } from '../web/canvas.js';

const providers = {clef:{configured:false}, opencode:{configured:false}, edgeone:{configured:false}, qiniu:{configured:false}};

test('new modes need explicit host and Flash support, only OpenCode can run anonymously', () => {
  for (const provider of Object.keys(providers)) {
    assert.match(decisionModeStatus(provider, undefined, true).reason, /更新/);
    assert.match(decisionModeStatus(provider, providers, undefined).reason, /Flash/);
    assert.match(decisionModeStatus(provider, providers, false).reason, /Flash/);
    const status = decisionModeStatus(provider, providers, true);
    assert.equal(status.reason, '');
    assert.equal(status.needsKey, provider !== 'opencode');
    const configured = decisionModeStatus(provider, {[provider]:{configured:true}}, true);
    assert.equal(configured.needsKey, false);
    assert.equal(configured.configured, true);
  }
  for (const mode of ['local','flash','jev','light','native']) {
    assert.equal(decisionModeStatus(mode, providers, true), null);
  }
});

test('only the chosen provider gets its own fields and all inputs are cleared before RPC', () => {
  for (const provider of ['clef','opencode','legacy']) {
    const fields = {
      '.jev-account':{value:' account '},
      '.jev-token':{value:' cloud '},
      '.jev-opencode-key':{value:' open '},
    };
    const payload = takeProviderCredentials(provider, {querySelector:selector => fields[selector]});
    if (provider === 'clef') assert.deepEqual(payload, {provider, accountId:'account', key:'cloud'});
    if (provider === 'opencode') assert.deepEqual(payload, {provider, accountId:'', key:'open'});
    if (provider === 'legacy') assert.equal(payload, null);
    for (const field of Object.values(fields)) assert.equal(field.value, '');
  }
});

test('idle progress bar has no mode, price or waiting copy', () => {
  for (const mode of ['opencode', 'edgeone', 'qiniu', 'local', 'flash', 'clef', 'jev', 'native', 'light']) {
    assert.equal(progressBarLabel({running:false, turn:null, message:'等待任务'}, mode), '');
    assert.equal(progressBarLabel({}, mode), '');
  }
});

test('progress bar retains live work, completion and actionable problems', () => {
  const running = {running:true, turn:1, message:'正在核对测试结果'};
  assert.equal(progressBarLabel(running, 'opencode'), running.message);
  assert.equal(progressBarLabel({running:true}, 'flash'), '正在分析任务');
  assert.equal(progressBarLabel({turn:0, busy:true}, 'local'), '本轮已结束，正在整理进度');
  assert.equal(progressBarLabel({turn:1}, 'opencode'), '本轮已结束');
  assert.equal(progressBarLabel({issue:'连接失败'}, 'clef'), '连接失败');
  const fallback = {decisionFallback:true, message:'服务不可用'};
  assert.equal(progressBarLabel(fallback, 'local'), '本轮已退回本机 · 服务不可用');
  assert.equal(progressBarLabel(fallback, 'local', '任务进度已关闭'), '任务进度已关闭');
});

test('gateway errors distinguish regional denial from authentication, authorization and quota', () => {
  assert.match(connectionError('region'),/地区/);
  assert.match(connectionError('http_401'),/密钥/);
  assert.match(connectionError('http_403'),/权限/);
  assert.match(connectionError('http_429'),/额度/);
  assert.doesNotMatch(connectionError('private response'),/private/);
});

test('a new gateway failure is visible even when OpenCode is still blocked',()=>{
  for(const fallback of ['七牛云 Modelink认证失败，已切回本机。','腾讯云 EdgeOne请求限额已达，已切回本机。','Flash 转述暂不可用，已切回本机。']) {
    assert.equal(sourceWarning({blocked:true,fallback}),fallback);
    assert.equal(progressBarLabel({decisionFallback:fallback,message:'等待任务'},'local'),fallback);
  }
  assert.match(sourceWarning({blocked:true}),/地区/);
  assert.match(sourceWarning({missing:'qiniu'}),/七牛云/);
});
