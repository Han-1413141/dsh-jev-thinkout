import { Screening } from './screening.js';
import { asksForVerificationPlan, plannedVerification, guardVerification, verificationLabel } from './verification.js';
import { isDecisionMode } from './decisions.js';
import { randomUUID } from 'node:crypto';
import { localRecap, localSubject, localTitle, localTool, localTopic } from './local-progress.js';
import { LineSegmenter } from './core/line-segmenter.js';
import { ProgressState } from './core/progress-state.js';
import { redactString } from './core/redact.js';
import { normalizeKey, stableId } from './core/text.js';
import { classifySummaries } from './summary-classify.js';
import { userGoal } from './session-context.js';
import { ProgressReports } from './progress-reports.js';
import { buildSummary, fallbackStatus, ACTIVITY_LABELS, ACTIVITY_PHASES } from './core/activities.js';
import { flashRequestLimit, normalizeOutputPolicy } from './output-policy.js';
import { JEV_MODEL } from './core/questions.js';
import { LightUsage } from './light-usage.js';

const PHASE_LABELS = { understand:'理解需求', research:'查阅资料', plan:'制定方案', implement:'实现功能', verify:'验证结果', debug:'排查问题', deliver:'整理交付', other:'处理任务' };
const INTENT_LABELS = { planned:'准备', active:'正在', reported_done:'已报告', blocked:'遇到阻碍' };
const TOOL_ACTIVITIES={read:'research',grep:'research',glob:'research',write:'produce_files',edit:'implement'};
export function statusLine(text,intent) {
  if(!/[\u3400-\u9fff]/.test(text))return text;
  let line=text.replace(/^(?:我|我们)(?:现在)?/,'').replace(/[。.!！]+$/,'').trim();
  if (['planned','active'].includes(intent) && /^拟(?:核查|检查|验证|复核)/.test(line)) return line;
  if(intent==='planned') {
    line=line.replace(/^下一步(?:是)?/,'').replace(/^正在/,'');
    if(!/规划|计划|准备|梳理|安排|构思|拟定|明确|制定|评估|考虑/.test(line))line='准备'+line;
  }
  if(['active','planned'].includes(intent)&&!/^正在/.test(line))line=`正在${line}`;
  return line;
}
const errorCode = error => /^[a-z0-9_]{1,40}$/.test(error?.code) ? error.code : 'translation_failed';
const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(Object.assign(Error('cancelled'), { code:'cancelled' }));
  const abort = () => { clearTimeout(timer); reject(Object.assign(Error('cancelled'), { code:'cancelled' })); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, { once:true });
});

export const MODES = Object.freeze(['local', 'clef', 'opencode', 'edgeone', 'qiniu', 'flash', 'jev', 'light', 'native']);
export const usesJeV = mode => ['jev','light','native'].includes(mode);

export class ProgressPipeline {
  constructor({ sessionId, client, decisions, translator, narrator, summaryMode='local', appearance='whale', summaryAppearance='tagged', showStatusBar=true, flowDirection='horizontal', outputPolicy, onChange = () => {}, now = Date.now, maxNodes = 120 }) {
    Object.assign(this, { sessionId, client, translator, narrator, onChange, now, provider:'deepseek-official' });
    this.summaryMode=MODES.includes(summaryMode)?summaryMode:'local';
    this.appearance=['orbit','whale','native','none'].includes(appearance)?appearance:'whale';
    this.summaryAppearance=summaryAppearance==='tagged'?'tagged':'plain';
    this.showStatusBar=showStatusBar!==false;
    this.flowDirection=flowDirection==='vertical'?'vertical':'horizontal';
    this.outputPolicy=normalizeOutputPolicy(outputPolicy);
    this.graph = new ProgressState({ maxNodes, maxRelations:240, now });
    this.segmenters = new Map();
    this.attempts = new Map();
    this.queue = [];
    this.busy = false;
    this.running = false;
    this.controller = new AbortController();
    this.evidence = [];
    this.tools = new Map();
    this.lightUsage=new LightUsage();
    this.jevUsage=new LightUsage(JEV_MODEL);
    this.lastNodeId = null;
    this.lastActivity = now();
    this.lastProgress = 0;
    this.lastRevision = 0;
    this.issue = null;
    this.stats = { segments:0, classified:0, calls:0, suppressed:0, coalesced:0, dropped:0,
      oversized:0, failures:0, translated:0, cancelled:0, narrated:0, narratorFallbacks:0, endToEndMs:[] };
    this.lastText = '';
    this.reports = new ProgressReports({now,onPublish:(report,updates)=>{
      this.lastProgress=this.now();
      this.stats.coalesced=this.reports.coalesced;
      this.stats.endToEndMs.push(...updates.map(update=>Math.max(0,this.now()-update.sourceAt)));
      this.stats.endToEndMs=this.stats.endToEndMs.slice(-300);
      this.changed();
    }});
    this.taskEpoch = 0;
    this.activeBatch = null;
    this.generation = 0;
    this.contextId = randomUUID();
    this.verificationPlan = false;
    this.title = '当前任务';
    this.liveCategory = '当前任务';
    this.taskGoal = '';
    this.goalSeq = null;
    this.previousExcerpt = '';
    this.turn = null;
    this.localStatus = '';
    this.decisionFallback = '';
    this.screening = new Screening(this,decisions);
    this.localTopics = new Set();
    this.lightCalls = 0;
    this.lastPublicMessage = '';
    this.finalReconciliation = null;
    this.refinements = new Map();
    this.disposed = false;
  }

  get decisionPending() {return this.screening.running;}
  get messages() {return this.reports.messages;}
  get flashLimit() { return flashRequestLimit(this.outputPolicy); }
  setRunning(running) { this.running = running; this.lastActivity = this.now(); if(!running&&!this.busy)this.reports.flush(true);this.changed(); }
  changed() { if (!this.disposed) this.onChange(this.snapshot()); }

