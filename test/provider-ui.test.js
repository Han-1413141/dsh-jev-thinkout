import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionModeStatus, takeProviderCredentials } from '../web/canvas.js';

const providers = {clef:{configured:false}, opencode:{configured:false}};

test('new modes need explicit host and Flash support, only Cloudflare requires credentials', () => {
  for (const provider of ['clef','opencode']) {
    assert.match(decisionModeStatus(provider, undefined, true).reason, /更新/);
    assert.match(decisionModeStatus(provider, providers, undefined).reason, /Flash/);
    assert.match(decisionModeStatus(provider, providers, false).reason, /Flash/);
    const status = decisionModeStatus(provider, providers, true);
    assert.equal(status.reason, '');
    assert.equal(status.needsKey, provider === 'clef');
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
