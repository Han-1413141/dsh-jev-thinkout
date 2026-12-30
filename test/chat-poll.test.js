import test from 'node:test';
import assert from 'node:assert/strict';
import { findProgressAnchor, mountProgressChat } from '../web/chat.js';

// Only the DOM operations used by the chat projection. The fixture has no
// network, polling timer, browser dependency or host session.
class Element {
  constructor(ownerDocument, tag, attrs = {}) {
    Object.assign(this, { ownerDocument, tag, attrs, children: [], nodeType: 1, dataset: {} });
  }
  getAttribute(key) { return this.attrs[key] ?? null; }
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  hasAttribute(key) { return key in this.attrs; }
  getClientRects() { return this.contents ? [] : [{}]; }
  checkVisibility() { return !this.contents; }
  matches(selector) {
    return selector.split(/,\s*/).some(part => {
      const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      return attr ? this.hasAttribute(attr[1]) && (attr[2] === undefined || attr[2] === this.attrs[attr[1]]) : this.tag === part;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  contains(node) { return node === this || !!node?.parentElement && this.contains(node.parentElement); }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get nextElementSibling() {
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  insertBefore(node, next) {
    node.remove();
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
    node.parentElement = this;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  before(node) { this.parentElement.insertBefore(node, this); }
  after(node) { this.parentElement.insertBefore(node, this.nextElementSibling); }
}

function fixture() {
  const doc = new EventTarget();
  const frames = new Map();
  const observers = new Map();
  let sequence = 0;
  doc.createElement = tag => new Element(doc, tag);
  doc.defaultView = {
    requestAnimationFrame(fn) { const id = sequence++; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(root) { this.root = root; observers.set(root, this.callback); }
      disconnect() { observers.delete(this.root); }
    },
  };
  function flush() {
    for (const [id, callback] of frames) { frames.delete(id); callback(); }
  }
  function pane(sessionId) {
    const root = new Element(doc, 'div', { 'data-conversation-session': sessionId });
    const dock = doc.createElement('div');
    const flow = new Element(doc, 'div', { 'data-chat-flow': '' });
    const group = new Element(doc, 'div', { 'data-chat-group-key': '1' });
    const row = new Element(doc, 'div', {
      'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '1',
      'data-chat-group-part': 'reasoning', 'data-chat-node-key': '14:assistant-step1:2',
    });
    const thought = new Element(doc, 'div', { 'data-variant': 'think' });
    const body = new Element(doc, 'span', { 'data-slot': 'conversation.chat.reasoning.body' });
    body.contents = true;
    const paragraphs = ['One', 'Two', 'Three'].map(textContent => Object.assign(doc.createElement('p'), { textContent }));
    root.append(flow, dock);
    flow.append(group);
    group.append(row);
    row.append(thought);
    thought.append(body);
    body.append(...paragraphs);
    const mutate = target => observers.get(root)([{ type: 'attributes', target }]);
    return { root, dock, flow, group, row, thought, body, paragraphs, mutate };
  }
  return { doc, frames, observers, flush, pane };
}

const summary = { turn: 1, step: 2, kind: 'stage_summary', id: 'sum', text: '完成检查', sourceOffset: 9 };
const snapshot = (...messages) => ({ state: { sessionId: 's', messages } });

test('a display:contents slot anchors to visible Markdown and keeps collapsed thoughts distinct', () => {
  const { pane, doc } = fixture();
  const { row, flow, body, paragraphs } = pane('s');
  const injected = new Element(doc, 'div', { 'data-jev-chat-thread': '' });
  injected.append(Object.assign(doc.createElement('p'), { textContent: 'ignore this long summary' }));
  paragraphs[0].after(injected);
  assert.equal(findProgressAnchor(flow, summary).el, paragraphs[1]);
  const collapsed = new Element(doc, 'div', { 'data-variant': 'think' });
  row.children[0].before(collapsed);
  assert.equal(findProgressAnchor(flow, summary).el, collapsed);
  assert.equal(findProgressAnchor(flow, { ...summary, blockIndex: 1 }).el, paragraphs[1]);
  body.setAttribute('hidden', 'until-found');
  assert.equal(findProgressAnchor(flow, { ...summary, blockIndex: 1 }).el, row.children[1]);
});

test('the dock supplies snapshots once, and host folds move the same summaries without duplication', () => {
  const { pane, frames, flush, observers, doc } = fixture();
  const { dock, root, group, row, paragraphs, flow, mutate } = pane('s');
  const chat = mountProgressChat(dock, { sessionId: 's' });
  assert.equal(frames.size, 0);
  const data = snapshot(...Array.from({ length: 5 }, (_, index) => ({ ...summary, id: String(index) })));
  chat.update(data);
  chat.update(structuredClone(data));
  assert.equal(frames.size, 1);
  flush();
  const thread = paragraphs[1].nextElementSibling;
  assert.ok(thread.hasAttribute('data-text-interaction-exclude'));
  assert.equal(thread.querySelectorAll('article').length, 5);
  chat.update(structuredClone(data));
  mutate(dock);
  mutate(thread);
  assert.equal(frames.size, 0);

  row.setAttribute('hidden', 'until-found');
  mutate(row);
  flush();
  assert.equal(group.nextElementSibling, thread);
  const visibleCount = () => thread.querySelectorAll('article').filter(article => !article.hidden).length;
  assert.equal(visibleCount(), 1);
  thread.querySelector('button').onclick();
  assert.equal(visibleCount(), 5);

  const disclosure = new Element(doc, 'div', { 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '1' });
  group.before(disclosure);
  group.setAttribute('hidden', 'until-found');
  mutate(group);
  flush();
  assert.equal(disclosure.nextElementSibling, thread);
  group.removeAttribute('hidden');
  row.removeAttribute('hidden');
  mutate(group);
  flush();
  assert.equal(paragraphs[1].nextElementSibling, thread);
  assert.equal(flow.querySelectorAll('[data-jev-chat-thread]').length, 1);
  chat.update({ state: null });
  assert.equal(root.querySelectorAll('article').length, 0);
  chat.dispose();
  assert.equal(observers.size, 0);
});

test('parallel occurrences stay isolated, resume after hiding and reject updates after switching', () => {
  const { pane, doc, frames, flush } = fixture();
  const left = pane('s'), right = pane('s');
  const a = mountProgressChat(left.dock, { sessionId: 's' });
  const b = mountProgressChat(right.dock, { sessionId: 's' });
  const data = snapshot(summary);
  doc.hidden = true;
  a.update(data);
  b.update(data);
  assert.equal(frames.size, 0);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  flush();
  const control = view => view.flow.querySelector('button').getAttribute('aria-controls');
  assert.notEqual(control(left), control(right));
  left.root.setAttribute('data-conversation-session', 'new');
  left.mutate(left.root);
  flush();
  assert.equal(left.flow.querySelector('article'), null);
  assert.ok(right.flow.querySelector('article'));
  a.dispose();
  a.update(data);
  b.update(snapshot({ ...summary, text: '改动' }));
  b.dispose();
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 0);
  assert.equal(right.flow.querySelector('article'), null);
});

test('each live turn shows paraphrases and the recap, then folds once and preserves manual reopening', () => {
  const { pane, flush } = fixture();
  const { dock, row, flow, group } = pane('s');
  const chat = mountProgressChat(dock, { sessionId:'s' });
  const progress = { ...summary, id:'progress', kind:'progress', text:'正在核对条件', parts:[
    { turn:1, step:2, activity:'plan', text:'正在分析班次分配' },
    { turn:1, step:2, activity:'verify', text:'正在核对条件' },
  ] };
  const state = {sessionId:'s',modeVersion:1,turn:1,running:true,messages:[progress,summary]};
  const send = () => {chat.update({configured:false,state});flush();};
  row.setAttribute('hidden','until-found');
  send();
  const visible = () => flow.querySelectorAll('article').filter(a=>!a.hidden);
  assert.equal(visible().length,3);
  assert.equal(group.nextElementSibling.querySelector('button').hidden,true);
  state.running = false;
  send();
  assert.equal(visible().length,0);
  assert.equal(flow.querySelectorAll('[data-jev-chat-thread]').length,1);
  const button = flow.querySelector('button');
  assert.equal(button.getAttribute('aria-expanded'),'false');
  assert.match(button.textContent,/阶段小结/);
  button.onclick();
  assert.equal(visible().length,3);
  state.messages.push({...summary,id:'later',text:'补充小结'});
  send();
  assert.equal(visible().length,4);
  assert.equal(flow.querySelector('button'),button);
  state.turn = 2;state.running = true;
  send();
  assert.equal(visible().length,4);
  button.onclick();
  assert.equal(visible().length,0);
  chat.dispose();
});

test('a single progress message folds at turn end even if no text changed, canceled entries stay out', () => {
  const { pane, flush } = fixture();
  const { dock, flow } = pane('s');
  const chat = mountProgressChat(dock,{sessionId:'s'});
  const state = {sessionId:'s',turn:1,running:true,messages:[summary,{...summary,id:'bad',cancelled:true}]};
  chat.update({state});flush();
  assert.equal(flow.querySelectorAll('article').length,1);
  assert.equal(flow.querySelector('article').hidden,false);
  chat.update({state:{...state,running:false}});flush();
  assert.equal(flow.querySelector('article').hidden,true);
  assert.equal(flow.querySelector('button').hidden,false);
  chat.dispose();
});

test('a manual reopen persists when DSH remounts the dock in the same document',()=>{
  const {pane,flush}=fixture();
  const first=pane('s');
  const data={state:{sessionId:'s',turn:1,running:false,messages:[summary]}};
  const a=mountProgressChat(first.dock,{sessionId:'s'});
  a.update(data);flush();first.flow.querySelector('button').onclick();a.dispose();
  const next=pane('s');
  const b=mountProgressChat(next.dock,{sessionId:'s'});
  b.update(data);flush();
  assert.equal(next.flow.querySelector('button').getAttribute('aria-expanded'),'true');
  b.dispose();
});