  restore(state) {
    if(state?.presentation!=='stage-summary-v3'||state?.sessionId!==this.sessionId || !Array.isArray(state.graph?.nodes) || !Array.isArray(state.messages))return;
    // This is the plugin's bounded display cache, not conversation history.
    this.graph.nodes=state.graph.nodes.slice(-120);
    this.graph.relations=(state.graph.relations||[]).slice(-240);
    this.graph.tasks=(state.graph.tasks||[]).slice(-12);
    this.graph.nodeSequence=Math.max(this.graph.nodes.length,Number(state.nodeSequence)||0);
    this.graph.lastUpdatedAt=state.graph.lastUpdatedAt;
    this.reports.restore(state.messages,state.messageSequence);
    this.lastNodeId=this.graph.nodes.at(-1)?.id??null;
    this.turn = state.turn ?? this.graph.nodes.at(-1)?.turn ?? null;
    this.lastProgress=Number(state.lastProgress)||0;
    this.title=typeof state.title==='string'?state.title.slice(0,80):this.title;
    // Reopening a previous display must not supply a private goal for later calls.
    this.taskGoal = '';
    this.goalSeq=Number.isSafeInteger(state.goalSeq)?state.goalSeq:null;
    // The host resolves the new-session default and stop marker before restore.
    if(['orbit','whale','native','none'].includes(state.appearance))this.appearance=state.appearance;
    if(state.outputPolicy)this.outputPolicy=normalizeOutputPolicy(state.outputPolicy);
    this.screening.restore(state.decisionUsage);
    this.lightUsage.restore(state.lightUsage);
    this.jevUsage.restore(state.jevUsage);
    if(['tagged','plain'].includes(state.summaryAppearance))this.summaryAppearance=state.summaryAppearance;
    if(typeof state.showStatusBar==='boolean')this.showStatusBar=state.showStatusBar;
    if(['horizontal','vertical'].includes(state.flowDirection))this.flowDirection=state.flowDirection;
  }
  setFlowDirection(direction) {
    if(!['horizontal','vertical'].includes(direction))throw Error('invalid_flow_direction');
    this.flowDirection=direction;this.changed();
  }
  setOutputPolicy(policy) {this.outputPolicy=normalizeOutputPolicy(policy);this.changed();}
  setSummaryMode(mode) {
    if(!MODES.includes(mode))throw Error('invalid_summary_mode');
    if(this.summaryMode===mode){
      if(this.decisionFallback){this.decisionFallback='';this.changed();}
      return;
    }
    const open = [...this.attempts.entries()].filter(([, a]) => !a.committed && !a.controller.signal.aborted);
    // Keep an incomplete line strictly for delimiter detection. Neither
    // half is eligible for transmission after a change of permission.
    const blocks = [...this.segmenters.entries()];
    this.cancelPending(false);
    for (const [key, attempt] of open) {
      const next = { ...attempt, controller:new AbortController(), observed:false };
      this.attempts.set(key, next);
      for (const [id, block] of blocks) if (block.attempt === attempt) {
        this.segmenters.set(id, { ...block, attempt:next, skip:block.skip || !!block.segmenter.pending });
      }
    }
    this.localStatus = '';
    this.localTopics.clear();
    this.previousExcerpt = '';
    this.lastPublicMessage = '';
    this.evidence = [];
    const keepLocalEvents = isDecisionMode(this.summaryMode) && mode==='local';
    if (!keepLocalEvents) this.tools.clear();
    this.issue = null;
    this.summaryMode = mode;
    this.decisionFallback = '';
    // History remains visible. No prompt, task, prior node or summary is
    // eligible as service context across a change of processing permission.
    this.contextId = randomUUID();
    this.lastNodeId = null;
    this.reports.latest.clear();
    this.title = localTitle(this.taskGoal);
    this.liveCategory = '当前任务';
    this.taskGoal = '';
    if (!keepLocalEvents) {
      this.goalSubject = undefined;
      this.graph.tasks = [];
    }
    this.changed();
  }
  setAppearance(appearance) {
    if(!['orbit','whale','native','none'].includes(appearance))throw Error('invalid_appearance');
    this.appearance=appearance;this.changed();
  }
  setSummaryAppearance(appearance) {
    if(!['tagged','plain'].includes(appearance))throw Error('invalid_summary_appearance');
    this.summaryAppearance=appearance;this.changed();
  }
  setDisplay(visible) {
    if(typeof visible!=='boolean')throw Error('invalid_display');
    this.showStatusBar=visible;this.changed();
  }

  usesLocalFilter() {
    return !usesJeV(this.summaryMode) || this.client?.apiKey === '';
  }

