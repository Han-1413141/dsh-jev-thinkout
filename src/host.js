import { flashRequestLimit, normalizeOutputPolicy } from './output-policy.js';
import { combinedDecisionUsage } from './screening.js';
import { pluginDirectory } from './credentials.js';
import { createDecisionRouter, isDecisionMode } from './decisions.js';
import { JevClient } from './jev-client.js';
import { ProgressPipeline, MODES, usesJeV } from './pipeline.js';
import path from 'node:path';
import { StateStore } from './state-store.js';
import { primeSessionContext, userGoal } from './session-context.js';
import fs from 'node:fs';
import { createNarrator } from './narrator.js';
import { createPricingReader, combineUsage } from './light-usage.js';
import { createCostIntegration } from './cost-integration.js';
import { createKeyManager } from './key-manager.js';

export const name = 'dsh-jev-thinkout';
export const version = '0.7.4';
export const inject = ['llm'];

export async function apply(ctx, config = {}) {
  const sessions = new Map();
  const routes = new Map();
  const beforeHeader = new WeakMap();
  const enabled = config.enabled !== false;
  let pricingService;
  const storageDirectory=config.storageDir || pluginDirectory();
  const billing=createCostIntegration({getService:()=>pricingService,onChange:id=>sessions.get(id)?.changed(),outboxFile:path.join(storageDirectory,'billing-outbox.json')});
  const recordUsage=(kind,record)=>{
    const pipeline=sessions.get(record.sessionId);if(!pipeline)return;
    const ledger=kind==='jev-decision'?pipeline.jevUsage:pipeline.lightUsage;
    const saved=ledger.add(record);
    billing.submit(record.sessionId,kind,saved);pipeline.changed();
  };
  const decisions = createDecisionRouter();
  const client = new JevClient({ timeoutMs:10000,
    onUsage:record=>recordUsage('jev-decision',record) });
  let credentialService;
  const keys=createKeyManager({client,credentialFile:config.credentialFile ?? path.join(storageDirectory, 'jev-key.xml'),getCredentials:()=>credentialService});
  await keys.initialize();
  ctx.inject(['credentials'],scope=>{
    const service=scope.get('credentials');
    if(typeof service?.resolve!=='function')return;
    credentialService=service;void keys.initialize();
    scope.effect?.(()=>()=>{if(credentialService===service)credentialService=null;});
  });
  ctx.inject(['costMeter'],scope=>{
    const service=scope.get('costMeter');
    if(typeof service?.getPriceCatalog==='function')pricingService=service;
    for(const [id,pipeline] of sessions) {
      for(const record of pipeline.jevUsage.state.records)billing.submit(id,'jev-decision',record);
      for(const record of pipeline.lightUsage.state.records)billing.submit(id,'jev-summary',record);
    }
    void billing.reconnect();
    scope.effect?.(()=>()=>{if(pricingService===service)pricingService=null;});
  });
  const getPricing=createPricingReader(()=>pricingService);
  // DSH 0.4 ships translation as an optional bundle. Bind changes to open sessions too.
  let translator;
  ctx.inject(['translator'], scope => {
    const service = scope.get('translator');
    if (typeof service?.resolve !== 'function' || typeof service.translate !== 'function') return;
    translator = service;
    for (const session of sessions.values()) session.translator = service;
    scope.effect?.(() => () => {
      if (translator !== service) return;
      translator = undefined;
      for (const session of sessions.values()) session.translator = undefined;
    });
  });
  const canNarrate=enabled && config.naturalSummaries!==false && typeof ctx.llm?.prepareCall==='function';
  const narrator=canNarrate?createNarrator(ctx.llm,{
    getPricing,getBilling:billing.supported,onUsage:record=>recordUsage('jev-summary',record),
  }):null;
  // Only the named free screener is automatic. Never infer another
  // provider from a key, an old config or a cached session.
  const summaryMode = canNarrate ? 'opencode' : 'local';
  const appearance=['orbit','whale','native','none'].includes(config.appearance)?config.appearance:'whale';
  const summaryAppearance=config.summaryAppearance==='plain'?'plain':'tagged';
  const showStatusBar=config.showStatusBar!==false;
  const flowDirection=config.flowDirection==='vertical'?'vertical':'horizontal';
  const maxSessions = 32;
  const store = new StateStore(storageDirectory);
  if(config.runtimeStatusFile) {
    try {
      fs.writeFileSync(config.runtimeStatusFile,JSON.stringify({
        version,pid:process.pid,uiRevision:config.uiRevision??null,presentation:'stage-summary-v3',taskSummary:true,naturalSummaries:!!narrator,summaryMode,appearance,summaryAppearance,flowDirection,
        startedAt:new Date().toISOString(),configured:!!client.apiKey,
      },null,2),{mode:0o600});
    } catch {}
  }
  const allowedWorkspace = config.workspace ? path.resolve(config.workspace).toLowerCase() : null;
  const unsavedStops=new Set();
  const initialMode=(id,state)=>summaryMode==='opencode' && !unsavedStops.has(id) &&
    store.allowsDefault(id,state) ? 'opencode' : 'local';
  function rememberStop(id,paused) {
    if(store.setPaused(id,paused))unsavedStops.delete(id);
    else unsavedStops.add(id);
  }
  const get = id => {
    if (!sessions.has(id)) {
      if (sessions.size >= maxSessions) {
        const old = [...sessions].find(([,s])=>!s.running && !s.busy && !s.decisionPending && !s.refinements.size);
        if (!old) return null;
        old[1].dispose(); sessions.delete(old[0]); routes.delete(old[0]);
      }
      const saved=store.read(id);
      let hadFallback=false;
      const pipeline=new ProgressPipeline({sessionId:id,client,decisions,translator,narrator,
        summaryMode:initialMode(id,saved),appearance,summaryAppearance,showStatusBar,flowDirection,
        outputPolicy:config.outputPolicy,onChange:state=>{
          if(state.decisionFallback && !hadFallback)rememberStop(id,true);
          hadFallback=!!state.decisionFallback;
          store.schedule(state);
        }});
      pipeline.restore(saved);
      sessions.set(id,pipeline);
      for(const record of pipeline.jevUsage.state.records)billing.submit(id,'jev-decision',record);
      for(const record of pipeline.lightUsage.state.records)billing.submit(id,'jev-summary',record);
    }
    return sessions.get(id);
  };
  // This official event observes only Agent work. Auxiliary translation calls
  // do not create an Agent stream and therefore cannot recurse into JeV.
  ctx.on('agent/assistant-stream', ({agent,frame}) => {
    if (!enabled) return;
    const id = agent?.session?.id;
    if (!id) return;
    // Agent model fields differ between host versions; request/header supplies
    // the authoritative route before assistant frames arrive.
    const session = sessions.get(String(id));
    if (session && routes.get(String(id)) === 'listening') session.onFrame(frame);
  }, {global:true});
  ctx.on('session/event', (session,event) => {
    const id = String(session.id);
    // Requests can precede the first header and the first UI poll.
    // Only live events may prime an online session. Never replay its log.
    if (enabled && routes.get(id) !== 'listening' && ['turn/start','user/message','todo/write'].includes(event.type)) {
      if (event.type === 'user/message' && !userGoal(event)) return;
      const pipeline = sessions.get(id) ?? (summaryMode==='opencode' && event.type==='user/message' ? get(id) : null);
      if (!pipeline || pipeline.summaryMode === 'local') return;
      const prior = beforeHeader.get(pipeline);
      const events = prior?.contextId === pipeline.contextId ? prior.events : new Map();
      events.set(event.type, event);
      beforeHeader.set(pipeline, {contextId:pipeline.contextId, events});
      return;
    }
    if (event.type === 'request/header') {
      const route = event.data?.header?.config;
      const workspaceMatches = !allowedWorkspace || (typeof session.header?.cwd === 'string' &&
        path.resolve(session.header.cwd).toLowerCase() === allowedWorkspace);
      const supported = enabled && workspaceMatches && ['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-v4-pro'].includes(route?.model) && ['deepseek-official','deepseek-account'].includes(route.provider);
      const previousRoute = routes.get(id);
      routes.set(id,supported ? 'listening' : !enabled ? 'disabled' : !workspaceMatches ? 'workspace_filtered' : 'unsupported_model');
      while(routes.size>128)routes.delete(routes.keys().next().value);
      if (supported) {
        const pipeline = get(id);
        if (!pipeline) { routes.set(id, 'sessions_busy'); return; }
        pipeline.provider=route.provider;
        if (previousRoute !== 'listening') {
          pipeline.running = true;
          const pending = beforeHeader.get(pipeline);
          beforeHeader.delete(pipeline);
          if (pipeline.summaryMode === 'local') primeSessionContext(pipeline,session);
          else if (pending?.contextId === pipeline.contextId) {
            for (const item of pending.events.values()) pipeline.onEvent(item);
          }
        }
      }
      else {
        const pipeline = sessions.get(id);
        if (pipeline) beforeHeader.delete(pipeline);
        pipeline?.cancelPending(false);
        pipeline?.setSummaryMode('local');
        pipeline?.tools.clear();
        pipeline?.setRunning(false);
      }
    }
    if (routes.get(id) === 'listening') sessions.get(id)?.onEvent(event);
  }, {global:true});
  ctx.on('agent/status', ({agent,status}) => {
    const id = String(agent?.session?.id);
    if (routes.get(id) === 'listening') sessions.get(id)?.setRunning(status==='running');
  }, {global:true});
  ctx.inject(['connection'], connectionCtx => {
    const connection=connectionCtx.get('connection');
    // /api's single interceptor belongs to DSH's Remote gateway. An exact
    // Fetch route coexists with it and retains DSH's owner-only admission.
    const register=(method,handle)=>connection.fetch.register({path:`/api/${method}`,methods:['POST'],requestBody:'buffered',fetch:async request=>{
      let envelope;
      try {envelope=await request.json();} catch {return new Response('Invalid JSON',{status:400});}
      if(envelope?.type!=='client-request' || envelope.method!==method ||
          typeof envelope.rpcId!=='string' || !envelope.rpcId || envelope.rpcId.length>128 ||
          typeof envelope.payload?.sessionId!=='string' || !envelope.payload.sessionId || envelope.payload.sessionId.length>256) {
        return new Response('Invalid request',{status:400});
      }
      return handle(envelope);
    }});
    // Keep fine-grained billing IDs, raw goals and timing samples on the host.
    const visibleState = (id, state) => {
      if (!state) return null;
      const { taskGoal, ...view } = state;
      for (const name of ['lightUsage', 'jevUsage']) {
        if (state[name]) {
          const { records, ...totals } = state[name];
          view[name] = totals;
        }
      }
      if (view.stats) view.stats = { narrated:view.stats.narrated };
      return { ...view, summaryMode:currentMode(id,state),
        running:sessions.has(id) && !!state.running, busy:sessions.has(id) && !!state.busy };
    };
    const currentMode = (id,state) => sessions.get(id)?.summaryMode ?? initialMode(id,state);
    const result=(id,state)=>({
      version,enabled,stopNotSaved:unsavedStops.has(id),outputPolicy:state?.outputPolicy??normalizeOutputPolicy(config.outputPolicy),
      flashLimit:flashRequestLimit(state?.outputPolicy??config.outputPolicy),
      decisionProviders:decisions.status(),translatorAvailable:!!translator,flashAvailable:!!narrator,configured:!!client.apiKey,connection:keys.status(),billingIntegration:billing.status(),summaryMode:currentMode(id,state),appearance:state?.appearance??appearance,summaryAppearance:state?.summaryAppearance??summaryAppearance,showStatusBar:state?.showStatusBar??showStatusBar,flowDirection:state?.flowDirection??flowDirection,
      observation:routes.get(id)||'not_observed',
      state:visibleState(id,state),
    });
    let overviewUntil=0,overview;
    register('jev-progress/overview',async envelope=>{
      if(Date.now()>overviewUntil){
        const states=new Map(store.readAll().map(state=>[state.sessionId,state]));
        for(const [id,pipeline]of sessions)states.set(id,pipeline.snapshot());
        overview={sessionId:envelope.payload.sessionId,title:'插件用量',summaryMode,appearance,summaryAppearance,showStatusBar:false,
          decisionUsage:combinedDecisionUsage([...states.values()]),
          jevUsage:combineUsage([...states.values()].map(s=>s.jevUsage)),lightUsage:combineUsage([...states.values()].map(s=>s.lightUsage)),
          retainedSessions:states.size,graph:{nodes:[],relations:[],tasks:[]},messages:[]};overviewUntil=Date.now()+5000;
      }
      return Response.json({type:'server-response',rpcId:envelope.rpcId,result:{ok:true,value:result(envelope.payload.sessionId,overview)}});
    });
    register('jev-progress/state',async envelope=>{
      const id=envelope.payload.sessionId;
      let state=sessions.get(id)?.snapshot()??store.read(id);
      if(state && state.presentation!=='stage-summary-v3')state={sessionId:id,presentation:'stage-summary-v3',
        title:state.title,message:'旧版逐句记录已收起，新任务将按阶段总结展示',
        graph:{nodes:[],relations:[],tasks:[]},messages:[],running:false,busy:false,stats:{}};
      return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:true,value:result(id,state)}});
    });
    register('jev-progress/provider-key',async envelope=>{
      const {sessionId:id,provider,accountId,key}=envelope.payload;
      let answer;
      try {
        if(!isDecisionMode(provider)) throw Object.assign(Error(),{code:'invalid_provider'});
        // A key has process-wide scope. Don't transfer the user's existing
        // consent to another account without first stopping that mode.
        if ([...sessions.values()].some(p=>p.summaryMode===provider)) throw Object.assign(Error(),{code:'provider_busy'});
        decisions.add(provider,{accountId,key});
        answer={ok:true,value:result(id,sessions.get(id)?.snapshot()??store.read(id))};
      } catch (error) {
        const code=['invalid_provider','invalid_account_id','invalid_provider_key','provider_busy'].includes(error.code)
          ? error.code : 'provider_key_failed';
        answer={ok:false,error:{code}};
      }
      return Response.json({type:'server-response',rpcId:envelope.rpcId,result:answer});
    });
    for(const method of ['import-key','check-key'])register(`jev-progress/${method}`,async envelope=>{
      try {
        if(method==='import-key')await keys.importKey(envelope.payload.key);
        else await keys.check();
        return Response.json({type:'server-response',rpcId:envelope.rpcId,result:{ok:true,value:result(envelope.payload.sessionId,sessions.get(envelope.payload.sessionId)?.snapshot()??store.read(envelope.payload.sessionId))}});
      }catch(error){return Response.json({type:'server-response',rpcId:envelope.rpcId,result:{ok:false,error:{code:/^[a-z_]{1,40}$/.test(error?.code)?error.code:'key_save_failed'}}});}
    });
    register('jev-progress/policy',async envelope=>{
      const {sessionId:id,policy}=envelope.payload;
      if(!policy||typeof policy!=='object'||Array.isArray(policy))return new Response('Invalid output policy',{status:400});
      const pipeline=get(id);if(!pipeline)return new Response('Busy',{status:503});
      // Display changes arrive as a single-field patch. Never replace a
      // frequency or threshold from an older window when toggling detail.
      const changeDetail=Object.keys(policy).length===1 && Object.hasOwn(policy,'detail');
      pipeline.setOutputPolicy(changeDetail ? {...pipeline.outputPolicy,detail:policy.detail}
        : {...policy,detail:pipeline.outputPolicy.detail});
      store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
    register('jev-progress/mode',async envelope=>{
      const {sessionId:id,mode}=envelope.payload;
      if(!MODES.includes(mode))return new Response('Invalid summary mode',{status:400});
      const pipeline=get(id);
      if(!pipeline)return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:false,error:{code:'jev_sessions_busy'}}});
      const error = mode === 'clef' && !decisions.status().clef.configured ? 'missing_key'
        : usesJeV(mode) && !client.apiKey ? 'missing_key'
        : mode === 'native' && !translator ? 'translator_unavailable'
        : (['light','flash'].includes(mode) || isDecisionMode(mode)) && !narrator ? 'narrator_unavailable' : null;
      if (error) return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:false,error:{code:error}}});
      if (pipeline.summaryMode !== mode) beforeHeader.delete(pipeline);
      pipeline.setSummaryMode(mode);
      rememberStop(id,mode!=='opencode');
      store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
    register('jev-progress/appearance',async envelope=>{
      const {sessionId:id,appearance}=envelope.payload;
      if(!['orbit','whale','native','none'].includes(appearance))return new Response('Invalid appearance',{status:400});
      const pipeline=get(id);
      if(!pipeline)return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:false,error:{code:'jev_sessions_busy'}}});
      pipeline.setAppearance(appearance);
      store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
    register('jev-progress/summary-appearance',async envelope=>{
      const {sessionId:id,appearance}=envelope.payload;
      if(!['plain','tagged'].includes(appearance))return new Response('Invalid summary appearance',{status:400});
      const pipeline=get(id);
      if(!pipeline)return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:false,error:{code:'jev_sessions_busy'}}});
      pipeline.setSummaryAppearance(appearance);store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
    register('jev-progress/display',async envelope=>{
      const {sessionId:id,visible}=envelope.payload;
      if(typeof visible!=='boolean')return new Response('Invalid display setting',{status:400});
      const pipeline=get(id);
      if(!pipeline)return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:false,error:{code:'jev_sessions_busy'}}});
      pipeline.setDisplay(visible);store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,
        result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
    register('jev-progress/flow-direction',async envelope=>{
      const {sessionId:id,direction}=envelope.payload;
      if(!['horizontal','vertical'].includes(direction))return new Response('Invalid flow direction',{status:400});
      const pipeline=get(id);if(!pipeline)return new Response('Busy',{status:503});
      pipeline.setFlowDirection(direction);store.schedule(pipeline.snapshot());store.flush();
      return Response.json({type:'server-response',rpcId:envelope.rpcId,result:{ok:true,value:result(id,pipeline.snapshot())}});
    });
  });
  const service = { sessions, client, get, snapshot:id=>sessions.get(id)?.snapshot() ?? null };
  ctx.provide('jevProgress',service);
  ctx.effect(()=>()=>{ billing.dispose();for(const session of sessions.values()) {store.schedule(session.snapshot());session.dispose();} decisions.dispose();store.flush();sessions.clear();routes.clear(); });
}
