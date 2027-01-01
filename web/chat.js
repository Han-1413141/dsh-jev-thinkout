import { progressIcon, uiIcon } from './icons.js';

/**
 * UI-only JeV progress messages.
 *
 * This module never writes to the host session or model context. It projects
 * the read-only `/api/jev-progress/state` response into plain chat-like DOM
 * siblings, using DSH's conversation and chat flow attributes. The pure
 * projection, merge, and grouping functions stay independent from the DOM so
 * they can be tested under Node.
 */

export const JEV_CHAT_LABEL = 'j';
export const JEV_CHAT_MAX_MESSAGES = 200;
const JEV_CHAT_MAX_TEXT = 4000;
const JEV_CHAT_TURN_FIELDS = ['turn', 'turnId', 'turnSeq', 'turnIndex', 'turnKey'];
const JEV_CHAT_STEP_FIELDS = ['step', 'stepIndex', 'stepId', 'assistantStep', 'stepSeq'];

/** Convert a scalar or small key object into a stable display key. */
function chatScalar(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' ? null : text.slice(0, 120);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (value !== null && typeof value === 'object') {
    for (const key of ['id', 'key', 'seq', 'index', 'number']) {
      if (value[key] === undefined) continue;
      const inner = chatScalar(value[key]);
      if (inner !== null) return inner;
    }
  }
  return null;
}

function chatField(object, names) {
  if (object === null || typeof object !== 'object') return null;
  for (const name of names) {
    const key = chatScalar(object[name]);
    if (key !== null) return key;
  }
  return null;
}

function chatNodeTurn(node) {
  const direct = chatField(node, JEV_CHAT_TURN_FIELDS);
  if (direct !== null) return direct;
  return chatField(node?.location, ['turn', 'turnId', 'turnSeq']);
}

function chatNodeStep(node) {
  const direct = chatField(node, JEV_CHAT_STEP_FIELDS);
  if (direct !== null) return direct;
  return chatField(node?.location, ['step', 'stepIndex', 'stepId']);
}

function chatHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function chatMessageId(node, index, text) {
  const explicit = chatField(node, ['id', 'nodeId']);
  return explicit ?? `node:${index}:${chatHash(text)}`;
}

function chatTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
}

function chatStateRevision(state) {
  const graphTime = chatTime(state?.graph?.lastUpdatedAt);
  return graphTime ?? chatTime(state?.lastUpdatedAt);
}

function emptyProjection(sessionId) {
  return {
    enabled: false,
    configured: false,
    active: false,
    sessionId,
    stateSessionId: null,
    hasState: false,
    mismatch: false,
    revision: null,
    messages: [],
  };
}

/**
 * Unwrap either the RPC envelope or its already-unwrapped `value`.
 * A failed envelope is treated as no data.
 */
export function unwrapProgressValue(payload) {
  if (payload === null || typeof payload !== 'object') return null;
  if (payload.ok === false) return null;
  if (payload.ok === true) {
    return payload.value !== null && typeof payload.value === 'object' ? payload.value : null;
  }
  return payload;
}

// Work only with public records. The viewer never starts a new request.
function chatSourceOrder(a,b) {
  return (Number(chatNodeTurn(a))-Number(chatNodeTurn(b))) ||
    ((a.sourceAt??a.time??a.at??a.firstAt??0)-(b.sourceAt??b.time??b.at??b.firstAt??0)) ||
    (Number(a.step??0)-Number(b.step??0)) ||
    (Number(a.blockIndex??0)-Number(b.blockIndex??0)) ||
    (Number(a.sourceOffset??0)-Number(b.sourceOffset??0)) ||
    (Number(a.kind==='stage_summary')-Number(b.kind==='stage_summary'));
}

function routineRecap(row) {
  if(!row.local || row.kind!=='stage_summary')return false;
  const text=String(row.text??'').trim();
  if(!row.rewritten && row.summaryMode!=='flash' && /^本阶段涉及/.test(text))return true;
  // Flash may repeat a proposed check as a finding. Keep mixed summaries
  // that also state a result, limitation or blocker.
  const proposal=/^(?:拟|计划|准备|下一步|接下来)(?:先)?(?:核查|核对|查阅|检查|验证|复核|梳理|说明|在\s*\d+\s*字内)/u;
  if(!proposal.test(text))return false;
  // A conditional question such as “核查是否已完成” reports no result.
  const statement=text.replace(/(?:是否|有无|能否)已/g,'');
  return !/(?:已|发现|表明|显示|仍未|未能|尚|受阻|失败|无法|缺少|但|却|然而|[。！？]\s*\S)/u.test(statement);
}