  // Local filtering and optional Flash rewriting have separate permissions.
  observeLocal(activity, text, { attempt, at = this.now(), subject, excerpt, blockIndex, sourceOffset, selected, toolEvent=false, intent='active', narratorIntent=intent } = {}) {
    const turn = attempt?.turn ?? this.turn;
    const planned=!toolEvent && plannedVerification(excerpt??'',activity,narratorIntent,this.verificationPlan);
    if (planned) {
      narratorIntent='planned';
      if (activity==='verify') text=verificationLabel;
      intent='planned';
    }
    const phase = ACTIVITY_PHASES[activity] ?? ({compare:'plan', search:'research', command:'implement'})[activity] ?? 'understand';
    this.localStatus = text;
    const previousNode=this.graph.nodes.at(-1);
    if (toolEvent && previousNode?.turn===turn && previousNode.toolEvent &&
        previousNode.activity===activity && previousNode.text===text && !previousNode.cancelled) return;
    // Compare only fixed local labels, never the source text. An explicit
    // action can return after a change of subject. Generic hints stay once per turn.
    const namedAction=!selected && !toolEvent && (subject || activity==='verify') && !['focus','review'].includes(activity);
    if (namedAction) {
      if (previousNode?.turn===turn && !previousNode.cancelled && previousNode.activity===activity &&
          previousNode.intent===intent && previousNode.localSubject===subject) return;
    } else if (!selected && !toolEvent && this.localTopics.has(activity)) return;
    // The introductory focus already describes this subject. Keep the
    // independent review slot available for a genuinely different subject.
    if (activity === 'review' && this.localTopics.has('focus') && subject === this.goalSubject) return;
    this.localTopics.add(activity);
    const update = {
      activity, phase, text, subject, turn, goalSeq:this.goalSeq, intent, summaryMode:selected,
      actionId:toolEvent || namedAction ? 'action-'+(this.graph.nodeSequence+1) : undefined,
      step:attempt?.step, attemptId:attempt?.id, sourceAt:at, at:this.now(),
      relation:'unrelated', local:true, contextId:this.contextId, blockIndex, sourceOffset,
    };
    if (this.reports.has(update)) return;
    const { node } = this.graph.apply({
      ok:true, phase:{value:phase}, intent:{value:intent},
      relation:{value:'unrelated'}, sentence:{text},
    });
    if (!node) return;
    const stored = this.graph.nodes.at(-1);
    Object.assign(stored, { turn, goalSeq:this.goalSeq, activity, contextId:this.contextId, toolEvent,
      localSubject:namedAction ? subject : undefined,
      attemptId:update.attemptId, step:update.step, local:true, summaryMode:selected,
      blockIndex,sourceOffset,sourceAt:update.sourceAt });
    this.lastNodeId = node.id;
    update.nodeId = node.id;
    this.reports.offer([update]);
    if (!attempt || activity === 'thinking') return;
    const rows = [...this.reports.latest.values()].filter(row => row.local && row.turn === turn &&
      row.goalSeq === this.goalSeq && row.activity !== 'thinking');
    const recap = localRecap(rows);
    if (recap) {
      this.reports.publishSummary({ ...update, summary:recap, updateKind:'milestone' });
    }
    if ((this.summaryMode === 'flash' || selected) && this.narrator && excerpt) {
      this.refine({
        item:{attempt, text:redactString(excerpt).slice(0,3000), taskGoal:this.liveCategory},
        decision:{activity:{value:activity},intent:{value:narratorIntent},novel:true,updateKind:'milestone'},
        update:{...update,novel:true,updateKind:'milestone'},
      }, this.generation);
    }
  }

  onFrame(frame) {
    if (this.disposed || !frame || typeof frame.attemptId !== 'string') return;
    if (frame.type === 'start' && frame.revision === 1 && this.lastRevision > 1) {
      // Agent recreation can reuse session-local attempt numbering.
      this.cancelPending(false);
      this.lastRevision = 0;
    }
    if (Number.isFinite(frame.revision)) {
      if (frame.revision <= this.lastRevision) return;
      this.lastRevision = frame.revision;
    }
    this.lastActivity = this.now();
    if (frame.type === 'start') {
      this.lastText = '';
      this.turn = frame.turn??this.turn;
      this.attempts.set(frame.attemptId, { id:randomUUID(), turn:frame.turn, step:frame.step, controller:new AbortController(), committed:false });
      while (this.attempts.size > 64) this.attempts.delete(this.attempts.keys().next().value);
      this.running = true;
      this.issue = null;
      this.changed();
      return;
    }
    const attempt = this.attempts.get(frame.attemptId);
    if (!attempt || attempt.controller.signal.aborted) return;
    const chunk = frame.chunk;
    if (frame.type === 'chunk' && chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
      if (this.usesLocalFilter()) {
        if (!attempt.observed && chunk.text.trim()) {
          attempt.observed = true;
          this.observeLocal('thinking', '正在分析任务', {attempt, at:frame.time});
        }
      }
      const key = `${frame.attemptId}:${chunk.index}`;
      if (!this.segmenters.has(key)) {
        if (this.segmenters.size >= 16) { this.stats.dropped++; return; }
        this.segmenters.set(key, { segmenter:new LineSegmenter({ maxLineLength:16000 }), skip:false, privateKey:false, attempt, index:chunk.index, offset:0 });
      }
      const block = this.segmenters.get(key);
      for (const segment of block.segmenter.push(chunk.text)) this.acceptSegment(block, segment, frame.time);
    } else if (frame.type === 'chunk' && chunk?.type === 'block-end' && chunk.block?.type === 'reasoning') {
      this.flush(`${frame.attemptId}:${chunk.index}`);
    } else if (frame.type === 'end') {
      if (frame.outcome?.kind === 'abandoned' || frame.outcome?.eventType === 'assistant/attempt') {
        this.cancelAttempt(attempt, true);
        this.issue = '本次尝试已中断，等待新的执行';
      } else {
        attempt.committed = true;
        for (const key of [...this.segmenters.keys()]) if (key.startsWith(`${frame.attemptId}:`)) this.flush(key);
      }
      this.changed();
    }
  }

