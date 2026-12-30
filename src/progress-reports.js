const normalized=text=>String(text??'').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const rank={planned:0,active:1,reported_done:2};

/** Turn-wide deduplication and phase updates; never model context. */
export class ProgressReports {
  constructor({now=Date.now,onPublish=()=>{}}={}) {
    Object.assign(this,{now,onPublish,messages:[],pending:new Map(),latest:new Map(),
      sequence:0,coalesced:0,suppressed:0,summaryGoals:new Set(),disposed:false});
  }
  key(update){return `${update.goalSeq??'goal'}:${update.turn??''}:${update.actionId??update.activity??update.text}`;}
  stage(update){return update.phase||'other';}
  signature(update){return `${update.intent}:${normalized(update.text)}`;}
  hasTaskSummary(goalSeq){return this.summaryGoals.has(goalSeq);}
  setTaskSummary({goalSeq,turn,text,sourceAt,step,attemptId}) {
    if(this.disposed||this.hasTaskSummary(goalSeq))return;
    this.summaryGoals.add(goalSeq);
    while(this.summaryGoals.size>64)this.summaryGoals.delete(this.summaryGoals.values().next().value);
    const summary={id:`summary-${++this.sequence}`,kind:'task_summary',goalSeq,turn,step,attemptId,sourceAt,at:this.now(),text};
    this.messages.push(summary);this.trim();this.onPublish(summary,[{sourceAt}]);
  }
  has(update) {
    const previous=this.latest.get(this.key(update));
    if(!previous)return false;
    // Tools and earlier paragraphs can share the same activity. A fresh,
    // screened observation may refine that row without adding a new row.
    if (update.local && update.summaryMode && update.attemptId &&
        (previous.attemptId!==update.attemptId || previous.blockIndex!==update.blockIndex ||
         previous.sourceOffset!==update.sourceOffset)) return false;
    if(update.intent==='planned'&&previous.intent!=='planned')return true;
    if(previous.intent==='reported_done'&&update.intent==='active'&&update.relation!=='revise')return true;
    if(update.relation==='revise'&&update.novel&&update.step!==previous.step)return false;
    return previous.intent===update.intent;
  }
  canSummarize(update) {return ['plan','summary','milestone'].includes(update.updateKind)&&update.novel===true;}
  offer(updates) {
    if(this.disposed)return;
    for(const update of updates) {
      if(!this.has(update))this.publishProgress(update);
      else this.suppressed++;
      if(update.summary&&this.canSummarize(update))this.publishSummary(update);
    }
  }
  publishProgress(update) {
    // Keep tentative progress separate from a previous committed step so
    // canceling a same-activity retry cannot erase that earlier progress.
    const candidates = this.messages.filter(message => !message.parts?.some(part =>
      this.key(part) === this.key(update) && (part.attemptId !== update.attemptId ||
        (part.contextId !== update.contextId && part.text !== update.text))));
    // A full report still accepts refinements of its own parts, but a new
    // action must start or join another report instead of evicting one.
    const available=candidates.filter(message=>message.parts?.length<12);
    const sameText=available.find(message=>message.kind==='progress'&&!message.cancelled&&
      message.goalSeq===update.goalSeq&&message.turn===update.turn&&normalized(message.text)===normalized(update.text));
    const sameActivity=candidates.find(message=>message.kind==='progress'&&!message.cancelled&&
      message.parts?.some(part=>this.key(part)===this.key(update)));
    const samePhase=available.find(message=>message.kind==='progress'&&!message.cancelled&&
      message.goalSeq===update.goalSeq&&message.turn===update.turn&&message.stage===this.stage(update));
    const existing=sameActivity??sameText??samePhase;
    const parts=new Map((existing?.parts??[]).map(part=>[this.key(part),part]));
    parts.set(this.key(update),{...update});
    const report={...update,id:existing?.id??`progress-${++this.sequence}`,kind:'progress',
      at:this.now(),stage:this.stage(update),parts:[...parts.values()]};
    if(existing){this.messages[this.messages.indexOf(existing)]=report;this.coalesced++;}
    else this.messages.push(report);
    this.latest.set(this.key(update),{...update});
    this.trim();this.onPublish(report,[update]);
  }
  publishSummary(update) {
    const text=String(update.summary).trim();
    if(!text||this.messages.some(message=>!message.cancelled&&message.goalSeq===update.goalSeq&&
      normalized(message.text)===normalized(text)))return;
    const kind=update.updateKind==='plan'?'plan_summary':'stage_summary';
    const previous=this.messages.find(message=>!message.cancelled&&message.kind===kind&&
      message.contextId===update.contextId&&message.goalSeq===update.goalSeq&&message.turn===update.turn&&(update.local || message.phase===update.phase)&&
      message.step===update.step&&message.attemptId===update.attemptId&&
      (update.local||kind==='plan_summary'||message.blockIndex===update.blockIndex&&
        (Number.isFinite(update.sourceOffset)?message.sourceOffset===update.sourceOffset:message.sourceAt===update.sourceAt)));
    if (previous) {
      const order = (previous.blockIndex ?? 0) - (update.blockIndex ?? 0) ||
        (previous.sourceOffset ?? 0) - (update.sourceOffset ?? 0) ||
        (previous.sourceAt ?? 0) - (update.sourceAt ?? 0);
      // A later local placeholder must not displace a successful rewrite
      // when the call limit was reached or another rewrite failed.
      const quality = value => Number(value.local && value.rewritten === true);
      if (quality(previous) > quality(update) || (quality(previous) === quality(update) && order > 0)) return;
    }
    const report={id:previous?.id??`recap-${++this.sequence}`,kind,text,phase:update.phase,local:update.local===true,contextId:update.contextId,summaryMode:update.summaryMode,rewritten:update.rewritten===true,
      nodeId:update.nodeId,previousNodeId:update.previousNodeId,relation:update.relation,taskId:update.taskId,activity:update.activity,intent:update.intent,workItem:update.workItem??'',
      turn:update.turn,step:update.step,goalSeq:update.goalSeq,at:this.now(),sourceAt:update.sourceAt,
      attemptId:update.attemptId,blockIndex:update.blockIndex,sourceOffset:update.sourceOffset};
    if(previous){this.messages[this.messages.indexOf(previous)]=report;this.coalesced++;}
    else this.messages.push(report);
    this.trim();this.onPublish(report,[update]);
  }
  refine(update) {
    const previous=this.latest.get(this.key(update));
    if(!previous)return;
    const message=this.messages.find(entry=>entry.kind==='progress'&&!entry.cancelled&&
      entry.parts?.some(part=>this.key(part)===this.key(update) &&
        part.attemptId===update.attemptId && part.contextId===update.contextId));
    if(message&&update.refineStatus!==false&&previous.intent===update.intent) {
      message.parts=message.parts.map(part=>this.key(part)===this.key(update)?{...part,...update}:part);
      if(this.key(message)===this.key(update))Object.assign(message,{text:update.text,at:this.now()});
      this.latest.set(this.key(update),{...previous,...update});
      this.onPublish(message,[]);
    }
    if(update.summary&&this.canSummarize(update))this.publishSummary(update);
  }
  trim() {
    this.messages=this.messages.slice(-200);
    while(this.latest.size>100)this.latest.delete(this.latest.keys().next().value);
  }
  flush(){}
  clearPending(){this.pending.clear();}
  reconcile(updates) {
    for(const update of updates) {
      const previous=this.latest.get(this.key(update));
      if(!previous||update.intent==='planned'||(rank[update.intent]??-1)<(rank[previous.intent]??-1))continue;
      this.publishProgress({...previous,...update,step:previous.step,
        blockIndex:previous.blockIndex,sourceOffset:previous.sourceOffset});
    }
  }
  cancel(attemptId) {
    for(const message of this.messages) {
      if(message.parts?.some(part=>part.attemptId===attemptId)) {
        const remaining=message.parts.filter(part=>part.attemptId!==attemptId);
        if(!remaining.length){message.cancelled=true;continue;}
        Object.assign(message,remaining.at(-1),{parts:remaining});
      } else if(message.attemptId===attemptId){
        message.cancelled=true;
        if (message.kind==='task_summary') this.summaryGoals.delete(message.goalSeq);
      }
    }
    for (const [key,update] of this.latest) if (update.attemptId===attemptId) {
      const matches = part => part.attemptId!==attemptId && part.contextId===update.contextId && this.key(part)===key;
      const prior = this.messages.findLast(message=>!message.cancelled && message.parts?.some(matches));
      if (prior) this.latest.set(key, prior.parts.find(matches));
      else this.latest.delete(key);
    }
  }
  restore(messages,sequence=0) {
    this.messages=messages.slice(-200);
    this.sequence=Math.max(this.messages.length,Number(sequence)||0);
    for(const message of this.messages) {
      if(!message.cancelled&&message.kind==='task_summary')this.summaryGoals.add(message.goalSeq);
      if(!message.cancelled)for(const part of message.parts??[])this.latest.set(this.key(part),part);
    }
    this.trim();
  }
  dispose(){this.disposed=true;this.clearPending();}
}