function briefRows(rows) {
  const latest=new Map();
  for(const row of rows) {
    const key=JSON.stringify([chatNodeTurn(row),row.kind==='progress'?'action':'recap']);
    const previous=latest.get(key);
    if(previous?.kind==='stage_summary' && row.kind!=='stage_summary')continue;
    if(previous && row.activity==='thinking' && previous.activity!=='thinking')continue;
    if(!previous || previous.activity==='thinking' ||
       (row.kind==='stage_summary' && previous.kind!=='stage_summary') || chatSourceOrder(previous,row)<=0)latest.set(key,row);
  }
  return [...latest.values()].sort(chatSourceOrder);
}

function chatDetailRows(rows,state) {
  const level=state.outputPolicy?.detail ?? 'key';
  const detailed=level==='detail';
  const visible=rows.filter(row=>row && (detailed || !routineRecap(row)));
  const active=visible.filter(row=>!row.cancelled && !row.canceled);
  const brief=level==='brief';
  if(!Array.isArray(state.graph?.nodes))return brief?briefRows(active):visible;
  const identity=row=>JSON.stringify([chatNodeTurn(row),row.kind,String(row.text??'').trim()]);
  const action=row=>JSON.stringify([chatNodeTurn(row),row.activity,row.workItem||row.subject]);
  const stage=row=>JSON.stringify([chatNodeTurn(row),row.step,row.phase,row.workItem]);
  const seen=new Set(active.map(identity));
  const actions=new Set(active.filter(r=>r.kind==='progress').map(action));
  const stages=new Set(active.filter(r=>r.kind==='stage_summary').map(stage));
  const present=new Set(active.map(row=>chatNodeTurn(row)));
  const more=[];
  // Preserve different objects of the same activity. Detailed view can
  // also display earlier distinct rewrites of that same object.
  for(const node of [...state.graph.nodes].reverse()) {
    const oldRewrite=node?.rewritten==null && !!node?.summary && ['flash','clef','opencode','edgeone','qiniu'].includes(node?.summaryMode);
    if(!node?.local || !(node.rewritten===true || oldRewrite) || node.cancelled || !present.has(chatNodeTurn(node)))continue;
    for (const [kind,text] of [['progress',node.text],['stage_summary',node.summary]]) {
      if (typeof text!=='string'||!text.trim())continue;
      if(!detailed) {
        if(kind==='progress' && (brief || !node.workItem || actions.has(action(node))))continue;
        if(kind==='stage_summary' && (!node.phase || stages.has(stage(node))))continue;
      }
      const row={id:'detail/'+kind+'/'+node.id,kind,text,turn:node.turn,step:node.step,
        local:true,rewritten:true,phase:node.phase,intent:node.intent,
        sourceAt:node.sourceAt,blockIndex:node.blockIndex,sourceOffset:node.sourceOffset,at:node.firstAt};
      if(!detailed && routineRecap(row))continue;
      const key=identity(row);
      if(seen.has(key))continue;
      seen.add(key);
      if(kind==='progress')actions.add(action(node));
      else stages.add(stage(node));
      more.push(row);
    }
  }
  if(brief)return briefRows([...active,...more]);
  return more.length?[...visible,...more].sort(chatSourceOrder):visible;
}

function visibleRecap(text,level) {
  if(level==='detail')return text;
  // Keep qualifying sentences even when they follow incidental detail.
  const sentences=text.trim().split(/(?<=[。！？][”」』]?)[ \t\n]*|\n+/u).map(line=>line.trim()).filter(Boolean);
  const condition=/^(?:但|不过|然而|实际上|除非|仅|只在|只有|前提|不代表|并不|仍|尚|暂未|未|需|不能|无法|还有待|注意|受限|须)/;
  const retained=[sentences[0]];
  const limits=sentences.slice(1).filter(line=>condition.test(line));
  if(limits.length)retained.push(limits.join('；').replace(/。；/gu,'，'));
  else if(level!=='brief' && sentences[1])retained.push(sentences[1]);
  const preview=retained.join('');
  if(preview.length>90) {
    const extra=preview.search(/；\s*(?:拟|下一步|之后|接下来|建议|计划|可通过|准备)/u);
    if(extra>12 && !/仅限|必须|除非|尚未|否则|前提/.test(preview.slice(extra)))return preview.slice(0,extra)+'。';
  }
  return preview || text;
}

/**
 * Read-only projection of the filtered progress graph. Only `node.text` is
 * copied into the message body; tool evidence, translation failures, issue
 * text, stats, and raw reasoning never enter this shape.
 *
 * @param {unknown} payload RPC envelope or `{enabled,configured,state}` value.
 * @param {{sessionId?: string}} [options]
 * @returns {object}
 */