  acceptSegment(block, segment, at) {
    // Redact complete logical lines. Sending arbitrary fragments separately
    // could split a credential from its prefix or lose a trailing negation.
    const fence = !block.overflow && /^\s*(```+|~{3,})/.exec(segment.text);
    if (fence) {
      const marker=fence[1];
      if (!block.fence) block.fence=marker;
      else if (marker[0]===block.fence[0] && marker.length>=block.fence.length &&
          segment.complete && !segment.text.slice(fence[0].length).trim()) block.fence=null;
    }
    if (segment.overflow) {
      if (!block.skip) this.stats.oversized++;
      block.overflow=true;
      block.skip = true;
    }
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(segment.text)) block.privateKey = true;
    const privateKey = block.privateKey;
    if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(segment.text)) block.privateKey = false;
    if (segment.complete) {
      block.offset+=segment.text.length+1;
      block.overflow=false;
      const code = block.fence || fence || /^\s*(?:import\s|export\s|const\s|let\s|var\s|function\s|class\s|return[;\s]|[{}[\]]\s*[,;]?\s*$)/.test(segment.text);
      if (!block.skip && !privateKey && !code) {
        if (this.usesLocalFilter()) {
          const topic = localTopic(segment.text, this.goalSubject);
          const source = { attempt:block.attempt, at, subject:topic?.subject, excerpt:segment.text,
            blockIndex:block.index, sourceOffset:block.offset };
          if (isDecisionMode(this.summaryMode)) this.screening.offer(source);
          else if (topic) this.observeLocal(topic.activity, topic.text, source);
          else if (segment.text.trim().length >= 16) {
            // A short observation may omit the subject. Reuse only the goal's
            // vocabulary label so an empty rewrite still leaves a safe recap.
            if (this.summaryMode === 'flash') {
              this.observeLocal('review', '正在梳理任务内容', { ...source, subject:this.goalSubject });
            } else if (this.goalSubject && this.localTopics.size === 1 && this.localTopics.has('thinking')) {
              this.observeLocal('focus', '正在分析' + this.goalSubject, { ...source, subject:this.goalSubject });
            }
          }
        } else {
          this.enqueue(segment.text, at, block.attempt, {blockIndex:block.index,sourceOffset:block.offset});
        }
      }
      else if (code) this.stats.suppressed++;
      else this.stats.dropped++;
      block.skip = false;
    }
  }

  flush(key) {
    const block = this.segmenters.get(key);
    if (!block) return;
    for (const segment of block.segmenter.flush()) this.acceptSegment(block, segment, this.now());
    this.segmenters.delete(key);
  }

  enqueue(text, at = this.now(), attempt = null, extra = {}) {
    if (this.usesLocalFilter()) return;
    text = redactString(text).trim();
    if (!text || this.disposed || attempt?.controller.signal.aborted) return;
    this.stats.segments++;
    const fingerprint=`${extra.focusActivity??''}:${extra.focusTaskId??''}:${text}`;
    if (fingerprint === this.lastText) { this.stats.suppressed++; return; }
    this.lastText = fingerprint;
    // Preserve the opening paragraph during a fast burst, then retain recent
    // work. Otherwise the first plan can disappear before the 60 ms batch starts.
    if (this.queue.length >= 16) {
      const keepOpening = !this.messages.some(message=>message.goalSeq===this.goalSeq) &&
        !this.activeBatch && this.queue.length > 1;
      this.queue.splice(keepOpening ? 1 : 0,1);
      this.stats.dropped++;
    }
    const previousExcerpt = this.previousExcerpt;
    this.previousExcerpt = text.slice(-600);
    this.queue.push({ text, previousExcerpt, taskGoal:this.taskGoal, goalSeq:this.goalSeq,
      at:Number.isFinite(at) ? at : this.now(), attempt, taskEpoch:this.taskEpoch, retries:0,...extra });
    void this.drain();
  }

  cancelAttempt(attempt, invalidate) {
    this.screening.cancelAttempt(attempt);
    attempt.controller.abort();
    this.lastText = '';
    this.previousExcerpt = '';
    this.localStatus = '';
    this.localTopics.clear();
    if (this.activeBatch?.items.every(item=>item.attempt?.controller.signal.aborted)) this.activeBatch.controller.abort();
    const before = this.queue.length;
    this.queue = this.queue.filter(item => item.attempt !== attempt);
    this.stats.cancelled += before - this.queue.length;
    for (const [key, block] of this.segmenters) if (block.attempt === attempt) this.segmenters.delete(key);
    if (invalidate) {
      for (const node of this.graph.nodes) if (node.attemptId === attempt.id && !node.verified) {
        node.cancelled = true;
        node.intent = 'blocked';
      }
      this.reports.cancel(attempt.id);
      for (const task of this.graph.tasks) if (task.lastProgressAttempt === attempt.id && !task.verified) {
        task.status = task.hostStatus || 'blocked';
        task.lastProgressAttempt = null;
      }
    }
  }

  cancelPending(invalidate = false) {
    this.generation++;
    this.screening.reset();
    for(const entry of this.refinements.values())entry.controller.abort();
    this.activeBatch?.controller.abort();
    for (const attempt of this.attempts.values()) this.cancelAttempt(attempt, invalidate && !attempt.committed);
    this.queue = [];
    this.reports.clearPending();
    this.segmenters.clear();
    this.attempts.clear();
    this.lastText = '';
    this.finalReconciliation = null;
  }

  onEvent(event) {
    if (this.disposed) return;
    const data = event.data || {};
    if (event.type === 'turn/start') {
      this.cancelPending(false);
      this.previousExcerpt = '';
      this.lastPublicMessage = '';
      this.lastNodeId = null;
      this.evidence = [];
      this.turn = data.turn;
      this.localTopics.clear();
      this.localStatus = '';
      this.lightCalls = 0;
      this.screening.count=0;
      this.tools.clear();
      this.issue = null;
      this.running = true;
    }
    if (event.type === 'todo/write') {
      this.taskEpoch++;
      const todos = (Array.isArray(data.todos) ? data.todos : []).slice(0,12);
      if (this.usesLocalFilter()) {
        this.graph.tasks = [];
        todos.forEach((todo,index) => {
          this.graph.registerTask({ id:'local-' + this.turn + '-' + index, title:'子任务 ' + (index+1),
            status:todo.status==='completed'?'reported_done':todo.status==='in_progress'?'active':'planned' });
        });
        this.changed();
        return;
      }
      const idFor = todo => stableId('task',normalizeKey(redactString(todo.content || todo.title || '')));
      const ids = new Set(todos.map(idFor));
      this.graph.tasks = this.graph.tasks.filter(task => ids.has(task.id));
      for (const todo of todos) {
        const title = redactString(todo.content || todo.title || '').slice(0,120);
        if (!title) continue;
        const id = idFor(todo);
        const previous = this.graph.tasks.find(task => task.id === id);
        if (todo.status === 'in_progress' && previous && ['completed','failed','canceled'].includes(previous.status)) {
          this.graph.recordEvidence({ id:`todo-${event.seq}`, kind:'revision', taskId:id });
        }
        this.graph.registerTask({ id, title, status:todo.status === 'in_progress' ? 'active' : todo.status === 'completed' ? 'reported_done' : 'planned' });
      }
      this.changed();
    }
    if (event.type === 'user/message') {
      const goal = userGoal(event);
      if (goal) {
        this.verificationPlan = asksForVerificationPlan(goal);
        this.goalSubject = localSubject(goal);
        this.taskGoal = this.usesLocalFilter() ? '' : goal;
        this.goalSeq = Number.isSafeInteger(event.seq)?event.seq:null;
        this.liveCategory = localTitle(goal);
        this.title = this.usesLocalFilter() ? this.liveCategory : goal.slice(0,80);
        this.changed();
      }
    }
    if (event.type === 'tool/call') {
      if (this.usesLocalFilter()) {
        const tool = localTool(data.name);
        this.observeLocal(tool.activity, tool.text, {toolEvent:true});
        this.tools.set(data.callId, { local:true, ...tool });
        if (this.tools.size > 40) this.tools.delete(this.tools.keys().next().value);
        this.changed();
        return;
      }
      let args;
      try { args = JSON.parse(data.arguments); } catch {}
      const object = args?.file_path || args?.path || args?.pattern || '';
      this.tools.set(data.callId, { name:redactString(String(data.name)).slice(0,60),
        activity:TOOL_ACTIVITIES[data.name]??null,
        object:redactString(String(object)).slice(0,120), startedAt:this.now() });
      if (this.tools.size > 40) this.tools.delete(this.tools.keys().next().value);
      this.lastActivity = this.now();
      this.changed();
    }
    if (event.type === 'tool/result') {
      const message = data.message || {};
      const id = message.toolCallId || message.source?.callId;
      const tool = this.tools.get(id);
      if (tool) {
        this.tools.delete(id);
        if (tool.local) {
          this.localStatus = message.isError ? '工具执行出错' : '已收到工具结果';
          this.changed();
          return;
        }
        const resultText = (Array.isArray(message.content) ? message.content : []).filter(b=>b?.type==='text').map(b=>b.text).join('\n');
        const exitMatch = resultText.match(/(?:exit code|exited with code)[:\s]+(-?\d+)/i);
        const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
        const failed = message.isError === true || (exitCode !== undefined && exitCode !== 0) ||
          /"isError"\s*:\s*true|TOOL_NOT_STARTED|TOOL_OUTCOME_UNKNOWN/.test(resultText);
        this.evidence.push({ id, name:tool.name, kind:'tool_result', status:failed?'failed':'returned',
          activity:tool.activity,startedAt:tool.startedAt,
          ok:failed?false:exitCode===0?true:undefined, exitCode,
          summary:`${tool.name}: ${tool.object}；${failed?'执行失败':'工具已返回'}` });
        this.evidence = this.evidence.slice(-6);
        this.lastActivity = this.now();
        this.changed();
      }
    }
    if(event.type==='assistant/message'&&!this.usesLocalFilter()) {
      const content=data.message?.content??data.content??[];
      const text=content.filter?.(block=>block.type==='text').map(block=>block.text).join('\n')??'';
      if(text.trim())this.lastPublicMessage=redactString(text).slice(0,4000);
    }
    if (event.type === 'turn/end') {
      this.running = false;
      const reason = data.reason?.kind || data.reason;
      if (['aborted','cancelled','canceled','error'].includes(reason)) {
        this.cancelPending(true);
        this.issue = reason === 'error' ? '本轮执行出错' : '本轮任务已停止';
      } else if(reason==='completed' && isDecisionMode(this.summaryMode)) {
        this.screening.finish();
      } else if(reason==='completed'&&!this.usesLocalFilter()&&this.lastPublicMessage) {
        this.finalReconciliation={text:this.lastPublicMessage,turn:this.turn,goalSeq:this.goalSeq};
        void this.drain();
      }
      this.tools.clear();
      if(!this.busy)this.reports.flush(true);
      this.changed();
    }
  }

  async drain() {
    if (this.busy || this.disposed) return;
    this.busy = true;
    try {
      while ((this.queue.length || this.finalReconciliation) && !this.disposed) {
        if(!this.queue.length&&this.finalReconciliation) {
          const final=this.finalReconciliation;this.finalReconciliation=null;
          const activities=[...new Set(this.graph.nodes.filter(node=>!node.cancelled&&node.contextId===this.contextId&&
            node.turn===final.turn&&node.goalSeq===final.goalSeq).map(node=>node.activity).filter(Boolean))].slice(-4);
          for(const activity of activities)this.enqueue(final.text,this.now(),null,{
            focusActivity:activity,finalReport:true,finalTurn:final.turn,
          });
          for(const task of this.graph.tasks.filter(task=>!task.verified).slice(0,12))
            this.enqueue(final.text,this.now(),null,{focusTaskId:task.id,finalReport:true,finalTurn:final.turn});
          if(!this.queue.length)continue;
        }
        // Allow chunks from the same streaming burst to share an HTTP request.
        await wait(60,this.controller.signal);
        const batch = this.queue.splice(0,4);
        if (!batch.length) continue;
        const generation = this.generation;
        const batchController = new AbortController();
        const batchHandle = {controller:batchController,items:batch};
        this.activeBatch = batchHandle;
        const commonSignal = AbortSignal.any([this.controller.signal,batchController.signal]);
        const before = this.graph.snapshot();
        const previousNodeId = this.lastNodeId;
        const makeContext = item => ({outputPolicy:this.outputPolicy,text:item.text,taskGoal:item.taskGoal,previousExcerpt:item.previousExcerpt,
          focusActivity:item.focusActivity,
          focusTaskId:item.focusTaskId,
          needsTaskSummary:!item.finalReport&&!this.reports.hasTaskSummary(item.goalSeq),
          currentStep:{turn:item.attempt?.turn??this.turn,step:item.attempt?.step,
            firstUpdate:!this.messages.some(message=>message.kind!=='task_summary'&&message.goalSeq===item.goalSeq),
            activeTools:[...this.tools.values()].map(tool=>({name:tool.name,object:tool.object})).slice(-3)},
          priorNodes:before.nodes.filter(node=>!node.cancelled&&node.contextId===this.contextId&&node.turn===(item.attempt?.turn??this.turn)).slice(-8).map(node=>({id:node.id,text:node.summary||node.text||''})),
          tasks:before.tasks,recentSummaries:this.publicSummaryContext(),
          toolEvidence:this.evidence,previousNode:before.nodes.find(node=>node.contextId===this.contextId && node.id===previousNodeId)});
        let batchResult;
        try {
          batchResult = await classifySummaries(this.client,batch.map(makeContext),commonSignal,
            {sessionId:this.sessionId,turn:batch[0].attempt?.turn??this.turn,step:batch[0].attempt?.step??null});
          this.stats.calls += batchResult.apiCalls;
        } catch (error) {
          batchResult = {items:batch.map(()=>({error}))};
        }
        if (commonSignal.aborted || generation !== this.generation) {
          if (this.activeBatch === batchHandle) this.activeBatch = null;
          continue;
        }
        for(let index=0;index<batch.length;index++) {
          const item=batch[index],summary=batchResult.items[index]?.decision?.taskSummary;
          if(!summary||this.reports.hasTaskSummary(item.goalSeq)||item.attempt?.controller.signal.aborted)continue;
          try {
            const text=this.summaryMode==='native' && this.translator ? await this.translate(summary,commonSignal) : redactString(summary);
            if(commonSignal.aborted||generation!==this.generation||item.attempt?.controller.signal.aborted)continue;
            this.reports.setTaskSummary({goalSeq:item.goalSeq,turn:item.attempt?.turn??this.turn,
              step:item.attempt?.step,attemptId:item.attempt?.id,text,sourceAt:item.at});
          } catch {this.stats.failures++;}
        }
        // Keep the batch in source order. Status labels are local, and only
        // a selected provider can refine them after publication.
        const batchSeen = new Set();
        const completed = batchResult.items.map((result,index) => {
          const item = batch[index], decision = result.decision;
          if (result.error || !decision?.shouldDisplay || !decision.sentence) return result;
          if(decision.intent.value==='planned'&&decision.activity&&!item.finalReport) {
            const observed=[...this.tools.values(),...this.evidence].find(tool=>
              tool.activity===decision.activity.value&&tool.startedAt>=item.at);
            if(observed) {
              decision.intent={...decision.intent,value:observed.status==='failed'?'blocked':'active'};
              decision.sentence=buildSummary(decision.activity.value,decision.intent.value,decision.task?.id)?.sentence;
              decision.observedStatus=observed.status==='failed'?'tool_failed':'tool_started';
            }
          }
          let statusDuplicate=false;
          if(decision.activity&&!item.finalReport) {
            const summary={goalSeq:item.goalSeq,taskId:decision.task?.id??null,
              activity:decision.activity.value,intent:decision.intent.value,
              phase:decision.phase.value,turn:item.attempt?.turn??this.turn,step:item.attempt?.step,
              novel:decision.novel,relation:decision.relation.value,updateKind:decision.updateKind};
            const key=`${this.reports.key(summary)}:${summary.intent}:${summary.phase}`;
            statusDuplicate=this.reports.has(summary)||batchSeen.has(key);
            if(statusDuplicate&&!this.reports.canSummarize(summary))return {...result,suppressed:true};
            batchSeen.add(key);
          }
          const signal = item.attempt
            ? AbortSignal.any([commonSignal,item.attempt.controller.signal]) : commonSignal;
          if (signal.aborted) return {cancelled:true};
          try {
            // A concise status appears immediately; slow rewriting and native
            // translation refine it separately without holding up JeV's queue.
            const translated = decision.activity.value==='verify' &&
            plannedVerification(item.text,decision.activity.value,decision.intent.value,this.verificationPlan)
            ? verificationLabel : fallbackStatus(decision.activity.value, decision.intent.value);
            const label = ACTIVITY_LABELS[decision.activity.value];
            const summary = this.summaryMode === 'jev' && decision.recap && label
              ? '本阶段关注' + (localSubject(item.text) ?? label) + '。' : '';
            return {decision,translated,summary,statusDuplicate};
          } catch(error) {return {error};}
        });
        if (this.activeBatch === batchHandle) this.activeBatch = null;
        const retryItems = [];
        const reportUpdates = [];
        const finalUpdates = [];
        const toRefine = [];
        let retryAfterMs = 0;
        for (let index=0;index<batch.length;index++) {
        const item = batch[index];
        const signal = item.attempt
          ? AbortSignal.any([this.controller.signal, item.attempt.controller.signal])
          : this.controller.signal;
        if (signal.aborted || generation !== this.generation) continue;
        try {
          const result = completed[index];
          if (result.error) throw result.error;
          if (result.cancelled) continue;
          const {decision} = result;
          if (signal.aborted) continue;
          this.stats.classified++;
          if(result.suppressed){this.stats.suppressed++;continue;}
          if (!decision.shouldDisplay || !decision.sentence) { this.stats.suppressed++; continue; }
          let translated = result.translated;
          if (signal.aborted || this.disposed) continue;
          translated = redactString(String(translated)).replace(/\s+/g,' ').trim();
          if (!translated || translated.length > 4000) throw Object.assign(Error('invalid_translation'),{code:'invalid_translation'});
          decision.sentence = { ...decision.sentence, text:translated };
          if (decision.task && (decision.task.confidence < 0.6 ||
              !this.graph.tasks.some(task=>task.id===decision.task.id))) decision.task = null;
          if (decision.relation.confidence < 0.55) decision.relation.value = 'unrelated';
          const existing=[...this.graph.nodes].reverse().find(node=>!node.cancelled&&
            node.contextId===this.contextId&&(!item.attempt || node.attemptId===item.attempt.id)&&
            (item.focusTaskId?node.taskId===item.focusTaskId:node.activity===decision.activity.value&&
              node.taskId===(decision.task?.id??null)&&(item.finalReport||decision.relation.value==='continue'))&&
            node.turn===(item.finalTurn??item.attempt?.turn??this.turn)&&node.goalSeq===item.goalSeq);
          if(item.finalReport&&decision.intent.value==='planned')continue;
          if(item.finalReport&&!item.focusTaskId&&!existing)continue;
          if(item.focusTaskId&&(decision.task?.id!==item.focusTaskId||
            (decision.intent.value==='reported_done'&&!decision.taskCompletionReported)))continue;
          const relation=decision.relation.value;
          if(existing) {
            decision.relation.value='continue';
            decision.task=existing.taskId?{...this.graph.tasks.find(task=>task.id===existing.taskId),confidence:1}:null;
            if(item.finalReport&&decision.intent.value==='reported_done'&&existing.text) {
              translated='已报告完成：'+existing.text.replace(/^(?:正在|已报告完成：)/,'').replace(/^规划[：:]/,'');
              decision.sentence.text=translated;
            }
          }
          const predecessorId=existing?.id??(decision.relation.previousNodeId!==undefined?decision.relation.previousNodeId:this.lastNodeId);
          const applied = result.statusDuplicate&&existing?{node:existing}:this.graph.apply(decision, {previousNodeId:predecessorId,at:this.now(),
            updateTask:(!item.finalReport||!!item.focusTaskId)&&item.taskEpoch===this.taskEpoch&&
              (decision.intent.value!=='reported_done'||decision.taskCompletionReported),
            merge:!!existing});
          if (applied.node) {
            this.lastNodeId = applied.node.id;
            const stored = this.graph.nodes.find(node=>node.id===applied.node.id);
            stored.contextId = this.contextId;
            stored.attemptId = item.attempt?.id ?? stored.attemptId??null;
            stored.turn = item.attempt?.turn??item.finalTurn??this.turn;
            stored.step = item.attempt?.step??stored.step;
            stored.activity=decision.activity.value;
            stored.goalSeq=item.goalSeq;
            if(result.summary)stored.summary=result.summary;
            if (applied.task && item.taskEpoch===this.taskEpoch) {
              this.graph.tasks.find(task=>task.id===applied.task.id).lastProgressAttempt=stored.attemptId;
            }
            (item.finalReport?finalUpdates:reportUpdates).push({nodeId:stored.id,previousNodeId:predecessorId,contextId:this.contextId,
              attemptId:stored.attemptId,turn:stored.turn,step:stored.step,goalSeq:item.goalSeq,at:this.now(),
              sourceAt:item.at,activity:decision.activity?.value,taskId:stored.taskId,
              text:result.statusDuplicate?stored.text:translated,phase:stored.phase,intent:stored.intent,
              refineStatus:!result.statusDuplicate,
              blockIndex:item.blockIndex,sourceOffset:item.sourceOffset,
              relation,novel:decision.novel,updateKind:decision.updateKind,summary:result.summary});
            if(((this.summaryMode==='light'&&this.narrator)||this.summaryMode==='native')&&!item.finalReport)toRefine.push({item,decision,update:reportUpdates.at(-1)});
          }
          this.issue = null;
        } catch (error) {
          if (signal.aborted || this.disposed) { this.stats.cancelled++; continue; }
          this.stats.failures++;
          const code = errorCode(error);
          this.issue = code === 'missing_key' ? '请配置 JeV 密钥' : `进度服务暂不可用（${code}）`;
          if (['http_429','http_503','rate_limited'].includes(code) && item.retries < 1) {
            retryItems.push(item);
            retryAfterMs = Math.max(retryAfterMs,error.retryAfterMs || 1000);
          }
        } finally { this.changed(); }
        }
        this.reports.offer(reportUpdates,{finished:!this.running});
        this.reports.reconcile(finalUpdates);
        for(const entry of toRefine)this.refine(entry,generation);
        // A batch shares one server cooldown. Waiting once preserves order
        // without multiplying Retry-After by the number of paragraphs.
        if (retryItems.length && generation === this.generation) {
          this.activeBatch = batchHandle;
          try {
            await wait(Math.min(120000,Math.max(1000,retryAfterMs)),
              AbortSignal.any([this.controller.signal,batchController.signal]));
          } catch {
            if (this.disposed) return;
            continue;
          } finally {
            if (this.activeBatch === batchHandle) this.activeBatch = null;
          }
          if (generation !== this.generation) continue;
          for (const item of retryItems.reverse()) {
            if (item.attempt?.controller.signal.aborted) { this.stats.cancelled++; continue; }
            if (this.queue.length < 16) this.queue.unshift({...item,retries:item.retries+1});
            else this.stats.dropped++;
          }
        }
      }
    } catch(error) {
      if (!this.disposed && !this.controller.signal.aborted) this.issue='进度整理中断';
    } finally {
      this.busy = false;
      if(!this.running)this.reports.flush(true);
      this.changed();
    }
  }

  refine({item,decision,update},generation) {
    const activityKey=this.reports.key(update);
    const planRequested=this.verificationPlan;
    const evidence=item.summaryText??item.text??'';
    const plannedCheck=plannedVerification(evidence,update.activity,decision.intent.value,planRequested);
    const guardOutput=plannedCheck || (planRequested && plannedVerification(evidence,'verify',decision.intent.value,true));
    const key=this.reports.canSummarize(update)?
      activityKey+':summary:'+String(update.attemptId)+':'+String(update.step)+':'+String(update.blockIndex??0)+':'+String(update.sourceOffset??update.sourceAt):activityKey;
    this.refinements.get(key)?.controller.abort();
    if(this.refinements.size>=8&&!this.refinements.has(key)){this.stats.narratorFallbacks++;return;}
    const entry={controller:new AbortController()};
    this.refinements.set(key,entry);
    const mode=this.summaryMode;
    const signal=AbortSignal.any([this.controller.signal,entry.controller.signal,
      ...(item.attempt?[item.attempt.controller.signal]:[])]);
    void (async()=>{
      try {
        let status=update.text,summary='',written;
        if(mode==='native') {
          if(!this.reports.canSummarize(update)||!decision.recap)return;
          summary=await this.translate(decision.recap,signal);
        } else {
          if (!this.narrator || this.lightCalls >= this.flashLimit) return;
          this.lightCalls++;
          written=await this.narrator({sessionId:this.sessionId,turn:update.turn,step:update.step,provider:this.provider,
            text:item.summaryText??item.text,previousExcerpt:item.previousExcerpt,taskGoal:item.taskGoal,
            activity:decision.activity.value,intent:plannedCheck?'planned':decision.intent.value,
            kind:decision.novel?decision.updateKind:'progress',previousUpdate:this.publicSummaryContext().join(' '),
            publishedSummaries:this.publishedSummaries()},signal);
          status=written.status;summary=written.summary;
        }
        if(signal.aborted||generation!==this.generation||this.refinements.get(key)!==entry)return;
        ({status,summary}=guardVerification(status,summary,guardOutput,update.activity,planRequested));
        const latest=this.reports.latest.get(activityKey);
        if(!latest)return;
        const currentStatus=latest.intent===update.intent && (isDecisionMode(mode)
          ? latest.nodeId===update.nodeId : (latest.sourceAt??0)<=(update.sourceAt??0));
        const node=this.graph.nodes.find(node=>node.id===update.nodeId);
        const screened=isDecisionMode(mode);
        const inconsistent = !screened && update.intent==='planned' && /^(?:已经?|完成|已确认)/.test(status);
        const publicText=inconsistent ? update.text : statusLine(status,screened?'observation':decision.intent.value);
        const text=update.refineStatus===false||!currentStatus ? latest.text : publicText;
        if(node&&!node.cancelled&&node.intent===update.intent) {
          if (update.local && written) {
            // The graph owns a distinct node for each accepted local action.
            // Keep a late rewrite on its own node, never on the current row.
            node.rewritten=true;
            node.text=publicText;
            node.workItem=written.workItem??'';
          } else if (currentStatus) node.text=text;
          if (currentStatus || update.local) {
            node.summaryMode=mode;
            if(summary)node.summary=summary;
          }
        }
        if(mode==='light'||mode==='flash'||isDecisionMode(mode))this.stats.narrated++;
        if (currentStatus && update.nodeId===this.lastNodeId && update.local) this.localStatus=text;
        this.reports.refine({...update,text,summary,workItem:written?.workItem??'',summaryMode:mode,rewritten:!!written,refineStatus:update.refineStatus!==false&&currentStatus});
      } catch(error) {
        if(!signal.aborted) {
          this.stats.narratorFallbacks++;
          if (isDecisionMode(mode) && generation===this.generation) this.screening.fallback('no_flash');
        }
      } finally {
        if(this.refinements.get(key)===entry)this.refinements.delete(key);
        this.changed();
      }
    })();
  }

  publishedSummaries() {
    return this.messages.filter(message=>!message.cancelled&&message.kind!=='progress'&&message.kind!=='task_summary'&&
      message.contextId===this.contextId&&message.goalSeq===this.goalSeq&&message.turn===this.turn).slice(-6).map(message=>message.text.slice(0,240));
  }
  publicSummaryContext() {
    // Keep actual public findings, not repeated generic activity labels.
    const summaries=this.publishedSummaries();
    return [summaries.slice(-6,-3).join(' ').slice(-240),summaries.slice(-3).join(' ').slice(-240)].filter(Boolean);
  }

  async translate(text,signal) {
    let translated=text;
    if (!/[\u3400-\u9fff]/.test(text) || /[a-zA-Z]{8,}/.test(text)) {
      if (!this.translator) throw Object.assign(Error('translator_unavailable'), {code:'translator_unavailable'});
      const request={text,targetLanguage:'zh-Hans'};
      let spec;
      // Never pass a main Session to the translator: paid providers require
      // its durable log. Native mode uses the built-in anonymous translation.
      try {spec={...this.translator.resolve(request)};}
      catch(error) {
        if(error?.code!=='TRANSLATION_SESSION_REQUIRED')throw error;
        spec={...this.translator.resolve({...request,provider:'bing'})};
      }
      if(['llm','deepseek-account','deepseek-official'].includes(spec.provider))
        spec={...this.translator.resolve({...request,provider:'bing'})};
      delete spec.sessionId;
      translated=await this.translator.translate(spec,signal);
      this.stats.translated++;
    }
    translated=redactString(String(translated)).replace(/\s+/g,' ').trim();
    if(!translated||translated.length>4000)throw Object.assign(Error('invalid_translation'),{code:'invalid_translation'});
    return translated;
  }

  snapshot() {
    const graph = this.graph.snapshot();
    const latest = graph.nodes.find(node=>node.id===this.lastNodeId && !node.cancelled && node.turn===this.turn);
    const activeTool = [...this.tools.values()].at(-1);
    const message = this.issue || (!this.running
      ? this.busy || this.decisionPending || this.refinements.size ? '本轮已结束，正在整理进度'
        : this.turn != null ? '本轮已结束' : '等待任务开始'
      : activeTool?.local ? activeTool.text
      : this.usesLocalFilter() ? this.localStatus || '正在分析任务'
      : activeTool ? `正在调用 ${activeTool.name}${activeTool.object ? '：'+activeTool.object : ''}` :
      latest ? latest.cancelled ? '本次尝试已中断' : latest.text :
      this.busy ? '正在整理任务进度' : '正在分析任务');
    return { presentation:'stage-summary-v3',sessionId:this.sessionId,turn:this.turn, modeVersion:2,defaultJev:this.summaryMode==='opencode',flashLimit:this.flashLimit, summaryMode:this.summaryMode,appearance:this.appearance,summaryAppearance:this.summaryAppearance,showStatusBar:this.showStatusBar,flowDirection:this.flowDirection,outputPolicy:{...this.outputPolicy},title:this.title,goalSeq:this.goalSeq,
      running:this.running, busy:this.busy||this.decisionPending||this.refinements.size>0,
      decisionUsage:this.screening.snapshot(),decisionFallback:this.decisionFallback,
      pending:this.queue.length, pendingReports:this.reports.pending.size,
      issue:this.issue, lastActivity:this.lastActivity, lastProgress:this.lastProgress, message, graph,
      latestPhase:latest?PHASE_LABELS[latest.phase]:'等待进展', latestIntent:latest?INTENT_LABELS[latest.intent]:'',
      messages:this.messages.map(message=>({...message,parts:message.parts?.map(part=>({...part}))})),
      nodeSequence:this.graph.nodeSequence,messageSequence:this.reports.sequence,
      lightUsage:this.lightUsage.snapshot(),
      jevUsage:this.jevUsage.snapshot(),
      stats:{...this.stats,endToEndMs:[...this.stats.endToEndMs]} };
  }

  async settle({ timeoutMs = 30000 } = {}) {
    const start = Date.now();
    while (!this.disposed && (this.busy || this.decisionPending || this.queue.length || this.refinements.size)) {
      if (Date.now()-start >= timeoutMs) throw Error('progress_settle_timeout');
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  }
  dispose() {
    this.disposed = true;
    this.running = false;
    this.controller.abort();
    this.cancelPending(false);
    this.reports.dispose();
  }
}
