import { selectedText, fallbackMessage, isDecisionMode, DECISION_MODES } from './decisions.js';
import { ACTIVITIES, ACTIVITY_LABELS, fallbackStatus } from './core/activities.js';
import { localTopic } from './local-progress.js';

const emptyUsage = () => ({calls:0,failures:0,cancelled:0,missingUsage:0,inputTokens:0,latencyMs:0});
const countFields = ['calls','failures','cancelled','missingUsage','inputTokens'];
export function combinedDecisionUsage(states) {
  const summary={};
  for(const mode of DECISION_MODES) {
    const record={};
    for(const key of countFields) {
      record[key]=0;
      for(const state of states) {
        const value=state.decisionUsage?.[mode]?.[key];
        if(Number.isSafeInteger(value) && value>=0)record[key]+=value;
      }
    }
    summary[mode]=record;
  }
  return summary;
}
const actionNames = new Set(ACTIVITIES.map(a=>a.id));

/** Own only transient masked observations, never DSH session state or credentials. */
export class Screening {
  constructor(pipeline,router) {
    this.pipeline=pipeline;
    this.router=router;
    this.usage=Object.fromEntries(DECISION_MODES.map(name=>[name,emptyUsage()]));
    this.count=0;
    this.reset();
  }
  reset() {
    this.controller?.abort();
    this.controller=new AbortController();
    this.queue=[];
    this.running=false;
    this.last=null;
    this.inFlight=null;
    this.focus=null;
  }
  snapshot() {
    return Object.fromEntries(DECISION_MODES.map(name=>[name,{...this.usage[name]}]));
  }
  restore(stored) {
    for (const name of DECISION_MODES) {
      for (const key of Object.keys(this.usage[name])) {
        const n=stored?.[name]?.[key];
        if (Number.isSafeInteger(n) && n>=0) this.usage[name][key]=n;
      }
    }
  }
  cancelAttempt(attempt) {
    if (this.last?.attempt===attempt) this.last=null;
    if (this.focus?.attempt===attempt) this.focus=null;
    this.queue=this.queue.filter(item=>item.attempt!==attempt);
  }
  offer(source) {
    const text=selectedText(source.excerpt);
    const p=this.pipeline;
    if (!text || !isDecisionMode(p.summaryMode)) return;
    // Carry public vocabulary only, even when the line is too short to
    // screen. Prefer the actual goal to incidental formatting details.
    if (source.subject || p.goalSubject) {
      this.focus={...source,subject:p.goalSubject||source.subject,excerpt:undefined};
    }
    if (text.length<6 || (source.attempt===this.last?.attempt && text===this.last.excerpt)) return;
    if(this.count >= p.flashLimit * 2 || this.queue.length>=4) {p.stats.dropped++;return;}
    this.last={...source,excerpt:text};
    this.queue.push(this.last);
    if(!this.running) void this.process();
  }
  async process() {
    this.running=true;
    const p=this.pipeline, mode=p.summaryMode, epoch=this.controller.signal;
    const usage=this.usage[mode];
    try {
      while(this.queue.length && !epoch.aborted) {
        const source=this.queue.shift();
        const signal=AbortSignal.any([epoch,source.attempt.controller.signal]);
        if(signal.aborted)continue;
        if(this.count>=p.flashLimit*2){this.queue.length=0;break;}
        this.count++;
        this.inFlight=source;
        usage.calls++;
        const start=performance.now();
        let result,failed=false;
        try {
          result=await this.router.decide(mode,source.excerpt,signal);
          if(signal.aborted)continue;
          if(result.inputTokens==null)usage.missingUsage++;
          else usage.inputTokens+=result.inputTokens;
        } catch(error) {
          if(signal.aborted)continue;
          failed=true;
          usage.failures++;
          this.fallback(error.code);
          return;
        } finally {
          if(signal.aborted && !failed) usage.cancelled++;
          if (this.inFlight===source) this.inFlight=null;
          usage.latencyMs=Math.round(performance.now()-start);
        }
        p.stats.classified++;
        if(!result.display || !actionNames.has(result.activity)){
          p.stats.suppressed++;
          continue;
        }
        const {activity,intent}=result;
        // While the rewrite is pending, avoid turning a classifier guess
        // into a claim of success or failure.
        const label = intent==='blocked' || intent==='reported_done'
          ? '正在整理'+(source.subject || p.goalSubject || '进展') : fallbackStatus(activity,intent);
        p.observeLocal(activity,label,{
          ...source, subject:source.subject || p.goalSubject || ACTIVITY_LABELS[activity],
          selected:mode,intent:'active',narratorIntent:intent,
        });
      }
    } finally {
      if(!epoch.aborted){this.running=false;this.finish();}
      p.changed();
    }
  }
  finish() {
    const p=this.pipeline, focus=this.focus;
    if (this.running || p.running) return;
    this.last=null;
    this.focus=null;
    if (!focus || focus.attempt.controller.signal.aborted) return;
    const hasRecap=p.messages.some(row=>row.kind==='stage_summary' && !row.cancelled &&
      row.turn===p.turn && row.goalSeq===p.goalSeq && row.contextId===p.contextId);
    if (!hasRecap) p.observeLocal('focus','正在分析'+focus.subject,focus);
  }
  fallback(code) {
    const p=this.pipeline;
    if (!isDecisionMode(p.summaryMode))return;
    const message=fallbackMessage(p.summaryMode,code);
    const subject=p.goalSubject;
    const remaining=[this.inFlight,...this.queue].filter(item=>item && !item.attempt.controller.signal.aborted);
    p.setSummaryMode('local');
    p.decisionFallback=message;
    // Re-evaluate unprocessed items using only fixed labels, including
    // the actual triggering paragraph even when its turn has ended.
    for (const item of remaining) {
      const topic=localTopic(item.excerpt,subject);
      const focus=topic?.subject || subject;
      const status=topic?.text || (focus?'正在分析'+focus:'正在梳理任务内容');
      // The mode is now local. Use the in-memory excerpt to distinguish
      // a plan from a run before discarding it. Only fixed labels survive.
      p.observeLocal(topic?.activity || 'review',status,{...item,subject:focus});
    }
    p.changed();
  }
}