export function projectProgress(payload, { sessionId = '' } = {}) {
  const wantedSession = typeof sessionId === 'string' ? sessionId : '';
  const value = unwrapProgressValue(payload);
  if (value === null) return emptyProjection(wantedSession);

  const enabled = value.enabled !== false;
  const configured = value.configured !== false;
  const state = value.state !== null && typeof value.state === 'object' ? value.state : null;
  const stateSessionId = typeof state?.sessionId === 'string' ? state.sessionId : chatScalar(state?.sessionId);
  const mismatch = Boolean(wantedSession && stateSessionId && stateSessionId !== wantedSession);
  const result = {
    enabled,
    configured,
    active: enabled && (configured || state?.modeVersion === 1) && !mismatch,
    sessionId: wantedSession || stateSessionId || '',
    stateSessionId,
    hasState: state !== null,
    mismatch,
    revision: chatStateRevision(state),
    authoritative: Array.isArray(state?.messages),
    running:state?.running,
    turn:chatNodeTurn(state),
    presentation: state?.presentation,
    summaryAppearance:(state?.summaryAppearance??value.summaryAppearance)==='tagged'?'tagged':'plain',
    appearance:['orbit','whale','native','none'].includes(state?.appearance??value.appearance)?state?.appearance??value.appearance:'whale',
    messages: [],
  };
  if (!result.active || state === null) return result;

  // Messages retain every displayed update even when graph stages merge.
  // One progress report can contain several distinct activities. Only project
  // the accepted, public text of each part, never the source excerpt.
  let nodes = Array.isArray(state.messages) ? state.messages.flatMap(node => {
    if (node?.kind !== 'progress' || !Array.isArray(node.parts) || !node.parts.length) return [node];
    return node.parts.map((part, index) => ({
      ...part, kind:'progress', id:node.id + '/' + (part.actionId || part.activity || index),
      cancelled:node.cancelled || part.cancelled,
    }));
  }) : state.graph?.nodes;
  if (!Array.isArray(nodes)) return result;
  if (result.authoritative) nodes=chatDetailRows(nodes,state);
  const latestProgress=nodes.findLast(node=>node&&(node.kind==='progress'||!node.kind)&&!node.cancelled);

  const positions = new Map();
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node === null || typeof node !== 'object') continue;
    const rawText = typeof node.text === 'string' ? node.text.replace(/\r\n?/g, '\n').trim() : '';
    if (rawText === '') continue;
    const fullText=rawText.slice(0,JEV_CHAT_MAX_TEXT);
    const text=node.kind==='stage_summary' ? visibleRecap(fullText,state.outputPolicy?.detail) : fullText;
    const id = chatMessageId(node, index, text);
    const turn = chatNodeTurn(node);
    const step = chatNodeStep(node);
    const message = {
      id,
      local:node.local===true,
      placeholder:node.local===true && node.activity==='thinking',
      kind:['task_summary','plan_summary','stage_summary'].includes(node.kind)?node.kind:'progress',
      sessionId: result.sessionId,
      turn,
      step,
      groupKey: turn === null ? 'tail' : `turn:${turn}`,
      text,
      canceled: node.cancelled === true || node.canceled === true,
      phase: typeof node.phase === 'string' ? node.phase.slice(0, 32) : '',
      intent: typeof node.intent === 'string' ? node.intent.slice(0, 32) : '',
      time: chatTime(node.at) ?? chatTime(node.lastAt) ?? chatTime(node.firstAt),
      sourceAt:chatTime(node.sourceAt),sourceOffset:node.sourceOffset,blockIndex:node.blockIndex,
      appearance:result.appearance,summaryAppearance:result.summaryAppearance,
      animate:state.running===true&&node===latestProgress&&!node.cancelled&&
        (state.turn==null||String(node.turn)===String(state.turn))&&
        (state.goalSeq==null||node.goalSeq===state.goalSeq)&&['active','planned'].includes(node.intent),
    };
    if (text!==fullText)message.fullRecap=fullText;
    if (message.kind==='stage_summary' && node.local) {
      // Older display caches have no rewritten flag. In 0.6 only the
      // returned Flash recap had the flash summaryMode on a local record.
      const rewritten=node.rewritten ?? (node.summaryMode==='flash');
      message.summarySource=rewritten?'Flash':'本机';
    }
    const duplicate = positions.get(id);
    if (duplicate === undefined) {
      positions.set(id, result.messages.length);
      result.messages.push(message);
    } else {
      // A merged/continued node keeps its original position, latest text wins.
      result.messages[duplicate] = message;
    }
  }
  return result;
}

/** Numeric turn label, or '' for opaque host ids. */
export function progressTurnLabel(turn) {
  if (turn === null || turn === undefined) return '';
  const text = String(turn);
  const number = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(number) ? `第 ${number} 轮` : '';
}

/** Numeric step label, or '' for opaque host ids. */
export function progressStepLabel(step) {
  if (step === null || step === undefined) return '';
  const text = String(step);
  const number = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(number) ? `第 ${number} 步` : '';
}

function sameProgressMessage(left, right) {
  return left.id === right.id &&
    left.kind === right.kind && left.local === right.local && left.placeholder === right.placeholder &&
    left.sessionId === right.sessionId &&
    left.text === right.text && left.fullRecap===right.fullRecap &&
    left.turn === right.turn &&
    left.step === right.step &&
    left.canceled === right.canceled &&
    left.phase === right.phase &&
    left.intent === right.intent &&
    left.sourceAt === right.sourceAt &&
    left.sourceOffset === right.sourceOffset &&
    left.blockIndex === right.blockIndex &&
    left.appearance === right.appearance &&
    left.summaryAppearance === right.summaryAppearance && left.summarySource === right.summarySource &&
    left.animate === right.animate &&
    left.time === right.time;
}

function boundedMax(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : JEV_CHAT_MAX_MESSAGES;
}

/**
 * Merge polling snapshots without duplicating a node. Messages are append-only
 * within a session; a node that disappears from the bounded graph stays in the
 * transcript, and a node with the same id is updated in place.
 *
 * @param {object|null} previous
 * @param {object|null} next
 * @param {{maxMessages?: number}} [options]
 * @returns {object|null}
 */
export function mergeProgress(previous, next, { maxMessages = JEV_CHAT_MAX_MESSAGES } = {}) {
  if (next === null || typeof next !== 'object') return previous ?? null;
  const limit = boundedMax(maxMessages);
  if (next.active === false || next.mismatch === true || next.hasState === false) {
    return { ...next, messages: [] };
  }
  if (previous === null || typeof previous !== 'object' || previous.sessionId !== next.sessionId) {
    return { ...next, messages: next.messages.slice(-limit) };
  }
  if(next.authoritative) {
    const prior=new Map(previous.messages.map(message=>[message.id,message]));
    return {...next,messages:next.messages.slice(-limit).map(message=>
      prior.has(message.id)&&sameProgressMessage(prior.get(message.id),message)?prior.get(message.id):message)};
  }

  const byId = new Map();
  const order = [];
  for (const message of previous.messages) {
    if (!byId.has(message.id)) order.push(message.id);
    byId.set(message.id, message);
  }
  for (const message of next.messages) {
    if (!byId.has(message.id)) order.push(message.id);
    const prior = byId.get(message.id);
    byId.set(message.id, prior !== undefined && sameProgressMessage(prior, message) ? prior : message);
  }
  const messages = [];
  for (const id of order) {
    const message = byId.get(id);
    if (message !== undefined && message.sessionId === next.sessionId) messages.push(message);
  }
  return { ...next, messages: messages.slice(-limit) };
}

/** Group projected messages by their host turn; no-turn messages share `tail`. */
export function groupProgressMessages(messages) {
  const groups = [];
  const byKey = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    const key = message.groupKey || (message.turn === null ? 'tail' : `turn:${message.turn}`);
    let group = byKey.get(key);
    if (group === undefined) {
      group = { key, turn: message.turn ?? null, messages: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.messages.push(message);
  }
  return groups;
}

function chatMeta(message) {
  if(message.kind==='task_summary')return '';
  const parts = [];
  const phase={understand:'确认条件',research:'查阅资料',plan:'制定方案',implement:'制作与实现',verify:'检查结果',debug:'处理问题',deliver:'整理交付'};
  const intent={planned:'准备开始',active:'进行中',reported_done:'完成说明',blocked:'遇到阻碍'};
  if(phase[message.phase])parts.push(phase[message.phase]);
  if(intent[message.intent])parts.push(intent[message.intent]);
  if(parts.length) {
    if(message.canceled)parts.push('已中断');
    return parts.join(' · ');
  }
  const turn = progressTurnLabel(message.turn);
  if (turn !== '') parts.push(turn);
  const step = progressStepLabel(message.step);
  if (step !== '') parts.push(step);
  if (message.canceled) parts.push('已中断');
  return parts.join(' · ');
}

function chatClock(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function createMessageElement(doc, message) {
  const article = doc.createElement('article');
  article.className = 'jev-chat-message';
  article.setAttribute('data-jev-chat-message', '');
  article.setAttribute('data-jev-chat-id', message.id);

  const avatar = doc.createElement('span');
  avatar.className = 'jev-chat-avatar';
  avatar.setAttribute('aria-hidden', 'true');

  const main = doc.createElement('div');
  main.className = 'jev-chat-main';
  const head = doc.createElement('div');
  head.className = 'jev-chat-head';
  const label = doc.createElement('span');
  label.className = 'jev-chat-label';
  label.textContent = 'JeV';
  label.title='JeV 整理的工作进度';
  label.setAttribute('role','img');
  label.setAttribute('aria-label','JeV 工作进度');
  const meta = doc.createElement('span');
  meta.className = 'jev-chat-meta';
  const time = doc.createElement('time');
  time.className = 'jev-chat-time';
  const body = doc.createElement('div');
  body.className = 'jev-chat-body';
  const text = doc.createElement('p');
  text.className = 'jev-chat-text';
  const nativeTag=doc.createElement('span');nativeTag.className='jev-native-tag';
  nativeTag.innerHTML='思考<span class="jev-native-separator">·</span>';

  head.append(label, meta, time);
  body.append(nativeTag,text);
  main.append(head, body);
  article.append(avatar, main);
  return { article, meta, time, text, avatar, nativeTag };
}

function updateMessageElement(parts, message) {
  const article = parts.article;
  article.setAttribute('data-jev-kind',message.kind);
  const appearance=message.appearance??'orbit';
  if(article.dataset.jevAppearance!==appearance)parts.avatar.innerHTML=progressIcon(appearance);
  article.dataset.jevAppearance=appearance;
  article.dataset.jevSummaryAppearance=message.summaryAppearance??'plain';
  article.dataset.jevAnimate=message.animate?'true':'false';
  parts.nativeTag.hidden=appearance!=='native'||message.kind!=='progress';
  setText(parts.text, message.text);
  parts.text.title=message.fullRecap??'';
  const meta = {task_summary:'任务',plan_summary:'方案',progress:'进展',stage_summary:'小结'}[message.kind]??'';
  setText(parts.meta, meta);
  const description=message.summarySource?'阶段小结 · '+message.summarySource:meta;
  parts.meta.title=description;
  parts.meta.setAttribute('aria-label',description);
  article.setAttribute('aria-label',description);
  parts.meta.hidden = meta === '';
  const clock = chatClock(message.time);
  setText(parts.time, clock);
  parts.time.hidden = clock === '';
  if (clock !== '') parts.time.dateTime = new Date(message.time).toISOString();
  else parts.time.removeAttribute('datetime');
  if (article.getAttribute('data-jev-chat-turn') !== (message.turn ?? '')) {
    article.setAttribute('data-jev-chat-turn', message.turn ?? '');
  }
  if (article.getAttribute('data-jev-chat-step') !== (message.step ?? '')) {
    article.setAttribute('data-jev-chat-step', message.step ?? '');
  }
  article.setAttribute('data-jev-chat-canceled', message.canceled ? 'true' : 'false');
}

function syncThread(doc, thread, messages) {
  if (thread.lastMode === thread.mode && thread.lastFolded === thread.folded && thread.order.length === messages.length &&
      messages.every((message, i) => thread.order[i] === message.id && thread.messages.get(message.id)?.message === message)) {
    return;
  }
  thread.lastMode = thread.mode;
  thread.lastFolded = thread.folded;
  const desired = new Set();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    desired.add(message.id);
    let item = thread.messages.get(message.id);
    if (item === undefined) {
      const parts = createMessageElement(doc, message);
      item = { parts, message: null };
      thread.messages.set(message.id, item);
      thread.list.append(parts.article);
    }
    if (item.message === null || !sameProgressMessage(item.message, message)) {
      updateMessageElement(item.parts, message);
      item.message = message;
    }
    const current = thread.list.children[index];
    if (current !== item.parts.article) thread.list.insertBefore(item.parts.article, current ?? null);
  }
  for (const [id, item] of thread.messages) {
    if (desired.has(id)) continue;
    item.parts.article.remove();
    thread.messages.delete(id);
  }
  thread.order = messages.map(message => message.id);
  updateThreadDisclosure(thread);
}

function updateThreadDisclosure(thread) {
  const ended = thread.mode === 'ended';
  const collapsible = ended || (thread.mode !== 'live' && thread.folded && thread.order.length > 1);
  const hiddenCount = collapsible && !thread.expanded ? thread.order.length - (ended ? 0 : 1) : 0;
  thread.toggle.hidden = !collapsible;
  thread.toggle.setAttribute('aria-expanded', String(thread.expanded));
  setText(thread.toggle, !collapsible ? '' : thread.expanded ? '收起较早进展' : `展开此前 ${thread.order.length - 1} 条进展`);
  if (ended) {
    const kinds = new Set(thread.order.map(id => thread.messages.get(id).message.kind));
    const label = kinds.has('stage_summary') ? '进展与阶段小结' : '任务进展';
    setText(thread.toggle, 'JeV · ' + label + '（' + thread.order.length + '）');
    thread.toggle.setAttribute('aria-label', (thread.expanded ? '收起' : '展开') + thread.toggle.textContent);
  } else thread.toggle.removeAttribute('aria-label');
  thread.el.dataset.jevFoldedSource = String(thread.folded);
  thread.el.dataset.mode = thread.mode ?? 'legacy';
  for (let index = 0; index < thread.order.length; index++) {
    thread.messages.get(thread.order[index]).parts.article.hidden = index < hiddenCount;
  }
}

function displayed(element) {
  if (!element || element.closest('[hidden], [data-chat-motion="collapse"], [data-chat-empty]')) return false;
  return element.getClientRects().length > 0 &&
    (typeof element.checkVisibility !== 'function' || element.checkVisibility({ visibilityProperty: true }));
}

function reasoningParagraph(body, offset) {
  // DSH renders the slot wrapper with display:contents, so it has no rects.
  // Measure the actual Markdown block. Ignore previously injected summaries.
  let length = 0;
  let last;
  for (const block of body.querySelectorAll('p,pre,ul,ol,h1,h2,h3,h4,h5,h6')) {
    if (block.closest('[data-jev-chat-thread]') || block.parentElement?.closest('p,pre,ul,ol')) continue;
    // The source offset includes the blank line between Markdown paragraphs.
    if (last) length++;
    last = block;
    length += block.textContent.length + 1;
    if (length >= offset) break;
  }
  return displayed(last) ? last : null;
}

/** Match source order without moving or changing any native thinking content. */
export function findProgressAnchor(flow, message, turnRows) {
  const rows = turnRows ?? [...flow.querySelectorAll('[data-chat-flow-kind]')].filter(row =>
    row.getAttribute('data-chat-turn') === String(message.turn));
  const kind = row => row.getAttribute('data-chat-flow-kind');
  if (message.kind === 'task_summary') {
    const user = rows.find(row => ['user', 'steering', 'turn-trigger'].includes(kind(row)));
    return { el: user ?? rows[0], after: !!user };
  }
  const matching = rows.filter(row => kind(row) === 'assistant-step' &&
    row.getAttribute('data-chat-node-key')?.endsWith(`assistant-step${message.turn}:${message.step}`));
  const row = matching.find(row => row.getAttribute('data-chat-group-part') === 'reasoning') ?? matching[0];
  if (!row) {
    return { el: rows.find(row => kind(row) === 'turn-tail') ?? rows.at(-1), after: false };
  }
  if (displayed(row)) {
    // Collapsed thoughts have a disclosure but no body slot. Index the
    // disclosures first so a later open thought cannot absorb an earlier one.
    const thoughts = row.querySelectorAll('[data-variant="think"]');
    const index = Math.max(0, Number(message.blockIndex) || 0);
    const thought = thoughts[Math.min(index, thoughts.length - 1)];
    const bodies = (thought ?? row).querySelectorAll('[data-slot="conversation.chat.reasoning.body"]');
    const body = bodies[thought ? 0 : Math.min(index, bodies.length - 1)];
    const paragraph = body && reasoningParagraph(body, message.sourceOffset ?? 0);
    if (paragraph) return { el: paragraph, after: true };
    if (!thought || displayed(thought)) return { el: thoughts.length > 1 ? thought : row, after: true };
  }
  // Standard mode groups source rows. Whole-turn folding hides even the
  // group, leaving the process disclosure or the final answer visible.
  const group = row.closest('[data-chat-group-key]');
  if (displayed(group)) return { el: group, after: true, folded: true };
  const disclosure = rows.find(candidate => kind(candidate) === 'turn-process' && displayed(candidate));
  if (disclosure) return { el: disclosure, after: true, folded: true };
  const answer = rows.find(candidate => kind(candidate) === 'assistant-step' && displayed(candidate));
  return { el: answer ?? rows.at(-1), after: false, folded: true };
}

/** Co-located summaries are one paragraph block; source rows stay untouched. */
export function groupAnchoredProgress(messages, resolveAnchor) {
  const groups = [];
  const byAnchor = new Map();
  for (const message of messages) {
    const anchor = resolveAnchor(message);
    // The task overview stays independent from intermediate progress.
    const category = `${message.kind === 'task_summary' ? 'task' : 'progress'}:${Boolean(anchor.after)}`;
    const locations = byAnchor.get(anchor.el) ?? new Map();
    const prior = anchor.el && locations.get(category);
    if (prior) {
      prior.messages.push(message);
      continue;
    }
    const group = { key: message.id, anchor, messages: [message], folded: anchor.folded === true };
    groups.push(group);
    if (anchor.el) {
      locations.set(category, group);
      byAnchor.set(anchor.el, locations);
    }
  }
  return groups;
}

let chatThreadSequence = 0;
// A narrow/wide layout change can replace the dock without changing the
// document. Keep only turn keys, never message text or cross-page storage.
const openTurnsByDocument = new WeakMap();
function openTurns(doc, sessionId) {
  if (!openTurnsByDocument.has(doc)) openTurnsByDocument.set(doc,new Map());
  const sessions = openTurnsByDocument.get(doc);
  if (!sessions.has(sessionId)) {
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
    sessions.set(sessionId,new Set());
  }
  return sessions.get(sessionId);
}

/**
 * Project the same accepted snapshots as the dock. No additional RPC or timer.
 * Each dock only controls the transcript in its own conversation occurrence.
 * @param {Element} container dock-owned anchor.
 * @param {{sessionId: string, maxMessages?: number}} options
 */
export function mountProgressChat(container, { sessionId, maxMessages } = {}) {
  const doc = container?.ownerDocument;
  const root = container?.closest('[data-conversation-session]');
  if (!doc || !sessionId || !root || root.getAttribute('data-conversation-session') !== sessionId) {
    return { update() {}, render() {}, dispose() {} };
  }
  const win = doc.defaultView;
  const timers = win ?? globalThis;
  const hasRaf = typeof win?.requestAnimationFrame === 'function' && typeof win?.cancelAnimationFrame === 'function';
  let disposed = false;
  let projection = null;
  let scheduled = null;
  const threads = new Map();
  const expandedGroups = openTurns(doc,sessionId);

  function affectsChat(mutation) {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (!target || container.contains(target) || target.closest('[data-jev-chat-thread]')) return false;
    if (target.closest('[data-conversation-session]') !== root && target !== root) return false;
    const inFlow = !!target.closest('[data-chat-flow]');
    if (mutation.type === 'childList') {
      const changed = [...mutation.addedNodes, ...mutation.removedNodes];
      if (changed.every(node => node.nodeType === 1 && node.hasAttribute('data-jev-chat-thread'))) {
        // Ignore our own reordering, but restore a thread dropped by the host.
        return [...threads.values()].some(thread => !thread.el.isConnected);
      }
      if (!inFlow && changed.some(node => node.nodeType === 1 &&
          (node.hasAttribute('data-chat-flow') || node.querySelector('[data-chat-flow]')))) return true;
    }
    return target === root || mutation.attributeName === 'data-chat-flow' || inFlow;
  }

  function findRowHost() {
    if (root.getAttribute('data-conversation-session') !== sessionId || !root.contains(container)) return null;
    for (const column of root.querySelectorAll('[data-chat-flow]')) {
      if (column.closest('[data-conversation-session]') !== root) continue;
      for (const child of column.children) {
        if (child.getAttribute('data-slot') === 'conversation.chat.flow') return child;
      }
      return column;
    }
    return null;
  }

  function clearThreads() {
    for (const thread of threads.values()) thread.el.remove();
    threads.clear();
  }

  function ensureThread(group) {
    let thread = threads.get(group.key);
    if (thread !== undefined) {
      thread.folded = group.folded === true;
      thread.mode = group.mode;
      return thread;
    }
    const el = doc.createElement('div');
    el.className = 'jev-chat-thread';
    el.setAttribute('data-jev-chat-thread', '');
    el.setAttribute('data-text-interaction-exclude', '');
    el.setAttribute('data-jev-chat-key', group.key);
    const toggle = doc.createElement('button');
    toggle.className = 'jev-summary-disclosure';
    toggle.type = 'button';
    toggle.hidden = true;
    const list = doc.createElement('div');
    list.className = 'jev-chat-list';
    list.id = `jev-summaries-${++chatThreadSequence}`;
    list.setAttribute('role', 'log');
    list.setAttribute('aria-live', 'polite');
    list.setAttribute('aria-relevant', 'additions text');
    toggle.setAttribute('aria-controls', list.id);
    el.append(toggle, list);
    thread = {
      el, list, toggle, messages: new Map(), order: [], mode:group.mode,
      folded: group.folded === true,
      expanded: expandedGroups.has(group.key),
    };
    toggle.onclick = () => {
      thread.expanded = !thread.expanded;
      if (thread.expanded) expandedGroups.add(group.key);
      else expandedGroups.delete(group.key);
      updateThreadDisclosure(thread);
    };
    threads.set(group.key, thread);
    return thread;
  }

  function render() {
    if (disposed) return;
    const flow = findRowHost();
    if (!flow || !projection?.messages.length) {
      clearThreads();
      return;
    }
    const byTurn = new Map();
    for (const row of flow.querySelectorAll('[data-chat-flow-kind]')) {
      if (row.closest('[data-conversation-session]') !== root) continue;
      const turn = row.getAttribute('data-chat-turn');
      if (turn === null) continue;
      if (!byTurn.has(turn)) byTurn.set(turn, []);
      byTurn.get(turn).push(row);
    }

    // History is paged. Wait for the correct turn instead of placing old
    // summaries at the tail during a remount or a session switch.
    const matched = projection.messages.filter(message => byTurn.has(message.turn));
    const tail = projection.messages.filter(message => message.turn === null);
    const groups = [];
    for (const turnGroup of groupProgressMessages(matched)) {
      const rows = byTurn.get(turnGroup.turn);
      const live = projection.running === true &&
        (projection.turn === null || projection.turn === turnGroup.turn);
      if (projection.running !== undefined && !live) {
        // The ended turn owns a single disclosure outside native hidden groups.
        // Keeping the key stable also preserves a manual reopen on late updates.
        const kind = row => row.getAttribute('data-chat-flow-kind');
        const process = rows.find(row => kind(row) === 'turn-process' && displayed(row));
        const user = rows.findLast(row => ['user','steering','turn-trigger'].includes(kind(row)) && displayed(row));
        const anchor = process ?? user;
        const first = rows.find(displayed) ?? rows[0];
        groups.push({ ...turnGroup, mode:'ended', anchor:anchor ? { el:anchor, after:true } :
          { el:first.closest('[data-chat-group-key]') ?? first, after:false } });
        continue;
      }
      for (const group of groupAnchoredProgress(turnGroup.messages, message =>
        findProgressAnchor(flow, message, rows))) {
        if (live) group.mode = 'live';
        groups.push(group);
      }
    }
    if (tail.length) groups.push({ key:'tail', messages:tail, anchor:{},
      mode:projection.running === false ? 'ended' : 'live' });

    const active = new Set();
    const afterAnchors = new Map();
    for (const group of groups) {
      const thread = ensureThread(group);
      active.add(group.key);
      syncThread(doc, thread, group.messages);
      const anchor = group.anchor;
      if (!anchor.el) {
        if (flow.lastElementChild !== thread.el) flow.append(thread.el);
      } else if (anchor.after) {
        const cursor = afterAnchors.get(anchor.el) ?? anchor.el;
        if (cursor.nextElementSibling !== thread.el) cursor.after(thread.el);
        afterAnchors.set(anchor.el, thread.el);
      } else if (anchor.el.previousElementSibling !== thread.el) {
        anchor.el.before(thread.el);
      }
    }
    for (const [key, thread] of threads) {
      if (active.has(key)) continue;
      thread.el.remove();
      threads.delete(key);
    }
  }

  function schedule() {
    if (disposed || doc.hidden || scheduled !== null || !projection?.messages.length) return;
    const run = () => {
      scheduled = null;
      render();
    };
    scheduled = hasRaf ? win.requestAnimationFrame(run) : timers.setTimeout(run, 16);
  }

  function cancelScheduled() {
    if (scheduled === null) return;
    if (hasRaf) win.cancelAnimationFrame(scheduled);
    else timers.clearTimeout(scheduled);
    scheduled = null;
  }

  function update(payload) {
    if (disposed) return;
    const next = projectProgress(payload, { sessionId });
    const detailed = new Set(next.messages.filter(m => !m.canceled && m.kind==='progress' && !m.placeholder).map(m => m.turn));
    next.messages = next.messages.filter(m => !m.canceled && !(m.placeholder && detailed.has(m.turn)));
    const sameTurn = projection?.running === next.running && projection?.turn === next.turn;
    const previous = projection?.messages ?? [];
    projection = mergeProgress(projection, next, { maxMessages });
    const messages = projection.messages.sort(chatSourceOrder);
    if (sameTurn && previous.length === messages.length && previous.every((message, i) => messages[i] === message)) return;
    const current = new Set(messages.flatMap(message => [message.id, message.groupKey]));
    if (next.running && next.turn != null) expandedGroups.delete('turn:' + next.turn);
    if (next.hasState) for (const key of expandedGroups) if (!current.has(key)) expandedGroups.delete(key);
    if (messages.length) schedule();
    else {
      cancelScheduled();
      clearThreads();
    }
  }

  function visibilityChanged() {
    if (doc.hidden) cancelScheduled();
    else schedule();
  }

  const observer = win?.MutationObserver && new win.MutationObserver(mutations => {
    if (projection?.messages.length && mutations.some(affectsChat)) schedule();
  });
  observer?.observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
    attributeFilter: [
      'data-conversation-session', 'data-chat-turn', 'data-chat-flow', 'data-chat-flow-kind',
      'data-chat-node-key', 'data-chat-group-part', 'data-chat-motion', 'data-chat-empty',
      'data-slot', 'data-expanded', 'data-turn-process-hidden', 'hidden', 'aria-expanded',
      'data-preview', 'data-group-expanded-mode',
    ],
  });
  doc.addEventListener('visibilitychange', visibilityChanged);
  return {
    update,
    render,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', visibilityChanged);
      cancelScheduled();
      clearThreads();
      projection = null;
    },
  };
}
