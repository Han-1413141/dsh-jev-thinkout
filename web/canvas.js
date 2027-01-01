import { progressIcon, uiIcon } from './icons.js';

import {taskGraph,layoutTaskGraph} from './graph.js';
import {mountTaskFlow} from './flow.js';

let dialogSequence=0;

/** Preserve task functions; arrange dependencies and parallel branches. */
export function compactGraph(graph,turn,width=960,messages=[],branch='all') {
  return layoutTaskGraph(taskGraph(graph,turn,messages,branch));
}

/** Compact history for the current request. */
export function progressHistory(state) {
  const entries=new Map();
  for(const message of state?.messages??[]) {
    if(message.kind!=='progress'||message.cancelled)continue;
    if(state.goalSeq!=null&&message.goalSeq!==state.goalSeq)continue;
    for(const part of message.parts?.length?message.parts:[message]) {
      if(!part.cancelled&&part.text)entries.set(part.activity??part.id??part.text,{...part});
    }
  }
  return [...entries.values()].sort((a,b)=>(a.sourceAt??a.at??0)-(b.sourceAt??b.at??0)).slice(-40);
}

// Keep service details in settings. An idle bar only needs the JeV history control.
export function progressBarLabel(state, mode, routeNote) {
  if (routeNote) return routeNote;
  if (mode === 'local' && state.decisionFallback) {
    if (typeof state.decisionFallback==='string' && !state.running) return state.decisionFallback;
    return '本轮已退回本机 · ' + (state.message || '重新选择服务可联网');
  }
  if (state.issue) return state.issue;
  if (state.running) return state.message || '正在分析任务';
  if (state.turn == null) return '';
  return state.busy ? '本轮已结束，正在整理进度' : '本轮已结束';
}

const decisionNames = {
  opencode:'OpenCode Jev 1.13 Free', edgeone:'腾讯云 EdgeOne Jev',
  qiniu:'七牛云 Modelink Jev 1.14', clef:'Cloudflare Clef Flash',
};
const domesticJev = {
  edgeone:{
    link:'https://console.cloud.tencent.com/edgeone/makers?subTab=apikey&tab=models',
    guide:'https://cloud.tencent.com/document/product/1552/138731',
    setup:'在 Makers 的 Models → API Key 创建密钥，不要使用腾讯云 SecretKey。',
  },
  qiniu:{
    link:'https://portal.qiniu.com/ai-inference/api-key',
    guide:'https://docs.modelink.ai/models-capabilities/model-jev',
    setup:'在七牛云 AI 大模型推理控制台创建 API Key，并确认可调用 Jev 1.14。',
  },
};
export function sourceWarning({stopNotSaved,fallback,blocked,missing}) {
  if (stopNotSaved) return '设置未能写入磁盘，重启前请检查。';
  if (fallback) return String(fallback);
  if (blocked) return 'OpenCode 在当前地区不可用。可接入其他 Jev，或留在本机。';
  if (missing) return '默认来源 '+decisionNames[missing]+' 需要重新填写密钥。';
  return '';
}

export function connectionError(code) {
  return ({
    invalid_provider_key:'密钥格式有误，请重新复制。',
    missing_key:'请先填写这个服务的 API Key。',
    provider_busy:'请先停止使用此密钥的会话联网，再更换密钥或重新检测。',
    region:'当前地区无法使用该服务，请换一个 Jev 来源。',
    http_401:'密钥无效或已过期，请核对所属平台。',
    http_402:'额度不足，请在服务商控制台查看用量。',
    http_403:'没有使用权限，请确认账号已开通 Jev。',
    http_429:'调用过于频繁或额度已用完，请稍后再试。',
    timeout:'连接超时，请稍后重试。',
    invalid_response:'未收到可识别的模型结果，请检查模型权限。',
    default_save_failed:'未能保存新会话默认来源，请检查写入权限。',
  })[code] || '连接失败，请检查网络或换一个 Jev 来源。';
}

/** Treat a missing capability as unavailable when a new client meets an older host. */
export function decisionModeStatus(mode, providers, flashAvailable) {
  if (!Object.hasOwn(decisionNames, mode)) return null;
  const configured = providers?.[mode]?.configured;
  const reason = typeof configured !== 'boolean' ? '请更新宿主侧插件后再使用此服务。'
    : flashAvailable !== true ? '当前无法使用 DeepSeek Flash 转述，请检查渠道和摘要设置。' : '';
  return {reason, needsKey:mode !== 'opencode' && !configured, configured:configured === true};
}

/** Read only the chosen service's fields. Never keep values in a draft or after a failed request. */
export function takeProviderCredentials(provider, form) {
  const account = form.querySelector('.jev-account');
  const token = form.querySelector('.jev-token');
  const openCodeKey = form.querySelector('.jev-opencode-key');
  try {
    if (provider === 'clef') return {provider, accountId:account.value.trim(), key:token.value.trim()};
    if (provider === 'opencode') return {provider, accountId:'', key:openCodeKey.value.trim()};
    return null;
  } finally {
    account.value = token.value = openCodeKey.value = '';
  }
}

export function mountProgress(container, { load, onSnapshot, dismissWelcome, setMode, setAppearance, setSummaryAppearance, setDisplay, setOutputPolicy, setFlowDirection, importKey, checkKey, providerKey, providerCheck, page = false, expanded = false } = {}) {
  const phase = {understand:'理解需求',research:'查阅资料',plan:'制定方案',implement:'实现功能',verify:'验证结果',debug:'排查问题',deliver:'整理交付',other:'处理任务'};
  const status = {recorded:'已记录',planned:'准备开始',active:'进行中',reported_done:'已报告完成',blocked:'遇到阻碍',completed:'已验证完成',failed:'失败',canceled:'已取消'};
  const root = document.createElement('div'); root.className='jev';
  root.innerHTML = `<section class="jev-history" aria-label="进度历史" hidden><header><span>进度历史</span><button class="jev-history-close" aria-label="收起进度历史">${uiIcon('close')}</button></header><div class="jev-history-list"></div></section>
  <section class="jev-welcome" aria-label="首次接入 JeV" hidden>
    <div><strong>第一次使用 JeV？</strong><p>默认由 OpenCode 筛选片段，Flash 转述另计费。国内可选腾讯云或七牛云。</p></div>
    <div class="jev-welcome-actions"><button type="button" class="jev-welcome-start">接入国内 Jev</button><button type="button" class="jev-welcome-dismiss">沿用 OpenCode</button></div>
  </section>
  <div class="jev-bar"><button class="jev-status-toggle" aria-expanded="false" aria-label="展开进度历史"><span class="jev-status-icon"></span><span class="jev-brand">JeV</span><span class="jev-status-native" hidden>思考<span class="jev-native-separator">·</span></span><span class="jev-current" role="status"></span><span class="jev-history-count"></span><svg class="jev-history-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="m4 10 4-4 4 4" stroke="currentColor" stroke-width="1.3"/></svg></button><button type="button" class="jev-recover" hidden>更换 Jev</button><button class="jev-open" title="查看任务流程" aria-label="任务流程">流程</button><button class="jev-settings-open" aria-label="进度设置" title="进度设置"><svg viewBox="0 0 20 20" width="16" height="16" fill="none"><path d="M4 5h12M4 10h12M4 15h12" stroke="currentColor" stroke-width="1.2"/><circle cx="7" cy="5" r="2" fill="var(--dsw-alias-bg-base,#fff)" stroke="currentColor"/><circle cx="13" cy="10" r="2" fill="var(--dsw-alias-bg-base,#fff)" stroke="currentColor"/><circle cx="8" cy="15" r="2" fill="var(--dsw-alias-bg-base,#fff)" stroke="currentColor"/></svg></button></div>
  <dialog class="jev-settings-dialog" aria-label="进度设置"><header><div><h2>进度设置</h2><p>当前会话</p></div><button class="jev-settings-close" aria-label="关闭进度设置">${uiIcon('close')}</button></header>
  <nav class="jev-sections" aria-label="进度设置分组">
    <button type="button" data-pane="mode" aria-pressed="true">进度来源</button>
    <button type="button" data-pane="view" aria-pressed="false">显示</button>
    <button type="button" data-pane="usage" aria-pressed="false">连接与用量</button>
  </nav>
  <div class="jev-setting-section jev-source">
    <p class="jev-fallback" role="status"></p>
    <div class="jev-gateways" hidden>
      <strong>国内 Jev 接入</strong><p class="jev-steps">选平台 → 获取并验证 API Key → 确认启用</p>
      <div class="jev-gateway-options">
        <button type="button" data-jev-gateway="edgeone">腾讯云 EdgeOne<small>共享免费额度 · 仅试用</small></button>
        <button type="button" data-jev-gateway="qiniu">七牛云 Modelink<small>大陆接入点 · 按量计费</small></button>
      </div>
    </div>
    <div class="jev-quick" hidden>
      <strong>Jev 限时免费筛选 · Flash 付费转述</strong>
      <p class="jev-quick-route"></p>
      <p class="jev-quick-privacy">候选片段发给 OpenCode 及上游，选中片段、任务类别和近期小结发给当前 DeepSeek 渠道。Flash 另行计费。</p>
      <div class="jev-mode-actions"><button class="jev-quick-start" type="button">停止本会话联网</button></div>
    </div>
    <details class="jev-advanced"><summary>其他设置</summary>
    <label class="jev-setting-label">进度来源<select class="jev-mode" aria-label="进度来源">
      <option value="local">本机识别</option>
      <option value="flash">本机 + Flash 转述 · 计费</option>
      <option value="edgeone">腾讯云 EdgeOne Jev</option>
      <option value="qiniu">七牛云 Modelink Jev 1.14</option>
      <option value="clef">Cloudflare Clef Flash 筛选</option>
      <option value="opencode">OpenCode Jev 1.13 Free 筛选</option>
      <optgroup label="旧版 System Duo · 仅限成人非商用研究">
        <option value="jev">旧版 System Duo 筛选</option>
        <option value="light">旧版 System Duo + Flash 摘要 · 计费</option>
        <option value="native">旧版 System Duo + 原生翻译</option>
      </optgroup>
    </select></label>
    <p class="jev-mode-note"></p>
    <form class="jev-access" autocomplete="off" hidden>
      <div class="jev-access-guide" hidden>
        <p></p>
        <a class="jev-access-link" target="_blank" rel="noopener noreferrer">获取 API Key ↗</a>
        <a class="jev-access-doc" target="_blank" rel="noopener noreferrer">接入说明 ↗</a>
        <input type="password" aria-label="Jev 服务 API Key" autocomplete="off" spellcheck="false">
      </div>
      <button class="jev-probe" type="submit">测试连接</button>
      <small>只发送一句固定测试文本，可能消耗筛选额度。</small>
      <p class="jev-probe-result" role="status"></p>
    </form>
    <p class="jev-service-note"></p>
    <label class="jev-default-option" hidden><input type="checkbox">同时设为本机新会话默认来源</label>
    <div class="jev-consent" hidden>
      <p>仅限年满 18 岁的用户进行非商业研究与评估。启用后，任务目标、思考片段和部分工具信息将发往 System Duo。服务方记录请求和响应，可用于训练并公开脱敏数据。请勿用于敏感或机密任务。</p>
      <p><a href="https://app.vllm-sr.ai/terms" target="_blank" rel="noopener noreferrer">使用条款</a>　<a href="https://app.vllm-sr.ai/privacy" target="_blank" rel="noopener noreferrer">隐私说明</a></p>
    </div>
    <div class="jev-mode-actions"><button type="button" class="jev-apply-mode" hidden></button><button type="button" class="jev-configure" hidden>配置凭据</button></div>
    <div class="jev-local-note"></div>
    </details>
    <p class="jev-save-mode" role="status"></p>
  </div>
  <div class="jev-setting-section jev-policy-section"><label class="jev-setting-label">筛选频率 <select class="jev-frequency" aria-label="筛选频率"><option value="less">较少</option><option value="standard">适中</option><option value="more">较多</option></select></label><label class="jev-setting-label jev-strictness-label">筛选严格程度 <select class="jev-strictness" aria-label="筛选严格程度"><option value="inclusive">宽松</option><option value="balanced">均衡</option><option value="strict">严格 · 重要进展优先</option></select></label><p>只整理有新内容的进展。</p>
  <details class="jev-thresholds"><summary>${uiIcon('chevron')}调整具体阈值</summary><label>新信息置信阈值 <output class="jev-novelty-value"></output><input class="jev-novelty" aria-label="新信息置信阈值" type="range" min="0.5" max="0.95" step="0.05"></label><label>进展置信阈值 <output class="jev-worth-value"></output><input class="jev-worth" aria-label="进展置信阈值" type="range" min="0.3" max="0.95" step="0.05"></label><label>信息重要程度 <output class="jev-significance-value"></output><input class="jev-significance" aria-label="信息重要程度" type="range" min="0" max="4" step="0.2"></label><p>阈值越高，输出越少、筛选越严格。无关细节和重复句子始终过滤。</p><button class="jev-policy-reset" type="button">恢复默认</button></details><p class="jev-policy-note" role="status"></p></div>
  <div class="jev-setting-section"><label class="jev-setting-label">聊天详细程度 <select class="jev-chat-detail" aria-label="聊天详细程度">
    <option value="brief">概括</option><option value="key" selected>关键进展（默认）</option><option value="detail">详细</option>
  </select></label><p class="jev-detail-note"></p><p class="jev-detail-status" role="status"></p></div>
  <div class="jev-setting-section"><label class="jev-setting-label">小结样式 <select class="jev-summary-appearance" aria-label="小结样式"><option value="plain">原生正文</option><option value="tagged">行内小结</option></select></label><p class="jev-summary-appearance-note" role="status">行内小结用灰色短标签区分进度和回答。</p></div>
  <div class="jev-setting-section"><label class="jev-setting-label">流程方向 <select class="jev-flow-direction-setting" aria-label="流程方向"><option value="horizontal">横向 · 从左到右</option><option value="vertical">竖向 · 从上到下</option></select></label><p class="jev-flow-direction-note" role="status">按会话保存，流程窗口也可直接切换。</p></div>
  <div class="jev-setting-section"><label class="jev-setting-label">进度外观 <select class="jev-appearance" aria-label="进度外观"><option value="whale">蓝色动态鲸尾</option><option value="orbit">动态思考</option><option value="native">原生思考标签</option><option value="none">纯文字 · 无标识</option></select></label><div class="jev-appearance-preview" data-jev-animate="true"></div><p class="jev-appearance-note" role="status">执行时播放，结束后静止</p></div>
  <div class="jev-setting-section"><label class="jev-display-label"><span>显示输入框上方的进度<small>关闭后仍可查看流程和设置</small></span><input class="jev-display-switch" type="checkbox" role="switch" aria-label="显示输入框上方的进度" checked></label><p class="jev-display-note" role="status"></p></div>
  <div class="jev-setting-section"><h3>插件调用与费用</h3><div class="jev-usage"></div><p class="jev-usage-note"></p><p>Flash 金额为目录估算。筛选服务的实际额度和费用以各服务商为准。</p></div>
  <div class="jev-setting-section jev-key-section">
    <h3>筛选服务</h3>
    <p class="jev-get-started"></p>
    <p>国内 Jev 密钥可在会话的「进度设置 → 进度来源」中填写。下方可管理其他服务的凭据。</p>
    <details class="jev-advanced jev-credentials"><summary>管理凭据（可选）</summary>
    <label class="jev-setting-label">筛选服务<select class="jev-provider" aria-label="筛选服务">
      <option value="opencode">OpenCode Jev 1.13 Free</option>
      <option value="clef">Cloudflare Clef Flash</option>
      <option value="legacy">旧版 System Duo</option>
    </select></label>
    <form class="jev-key-form jev-provider-form" autocomplete="off">
      <p class="jev-provider-status"></p>
      <div class="jev-clef-fields" hidden>
        <label>Cloudflare Account ID<input class="jev-account" type="password" autocomplete="off" spellcheck="false" required></label>
        <label>Cloudflare API Token（需 Workers AI 权限）<input class="jev-token" type="password" autocomplete="off" spellcheck="false" required></label>
      </div>
      <label class="jev-opencode-field">OpenCode API Key<input class="jev-opencode-key" type="password" autocomplete="off" spellcheck="false" required disabled></label>
      <p>凭据仅存于本次 DSH 进程的内存，供选择该服务的会话使用。设置凭据不会自动开启联网。</p>
      <div><button type="submit" class="jev-provider-save" disabled>暂存凭据</button></div>
      <p class="jev-provider-result" role="status"></p>
    </form>
    <div class="jev-legacy" hidden>
      <div class="jev-key-heading"><h3>旧版 System Duo</h3><span class="jev-key-state"></span></div>
      <p>仅限年满 18 岁的用户进行非商业研究与评估。服务方记录请求和响应。<a href="https://app.vllm-sr.ai/keys" target="_blank" rel="noopener noreferrer">申请 System Duo Key</a></p>
      <p>验证只检查 Key，不上传会话，也不会自动启用联网。<a href="https://app.vllm-sr.ai/docs/limits" target="_blank" rel="noopener noreferrer">查看免费限额</a></p>
      <form class="jev-key-form"><label>System Duo API Key<input class="jev-key-input" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴 sk-vsr- 开头的 Key" aria-label="System Duo API Key"></label><div><button class="jev-key-import" type="submit">验证并导入</button><button class="jev-key-check" type="button">检查连接</button></div></form><p class="jev-key-note" role="status">凭据保存在本机，供本机选择旧版 System Duo 的会话使用。</p>
    </div>
    </details>
  </div></dialog>
  <dialog class="jev-dialog jev-flow-dialog" aria-label="任务流程"><header><div><h2>任务流程</h2><p class="jev-subtitle"></p></div><button class="jev-close" aria-label="关闭流程图">${uiIcon('close')}</button></header>
  <div class="jev-toolbar"><span class="jev-live"></span><select class="jev-turn" aria-label="选择任务轮次"></select><select class="jev-branch" aria-label="任务或功能分支"><option value="all">全部任务与分支</option></select><select class="jev-flow-direction" aria-label="流程排列方向"><option value="horizontal">横向流程</option><option value="vertical">竖向流程</option></select><span class="jev-caption"><i class="jev-legend-serial"></i>串行 <i class="jev-legend-parallel"></i>并行 <i class="jev-legend-parent"></i>父子</span><div class="jev-flow-actions"><button class="jev-locate">定位当前</button><button class="jev-expand-all">展开全部</button><div class="jev-zoom-controls"><button class="jev-minus" aria-label="缩小">${uiIcon('minus')}</button><span class="jev-scale">100%</span><button class="jev-plus" aria-label="放大">${uiIcon('plus')}</button><button class="jev-fit">适应宽度</button></div></div></div>
  <div class="jev-main"><div class="jev-flow-host"></div></div>
  <footer><span>父任务包含子任务 · 点击节点查看进展</span><span class="jev-metrics"></span></footer></dialog>`;
  container.append(root);
  if(page){root.classList.add('jev-plugin-page');root.querySelector('.jev-settings-dialog').setAttribute('open','');root.querySelector('.jev-settings-dialog h2').textContent='调用用量与服务连接';root.querySelector('.jev-settings-dialog header p').textContent='汇总本机保留的会话';}
  const q=s=>root.querySelector(s), dialog=q('.jev-flow-dialog'), settings=q('.jev-settings-dialog');
  const sections = [...settings.querySelectorAll('.jev-setting-section')];
  for (const section of sections) {
    section.dataset.panel = section.matches('.jev-source,.jev-policy-section') ? 'mode' :
      section.matches('.jev-key-section') || section.querySelector('.jev-usage') ? 'usage' : 'view';
  }
  const panes = [...settings.querySelectorAll('[data-pane]')];
  const providerSelect = q('.jev-provider'), providerForm = q('.jev-provider-form');
  // Each dock owns its own dialog, including when several chats are open.
  const privacy=q('.jev-quick-privacy');
  privacy.id='jev-quick-'+(++dialogSequence);
  q('.jev-quick-start').setAttribute('aria-describedby',privacy.id);
  let decisionProviders, flashAvailable, flashLimit, stopNotSaved;
  let defaultSource='opencode', supportsDefault=false, openCodeBlocked=false, probeVersion=0;
  const access=q('.jev-access'), accessInput=q('.jev-access input'), probeResult=q('.jev-probe-result');
  const defaultOption=q('.jev-default-option'), makeDefault=q('.jev-default-option input');
  function clearDraft() {
    probeVersion++;
    accessInput.value='';
    makeDefault.checked=false;
    probeResult.textContent='';
  }
  function clearCredentials() {
    accessInput.value='';
    for (const input of settings.querySelectorAll('.jev-key-section input')) input.value = '';
  }
  function showPane(name) {
    clearCredentials();
    for (const button of panes) button.setAttribute('aria-pressed', String(button.dataset.pane===name));
    for (const section of sections) section.hidden = section.dataset.panel !== name;
    settings.scrollTop = 0;
  }
  settings.insertBefore(q('.jev-key-section'), q('.jev-usage').parentElement);
  for (const button of panes) button.onclick = () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    showPane(button.dataset.pane);
    if (button.dataset.pane === 'mode') refreshMode();
    if (button.dataset.pane === 'usage' && !keyBusy) {
      const mode = modeDraft ?? selectedMode;
      if (!['local','flash'].includes(mode) && !Object.hasOwn(domesticJev,mode)) selectProvider(Object.hasOwn(decisionNames, mode) ? mode : 'legacy');
    }
  };
  showPane(page ? 'usage' : 'mode');
  const history = q('.jev-history'), historyButton = q('.jev-status-toggle');
  const barLabel = q('.jev-current');
  function updateHistoryLabel() {
    const action = history.hidden ? '展开进度历史' : '收起进度历史';
    historyButton.setAttribute('aria-label', barLabel.textContent ? action+'，'+barLabel.textContent : action);
  }
  function showBarLabel(label) {
    if (barLabel.textContent !== label) barLabel.textContent = label;
    updateHistoryLabel();
  }
  const toggleHistory = (close=!history.hidden) => {
    history.hidden = close;
    historyButton.setAttribute('aria-expanded',String(!close));
    updateHistoryLabel();
    if (!close) {
      q('.jev-history-close').focus();
      const list = q('.jev-history-list');
      list.scrollTop = list.scrollHeight;
    }
  };
  historyButton.onclick = () => toggleHistory();
  q('.jev-history-close').onclick = () => {toggleHistory(true);historyButton.focus();};
  function showDialog(element) {
    toggleHistory(true);
    element.setAttribute('role','dialog');
    element.setAttribute('aria-modal','true');
    if(!element.open)element.showModal();
  }
  for (const modal of [settings,dialog]) modal.addEventListener('close',()=>modal.removeAttribute('aria-modal'));
  const welcome=q('.jev-welcome');
  let welcomeDismissed=false;
  q('.jev-welcome-start').onclick=()=>{
    q('.jev-settings-open').click();
    gatewayButtons[0].focus();
  };
  q('.jev-welcome-dismiss').onclick=async()=>{
    if (!dismissWelcome || welcomeDismissed) return;
    welcomeDismissed=true;
    welcome.hidden=true;
    q('.jev-settings-open').focus();
    try {
      if (!await dismissWelcome() && !disposed) q('.jev-save-mode').textContent='本次已收起引导，重启后可能再次显示。';
    } catch { if(!disposed){welcomeDismissed=false;welcome.hidden=false;} }
  };
  q('.jev-recover').onclick=()=>q('.jev-settings-open').click();
  q('.jev-settings-open').onclick=()=>{
    showPane('mode');showDialog(settings);refreshMode();focusModeControl();
  };
  q('.jev-settings-close').onclick=()=>settings.close();
  const outside=e=>{if(!history.hidden&&!root.contains(e.target))toggleHistory(true);};
  container.ownerDocument.addEventListener('pointerdown',outside);
  root.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    if(dialog.open||(!page && settings.open)) e.stopPropagation();
    else if(!history.hidden){e.stopPropagation();e.preventDefault();toggleHistory(true);historyButton.focus();}
  });
  let current=null,disposed=false,timer,running=false,signature='',selectedTurn=null,selectedBranch='all';
  let connectionStatus={},billingStatus={},keyBusy=false,policySaving=false,selectedPolicy={frequency:'standard',strictness:'balanced',novelty:.7,worth:.5,significance:.5};
  let selectedMode='local',modeSaving=false,requestVersion=0,modeDraft=null,canTranslate=false,canNarrate=false;
  let selectedAppearance='whale',appearanceSaving=false,historySignature='';
  let summaryAppearanceSaving=false,selectedSummaryAppearance='plain';
  const detailNotes = {
    brief:'每轮保留最近的动作，小结优先展示一句发现。',
    key:'每换一个实质动作显示一行，有新发现时补一至两句小结。',
    detail:'展开更多已生成的转述和阶段发现，重复内容仍会合并。',
  };
  const policyControls=['.jev-chat-detail','.jev-frequency','.jev-strictness','.jev-novelty','.jev-worth','.jev-significance','.jev-policy-reset'];
  function showPolicy(){
    const detail=selectedPolicy.detail ?? 'key';
    q('.jev-chat-detail').value=detail;
    q('.jev-detail-note').textContent=detailNotes[detail]+' 只改变本会话的显示，不增加调用。';
    q('.jev-frequency').value=selectedPolicy.frequency;q('.jev-strictness').value=selectedPolicy.strictness;
    for(const key of ['novelty','worth','significance']){q('.jev-'+key).value=selectedPolicy[key];q('.jev-'+key+'-value').textContent=Number(selectedPolicy[key]).toFixed(key==='significance'?1:2);}
  }
  async function savePolicy(policy,detailChange=false){
    const note=q(detailChange?'.jev-detail-status':'.jev-policy-note');
    if(policySaving||!setOutputPolicy)return;policySaving=true;requestVersion++;
    policyControls.forEach(selector=>q(selector).disabled=true);note.textContent='正在保存…';
    if(!detailChange)delete policy.detail;
    try{const value=await setOutputPolicy(policy);if(disposed)return;selectedPolicy=value.state.outputPolicy;render(value);note.textContent=detailChange?'当前聊天已更新。':'已保存，对后续进展生效。';}
    catch{if(!disposed)note.textContent='未能保存，请重试。';}
    finally{policySaving=false;if(!disposed){showPolicy();policyControls.forEach(selector=>q(selector).disabled=!setOutputPolicy);}}
  }
  q('.jev-chat-detail').disabled=!setOutputPolicy;
  q('.jev-chat-detail').onchange=()=>void savePolicy({detail:q('.jev-chat-detail').value},true);
  q('.jev-frequency').onchange=()=>{const p={...selectedPolicy,frequency:q('.jev-frequency').value};delete p.novelty;void savePolicy(p);};
  q('.jev-strictness').onchange=()=>{const p={...selectedPolicy,strictness:q('.jev-strictness').value};delete p.worth;delete p.significance;void savePolicy(p);};
  for(const key of ['novelty','worth','significance']){q('.jev-'+key).oninput=()=>q('.jev-'+key+'-value').textContent=Number(q('.jev-'+key).value).toFixed(key==='significance'?1:2);q('.jev-'+key).onchange=()=>void savePolicy({...selectedPolicy,[key]:Number(q('.jev-'+key).value)});}
  q('.jev-policy-reset').onclick=()=>void savePolicy({});showPolicy();
  const keyErrors={invalid_key:'Key 格式不正确，请只粘贴 sk-vsr- 开头的 Key。',key_unauthorized:'Key 未通过验证，请重新复制有效的 Key。',key_inactive:'这个 Key 已失效，请在官网申请新 Key。',key_network_error:'暂时无法连接 System Duo，请检查网络后重试。',key_rate_limited:'System Duo 当前请求较多，请稍后重试。',key_save_failed:'未能保存 Key，请重试。',key_storage_unavailable:'当前环境暂不支持保存 Key，可配置 JEV_API_KEY 后使用。',key_service_error:'System Duo 服务暂不可用，请稍后重试。',key_invalid_response:'System Duo 返回了无法识别的连接信息。',key_busy:'正在处理连接，请稍候。'};
  function refreshCredentials() {
    const provider = providerSelect.value;
    if(flashAvailable!==undefined)q('.jev-get-started').textContent = flashAvailable
      ? '新会话默认使用' + (decisionNames[defaultSource] || '本机识别') + '。' +
        (defaultSource === 'local' ? '' : 'Flash 转述另行计费。')
      : '当前无法使用 Flash 转述，请检查插件及宿主设置。';
    const isClef = provider === 'clef';
    const status = decisionModeStatus(provider, decisionProviders, flashAvailable);
    q('.jev-legacy').hidden = !!status;
    providerForm.hidden = !status;
    providerSelect.disabled = keyBusy;
    q('.jev-clef-fields').hidden = !isClef;
    q('.jev-opencode-field').hidden = isClef;
    q('.jev-account').disabled = q('.jev-token').disabled = keyBusy || !isClef;
    q('.jev-opencode-key').disabled = keyBusy || provider !== 'opencode';
    q('.jev-key-import').disabled = keyBusy || !importKey || connectionStatus.writable === false;
    q('.jev-key-check').disabled = keyBusy || !checkKey || !connectionStatus.configured;
    if (!status) return;
    const available = !!providerKey && typeof decisionProviders?.[provider]?.configured === 'boolean';
    q('.jev-provider-status').textContent = !available ? '此版本不支持配置该服务，请更新插件。'
      : status.configured ? '已配置凭据。填写新凭据可替换当前配置。'
      : isClef ? '未配置。请填写同一账户的 ID 和 Token。'
      : '无需 Key 即可尝试限时免费服务，也可以在此填写自己的 Key。';
    q('.jev-provider-save').disabled = !available || keyBusy;
    q('.jev-provider-save').textContent = status.configured ? '替换本次凭据' : '暂存凭据';
  }
  function selectProvider(provider) {
    clearCredentials();
    providerSelect.value = provider;
    q('.jev-provider-result').textContent = '';
    refreshCredentials();
  }
  providerSelect.onchange = () => selectProvider(providerSelect.value);
  providerForm.onsubmit = async event => {
    event.preventDefault();
    const provider = providerSelect.value;
    if (disposed || keyBusy || !providerKey || providerForm.hidden || q('.jev-provider-save').disabled) return;
    const result = q('.jev-provider-result');
    keyBusy = true;
    refreshMode();
    const version = ++requestVersion;
    refreshCredentials();
    result.textContent = '正在暂存凭据…';
    try {
      const value = await providerKey(takeProviderCredentials(provider, providerForm));
      if (disposed) return;
      const snapshot = page ? await load() : value;
      if (disposed) return;
      if (version === requestVersion) render(snapshot);
      if (providerSelect.value !== provider) return;
      result.textContent = value?.decisionProviders?.[provider]?.configured
        ? '凭据已暂存，尚未验证。请在会话的「进度来源」中选择服务。'
        : '未确认凭据状态，请重新检查配置。';
    } catch (error) {
      if (disposed || providerSelect.value !== provider) return;
      const errors = {
        invalid_provider_key:'凭据格式有误，请重新复制。',
        invalid_account_id:'请填写有效的 Cloudflare Account ID。',
        provider_busy:'请先在使用这项服务的会话中切回本机，等待当前请求结束后再重试。',
      };
      result.textContent = errors[error?.message] ?? '未能确认凭据状态，请检查配置后重试。';
    } finally {
      keyBusy = false;
      if (!disposed) {refreshCredentials();refreshMode();}
    }
  };
  refreshCredentials();
  async function keyAction(importing){
    if(disposed || keyBusy || providerSelect.value !== 'legacy')return;
    keyBusy=true;requestVersion++;refreshMode();
    refreshCredentials();
    q('.jev-key-note').textContent=importing?'正在验证并保存 Key…':'正在检查连接…';
    try{
      const pending = importing ? importKey(q('.jev-key-input').value) : checkKey();
      clearCredentials();
      const value = await pending;
      if(disposed)return;q('.jev-key-input').value='';render(page?await load():value);
      q('.jev-key-note').textContent=importing?'Key 已保存。请在进度来源中选择是否启用。':'连接正常。';
      refreshMode();
    }catch(error){if(!disposed)q('.jev-key-note').textContent=keyErrors[error.message]??'操作未完成，请重试。';}
    finally{keyBusy=false;if(!disposed){refreshCredentials();refreshMode();}}
  }
  q('.jev-legacy .jev-key-form').onsubmit=event=>{event.preventDefault();void keyAction(true);};
  q('.jev-key-check').onclick=()=>void keyAction(false);
  settings.addEventListener('close',()=>{
    clearCredentials();clearDraft();modeDraft=null;q('.jev-save-mode').textContent='';
  });
  q('.jev-summary-appearance').disabled=!setSummaryAppearance;
  q('.jev-summary-appearance').onchange=async()=>{
    const appearance=q('.jev-summary-appearance').value,previous=selectedSummaryAppearance;
    requestVersion++;summaryAppearanceSaving=true;q('.jev-summary-appearance').disabled=true;
    q('.jev-summary-appearance-note').textContent='正在保存…';
    try {
      const result=await setSummaryAppearance(appearance);if(disposed)return;
      summaryAppearanceSaving=false;render(result);
      q('.jev-summary-appearance-note').textContent='已保存，当前聊天已更新。';
    } catch {
      if(disposed)return;
      q('.jev-summary-appearance').value=previous;
      q('.jev-summary-appearance-note').textContent='未能保存，请重试';
    } finally {summaryAppearanceSaving=false;if(!disposed)q('.jev-summary-appearance').disabled=!setSummaryAppearance;}
  };
  let directionSaving=false,selectedFlowDirection='horizontal';
  async function saveFlowDirection(direction){
    if(directionSaving||!setFlowDirection)return;const previous=selectedFlowDirection;requestVersion++;directionSaving=true;selectedFlowDirection=direction;
    for(const selector of ['.jev-flow-direction','.jev-flow-direction-setting']){q(selector).disabled=true;q(selector).value=direction;}flow.setDirection(direction);q('.jev-flow-direction-note').textContent='正在保存…';
    try{const result=await setFlowDirection(direction);if(disposed)return;directionSaving=false;render(result);q('.jev-flow-direction-note').textContent='已保存 · 切换不影响任务记录和模型上下文';}
    catch{if(disposed)return;selectedFlowDirection=previous;flow.setDirection(previous);for(const selector of ['.jev-flow-direction','.jev-flow-direction-setting'])q(selector).value=previous;q('.jev-flow-direction-note').textContent='未能保存，请重试';}
    finally{directionSaving=false;if(!disposed)for(const selector of ['.jev-flow-direction','.jev-flow-direction-setting'])q(selector).disabled=!setFlowDirection;}
  }
  for(const selector of ['.jev-flow-direction','.jev-flow-direction-setting']){q(selector).disabled=!setFlowDirection;q(selector).onchange=()=>saveFlowDirection(q(selector).value);}
  let displaySaving=false;
  q('.jev-display-switch').disabled=!setDisplay;
  q('.jev-display-switch').onchange=async()=>{
    const visible=q('.jev-display-switch').checked,previous=!visible;
    requestVersion++;displaySaving=true;q('.jev-display-switch').disabled=true;
    root.dataset.showStatusBar=String(visible);if(!visible)toggleHistory(true);
    try {
      const result=await setDisplay(visible);if(disposed)return;
      displaySaving=false;render(result);q('.jev-display-note').textContent='已保存';
    } catch {
      if(disposed)return;
      q('.jev-display-switch').checked=previous;root.dataset.showStatusBar=String(previous);
      q('.jev-display-note').textContent='未能保存，请重试';
    } finally {displaySaving=false;if(!disposed)q('.jev-display-switch').disabled=!setDisplay;}
  };
  const showAppearance=()=>{
    const target=q('.jev-appearance-preview');
    if(target.dataset.appearance!==selectedAppearance) {
      target.dataset.appearance=selectedAppearance;
      target.innerHTML=progressIcon(selectedAppearance)+(selectedAppearance==='native'?'<span>思考<span class="jev-native-separator">·</span></span>':'')+'<span class="jev-preview-text">正在梳理任务方案</span>';
    }
    q('.jev-appearance').value=selectedAppearance;
    const holder=q('.jev-status-icon');
    if(holder.dataset.appearance!==selectedAppearance) {
      holder.dataset.appearance=selectedAppearance;holder.innerHTML=progressIcon(selectedAppearance);
    }
    holder.hidden=selectedAppearance==='none';
    q('.jev-status-native').hidden=selectedAppearance!=='native'||!current?.running;
  };
  q('.jev-appearance').disabled=!setAppearance;
  q('.jev-appearance').onchange=async()=>{
    const appearance=q('.jev-appearance').value,previous=selectedAppearance;
    requestVersion++;appearanceSaving=true;q('.jev-appearance').disabled=true;
    selectedAppearance=appearance;showAppearance();
    q('.jev-appearance-note').textContent='正在保存…';
    try{
      const result=await setAppearance(appearance);
      if(disposed)return;
      appearanceSaving=false;render(result);
      q('.jev-appearance-note').textContent='已保存 · 执行时播放，结束后静止';
    }catch{
      if(disposed)return;
      selectedAppearance=previous;showAppearance();
      q('.jev-appearance-note').textContent='未能保存，请重试';
    }finally{appearanceSaving=false;if(!disposed)q('.jev-appearance').disabled=!setAppearance;}
  };
  const modeNotes = {
    local:'在本机按关键词转述进展并整理小结。插件不额外联网，不产生模型费用。',
    flash:'在本机筛选后，将选中的思考片段和近期小结交给当前 DeepSeek 渠道生成转述。Flash 另行计费。',
    edgeone:'使用 @makers/jev，共享工作空间每月免费额度。腾讯云仅供技术验证，请勿用于生产。',
    qiniu:'使用七牛云大陆接入点的 jev-1.14。按账户结算，请先确认额度和价格。',
    clef:'标准推理按 Cloudflare 官方条件零留存，免费配额与其他 Workers AI 调用共享。',
    opencode:'限时免费，可无 Key 尝试。按 OpenCode 当前说明，普通请求不保存提示词，仍会转给上游处理。部分地区可能不可用。',
    jev:'System Duo 筛选任务阶段，使用固定中文描述。不调用额外的 DeepSeek 模型。',
    light:'System Duo 筛选后，另将候选片段交给 DeepSeek Flash 生成中文小结，按当前渠道计费。',
    native:'System Duo 筛选后，将选中片段交给 DSH 的必应或 Google 翻译，不调用 Flash 摘要。',
  };
  const gatewayButtons = [...root.querySelectorAll('[data-jev-gateway]')];
  const advanced=q('.jev-source .jev-advanced');
  const stopButton=q('.jev-quick-start');
  function focusModeControl() {
    const activeGateway=gatewayButtons.find(button=>button.dataset.jevGateway===selectedMode);
    if (!q('.jev-gateways').hidden && !modeDraft && activeGateway) activeGateway.focus();
    else if (!q('.jev-gateways').hidden && openCodeBlocked && !modeDraft && ['local','opencode'].includes(selectedMode)) gatewayButtons[0].focus();
    else if (advanced.open) q('.jev-mode').focus();
    else if (!stopButton.disabled) stopButton.focus();
    else advanced.querySelector('summary').focus();
  }
  function chooseMode(mode) {
    if (modeSaving || keyBusy) return;
    clearDraft();
    modeDraft=mode===selectedMode ? null : mode;
    q('.jev-save-mode').textContent='';
    advanced.open=true;
    refreshMode();
  }
  for(const button of gatewayButtons) button.onclick=()=>{
    chooseMode(button.dataset.jevGateway);
    if (!access.hidden && !accessInput.disabled) accessInput.focus();
    else q('.jev-mode').focus();
  };
  function refreshAccess(mode,decision) {
    const domestic=Object.hasOwn(domesticJev,mode) && domesticJev[mode];
    const enabled=!!providerCheck && !!decision && !decision.reason && (!!domestic || mode==='opencode');
    access.hidden=!enabled;
    q('.jev-access-guide').hidden=!domestic;
    accessInput.disabled=!enabled || !domestic || keyBusy || modeSaving || selectedMode===mode;
    accessInput.hidden=selectedMode===mode;
    if (domestic) {
      q('.jev-access-link').href=domestic.link;
      q('.jev-access-doc').href=domestic.guide;
      q('.jev-access-guide p').textContent=selectedMode===mode
        ? '如需更换密钥，请先停止本会话联网。' : domestic.setup+' 密钥仅保存在本次 DSH 进程内。';
      accessInput.placeholder=decision.configured?'已配置，留空检测当前密钥':'粘贴此平台的 API Key';
      accessInput.required=!decision.configured;
    }
    q('.jev-probe').textContent=keyBusy?'检测中…':domestic && (!decision.configured || accessInput.value)?'验证并暂存密钥':'测试连接';
    q('.jev-probe').disabled=!enabled || modeSaving || keyBusy;
  }
  function refreshMode() {
    const mode = modeDraft ?? selectedMode;
    const decision = decisionModeStatus(mode, decisionProviders, flashAvailable);
    const domestic = Object.hasOwn(domesticJev,mode);
    const blocked = openCodeBlocked && mode==='opencode';
    const fallback = selectedMode==='local' && current?.decisionFallback;
    const missingDefault = defaultSource!=='opencode' && decisionProviders?.[defaultSource]?.configured===false;
    const needsChoice = (openCodeBlocked && (selectedMode==='opencode' || (selectedMode==='local' && defaultSource==='opencode'))) || !!fallback ||
      (selectedMode==='local' && missingDefault);
    q('.jev-recover').hidden=!needsChoice || page || !canNarrate;
    q('.jev-gateways').hidden=page || !canNarrate || !providerCheck;
    for (const button of gatewayButtons) {
      button.disabled=keyBusy || modeSaving;
      button.setAttribute('aria-pressed',String(button.dataset.jevGateway===mode));
    }
    advanced.querySelector('summary').textContent=domestic ? '接入设置' : '其他设置';
    const active=selectedMode!=='local';
    const resume=selectedMode==='local' && defaultSource==='opencode' && !needsChoice && !modeDraft &&
      !decisionModeStatus('opencode',decisionProviders,flashAvailable).reason;
    const showQuick=!page && !!setMode && (active || resume);
    q('.jev-quick').hidden=!showQuick || (domestic && !!modeDraft);
    const detailed=showQuick && !modeDraft && !needsChoice && (resume || selectedMode==='opencode');
    q('.jev-quick strong').hidden=q('.jev-quick-route').hidden=q('.jev-quick-privacy').hidden=!detailed;
    stopButton.disabled=!showQuick || keyBusy || modeSaving;
    stopButton.textContent=modeSaving?'切换中…':active?'停止本会话联网':'启用 Jev + 付费 Flash';
    if (detailed) {
      q('.jev-quick-route').textContent='OpenCode Jev 1.13 Free · '+
        (decisionProviders?.opencode?.configured?'使用已配置的 Key':'无需填写 Key');
    }
    if (!page && (modeDraft || domestic || !showQuick && !needsChoice || (active && selectedMode!=='opencode'))) advanced.open=true;
    refreshAccess(mode,decision);
    const legacy = ['jev','native','light'].includes(mode);
    const withFlash = !!decision || mode === 'light' || mode === 'flash';
    const needsKey = decision ? decision.needsKey : legacy && !connectionStatus.configured;
    const reason = decision ? decision.reason : mode === 'native' && !canTranslate ? '请先启用 DSH 原生翻译插件。'
      : withFlash && !canNarrate ? '当前配置已停用 Flash 摘要。' : '';
    q('.jev-mode').value = mode;
    q('.jev-mode').disabled = !setMode || modeSaving || keyBusy;
    q('.jev-mode-note').textContent = reason || modeNotes[mode];
    q('.jev-consent').hidden = !legacy;
    q('.jev-service-note').textContent = decision && !reason
      ? '过滤后的候选片段发给'+decisionNames[mode]+'及上游。选中片段、任务类别和近期小结交给 Flash 转述，另行计费。'+
        (domestic?'请勿发送敏感内容，不能保证零留存或仅在境内处理。':'') : '';
    const warning=sourceWarning({stopNotSaved,fallback,
      blocked:needsChoice && openCodeBlocked && defaultSource==='opencode',
      missing:missingDefault && selectedMode==='local' && defaultSource,
    });
    if (q('.jev-fallback').textContent !== warning) q('.jev-fallback').textContent = warning;
    q('.jev-local-note').textContent='新会话默认使用'+(decisionNames[defaultSource] || '本机识别')+'。'+
      (mode==='local'?'主会话仍按 DSH 配置运行。':'更改来源只处理后续片段。');
    q('.jev-configure').disabled = keyBusy || modeSaving;
    q('.jev-configure').hidden = !!reason || domestic || blocked || (!needsKey && mode !== 'opencode');
    q('.jev-configure').textContent = mode === 'clef' ? '配置 Cloudflare 凭据'
      : mode === 'opencode' ? (decision.configured ? '管理 OpenCode Key' : '添加 Key（可选）') : '连接 System Duo';
    defaultOption.hidden=page || !supportsDefault || mode===defaultSource || blocked || !!reason ||
      (mode!=='local' && !decision);
    if(defaultOption.hidden)makeDefault.checked=false;
    makeDefault.disabled=modeSaving || keyBusy;
    const apply = q('.jev-apply-mode');
    apply.hidden=!!reason || blocked || needsKey || (mode===selectedMode && !makeDefault.checked);
    apply.disabled=modeSaving || keyBusy || apply.hidden || (domestic && !!accessInput.value);
    apply.textContent=modeSaving?'切换中…':mode===selectedMode?'保存默认来源':mode==='local'?'停止联网，切回本机'
      :decision?'启用 Jev 筛选和付费转述':withFlash?'启用联网和计费摘要':'本会话启用联网';
    if(mode==='clef')apply.textContent='启用 Clef 筛选和付费转述';
    q('.jev-policy-section').style.display = selectedMode === 'local' || selectedMode !== mode ? 'none' : '';
    q('.jev-strictness-label').hidden = !!decision || mode === 'flash';
    q('.jev-thresholds').hidden = !!decision || mode === 'flash';
    q('.jev-policy-section>p').textContent = withFlash
      ? '每轮最多' + (decision ? '筛选 ' + 2*(current?.flashLimit ?? 4) + ' 次，' : '') +
        '调用 Flash ' + (current?.flashLimit ?? 4) + ' 次，主会话用量另计。'
      : '只整理有新内容的进展。';
    q('.jev-settings-dialog header p').textContent = page ? '汇总本机保留的会话'
      : '当前会话 · ' + q('.jev-mode option[value="'+selectedMode+'"]').textContent;
  }
  q('.jev-configure').onclick = () => {
    const mode = modeDraft ?? selectedMode;
    showPane('usage');
    q('.jev-credentials').open=true;
    selectProvider(Object.hasOwn(decisionNames, mode) ? mode : 'legacy');
    q(mode === 'clef' ? '.jev-account' : mode === 'opencode' ? '.jev-opencode-key' : '.jev-key-input').focus();
  };
  q('.jev-mode').onchange=()=>chooseMode(q('.jev-mode').value);
  makeDefault.onchange=refreshMode;
  accessInput.oninput=()=>{probeResult.textContent='';refreshMode();};
  access.onsubmit=async event=>{
    event.preventDefault();
    const mode=modeDraft ?? selectedMode;
    if (disposed || keyBusy || modeSaving || access.hidden || q('.jev-probe').disabled) return;
    const key=accessInput.disabled ? '' : accessInput.value.trim();
    accessInput.value='';
    keyBusy=true;
    // A tab visibility change invalidates polls, not the pending key check.
    const viewVersion=++requestVersion;
    const version=++probeVersion;
    refreshMode();
    let verified=false;
    probeResult.textContent='正在测试连接…';
    try {
      const value=key ? await providerKey({provider:mode,key,verify:true}) : await providerCheck(mode);
      if (disposed || version!==probeVersion) return;
      if (viewVersion===requestVersion) render(value);
      else {
        decisionProviders=value.decisionProviders;
        openCodeBlocked=value.openCodeBlocked===true;
      }
      verified=(modeDraft ?? selectedMode)===mode;
      if (verified) probeResult.textContent=selectedMode===mode?'连接正常。':'连接正常。点击启用后才会发送后续进展。';
    } catch(error) {
      if(disposed || version!==probeVersion) return;
      if (mode==='opencode' && error.message==='region') openCodeBlocked=true;
      probeResult.textContent=connectionError(error.message) +
        (key && decisionProviders?.[mode]?.configured ? ' 仍保留原密钥。' : '');
    } finally {
      keyBusy=false;
      if (!disposed) {
        refreshMode();
        refreshCredentials();
        const apply=q('.jev-apply-mode');
        if (settings.open && !access.closest('[hidden]') && version===probeVersion) {
          // Keep the confirmation and its data-sharing notice visible on small screens.
          const next=verified && !apply.hidden ? apply : probeResult;
          next.scrollIntoView({block:'nearest'});
        }
      }
    }
  };
  stopButton.onclick=()=>{
    if (disposed || modeSaving || keyBusy || q('.jev-quick').hidden || stopButton.disabled) return;
    clearDraft();
    modeDraft=selectedMode==='local'?'opencode':'local';
    refreshMode();
    return applyMode();
  };
  q('.jev-apply-mode').onclick=()=>applyMode();
  async function applyMode() {
    if (disposed || modeSaving || keyBusy || !setMode || q('.jev-apply-mode').disabled) return;
    const mode=modeDraft ?? selectedMode;
    const saveDefault=makeDefault.checked;
    requestVersion++;modeSaving=true;refreshMode();
    try {
      const result=await setMode(mode,saveDefault);
      if (disposed) return;
      clearDraft();
      modeDraft=null;modeSaving=false;
      render(result);
      if (saveDefault && result?.defaultSource!==mode) {
        q('.jev-save-mode').textContent='新会话默认来源未保存，请更新宿主侧插件后重试。';
        return;
      }
      q('.jev-save-mode').textContent=saveDefault?'已应用，并设为本机新会话默认来源。':
        selectedMode==='local'?'本会话已停止联网。':'已启用，仅处理后续片段。';
      if(settings.open)focusModeControl();
    } catch (error) {
      if(!disposed)q('.jev-save-mode').textContent=connectionError(error.message);
    } finally {
      modeSaving=false;
      if(!disposed)refreshMode();
    }
  }
  const flow=mountTaskFlow(q('.jev-flow-host'),{phase,status,onMetrics:metrics=>{
    q('.jev-expand-all').hidden = metrics.compact;
    q('.jev-caption').hidden = metrics.compact;
    q('.jev-locate').textContent = metrics.compact ? '定位最近' : '定位当前';
    if (metrics.compact) {
      q('.jev-dialog footer>span:first-child').textContent = '按首次识别顺序排列，点击查看记录';
      q('.jev-metrics').textContent = '进展记录 · ' + metrics.records + ' 条记录';
      return;
    }
    q('.jev-metrics').textContent=`${metrics.groups} 组任务 · ${metrics.leaves} 项工作 · ${metrics.parallel} 组并行 · ${metrics.records} 条记录`;
    q('.jev-dialog footer>span:first-child').textContent=metrics.relations?'实线表示已记录关系，虚线表示模型判断 · 点击节点查看历史':'父任务包含子任务 · 未记录的依赖关系不会补画';
  }});
  const showScale=value=>q('.jev-scale').textContent=Math.round(value*100)+'%';
  function open(){showDialog(dialog);selectedTurn=null;selectedBranch='all';signature='';renderGraph();q('.jev-close').focus();}
  q('.jev-open').onclick=open;q('.jev-close').onclick=()=>dialog.close();
  q('.jev-plus').onclick=()=>showScale(flow.zoom(1.2));q('.jev-minus').onclick=()=>showScale(flow.zoom(1/1.2));q('.jev-fit').onclick=()=>showScale(flow.fit());q('.jev-locate').onclick=()=>flow.locate();q('.jev-expand-all').onclick=()=>flow.expand();
  q('.jev-turn').onchange=()=>{selectedTurn=q('.jev-turn').value;selectedBranch='all';signature='';renderGraph();};
  q('.jev-branch').onchange=()=>{selectedBranch=q('.jev-branch').value;signature='';renderGraph();};
  dialog.addEventListener('cancel',event=>{if(flow.closeDetail())event.preventDefault();});
  function text(tag,className,content) { const el=document.createElement(tag);el.className=className;el.textContent=content;return el; }
  function renderHistory() {
    const entries=progressHistory(current),sig=JSON.stringify(entries);
    q('.jev-history-count').textContent=entries.length?String(entries.length):'';
    if(sig===historySignature)return;historySignature=sig;
    const list=q('.jev-history-list');list.replaceChildren();
    if(!entries.length)list.append(text('p','jev-history-empty','有新进展后，历史会保存在这里。'));
    entries.forEach((entry,index)=>{
      const row=text('div','jev-history-item','');
      const marker=text('span','jev-history-marker','');marker.innerHTML=uiIcon('dot');
      row.append(marker,text('p','',entry.text));
      list.append(row);
    });
  }
  function renderUsage() {
    const holder=q('.jev-usage');holder.replaceChildren();
    for (const [mode, name] of Object.entries(decisionNames)) {
      const usage = current?.decisionUsage?.[mode];
      if (!usage?.calls && !usage?.failures) continue;
      const card = text('div','jev-usage-card','');
      card.append(text('h4','',name),
        text('p','jev-usage-tokens',`${usage.calls ?? 0} 次 · 失败 ${usage.failures ?? 0} 次`),
        text('p','jev-usage-outcomes',`已知输入 ${usage.inputTokens ?? 0} Token`));
      if (usage.cancelled) card.append(text('p','jev-usage-outcomes','已取消 ' + usage.cancelled + ' 次'));
      if (usage.missingUsage) card.append(text('p','jev-usage-outcomes',usage.missingUsage + ' 次未返回用量'));
      if (Number.isFinite(usage.latencyMs)) {
        card.append(text('p','jev-usage-outcomes',`最近耗时 ${usage.latencyMs} ms`));
      }
      holder.append(card);
    }
    for(const [name,usage,free] of [['旧版 System Duo',current?.jevUsage,true],['DeepSeek Flash',current?.lightUsage,false]]){
      if (free && !usage?.calls && !connectionStatus.configured) continue;
      const card=text('div','jev-usage-card','');card.append(text('h4','',name));
      card.append(text('p','jev-usage-tokens',`${usage?.calls??0} 次 · 输入 ${usage?.inputTokens??0} · 缓存 ${(usage?.cacheReadTokens??0)+(usage?.cacheWriteTokens??0)} · 输出 ${usage?.outputTokens??0} Token`));
      const costs=Object.entries(usage?.costs??{}).map(([currency,cost])=>(currency==='CNY'?'¥':'$')+cost.low.toFixed(6)+(cost.high>cost.low?' ～ '+cost.high.toFixed(6):''));
      card.append(text('div','jev-usage-amount',free?'免费额度':costs.length?costs.join('；')+' · 目录估算':usage?.calls?'费用待定价':'未调用'));
      if(!free&&(usage?.calls??0)>(usage?.pricedCalls??0))card.append(text('p','jev-usage-outcomes',`${usage.calls-(usage.pricedCalls??0)} 次费用待确认`));
      if(usage?.calls)card.append(text('p','jev-usage-outcomes',`成功 ${usage.successful??0} · 失败 ${usage.failed??0} · 取消 ${usage.cancelled??0}`+(usage.missingUsage?` · ${usage.missingUsage} 次未返回用量`:'')));
      holder.append(card);
    }
    q('.jev-usage-note').textContent=billingStatus.persistenceError
      ? '待同步记录未能保存到磁盘。重启前请检查本地存储空间和写入权限。'
      : billingStatus.deferred
      ? '部分记录暂未同步。已保留在本机，请检查 dsh-cost-meter 辅助记账接口是否支持当前模型。'
      : billingStatus.compatible?
      `已接入 dsh-cost-meter · ${billingStatus.pending?'有 '+billingStatus.pending+' 条记录等待同步':'调用归入当前会话，按用途分别记录'}`:
      billingStatus.connected?'本插件已记录用量，更新 dsh-cost-meter 后可同步新的辅助调用。':'本插件独立记录用量。安装兼容版 dsh-cost-meter 后可统一查看。';
    if (Object.keys(decisionNames).some(mode=>current?.decisionUsage?.[mode]?.calls))
      q('.jev-usage-note').textContent+=' 同步范围仅含 Flash 与旧版 System Duo，其他筛选服务单独统计。';
    q('.jev-key-state').textContent=connectionStatus.configured?(connectionStatus.checkedAt?'已验证':'已配置'):'未配置';
    q('.jev-key-state').dataset.connected=String(!!connectionStatus.configured);
    refreshCredentials();
  }
  function renderGraph(){
    if(!dialog.open||!current)return;
    const turns=[...new Set([...(current.graph?.nodes??[]),...(current.messages??[])].map(node=>node.turn).filter(turn=>turn!=null))].sort((a,b)=>Number(a)-Number(b));
    if(selectedTurn===null||!turns.some(turn=>String(turn)===String(selectedTurn)))selectedTurn=turns.at(-1)??null;
    const selector=q('.jev-turn');
    selector.hidden=turns.length < 2;
    if([...selector.options].map(o=>o.value).join(',')!==turns.map(String).join(','))selector.replaceChildren(...turns.map(turn=>{const option=text('option','',`第 ${turn} 轮`);option.value=String(turn);return option;}));
    selector.value=String(selectedTurn);
    const tasks=current.graph?.tasks??[];
    const sig=JSON.stringify([selectedTurn,selectedBranch,current.running,current.turn,current.title,current.graph?.lastUpdatedAt,current.nodeSequence,current.messageSequence,current.lastProgress,current.stats?.narrated,current.graph?.nodes?.length,tasks]);
    if(sig===signature)return;signature=sig;
    const all=taskGraph(current.graph??{nodes:[],relations:[],tasks:[]},selectedTurn,current.messages??[]),branchSelector=q('.jev-branch'),branchSig=JSON.stringify(all.branches);
    branchSelector.hidden=all.branches.length<2;
    if(branchSelector.dataset.options!==branchSig){branchSelector.dataset.options=branchSig;branchSelector.replaceChildren(Object.assign(text('option','','全部任务与分支'),{value:'all'}),...all.branches.map(branch=>Object.assign(text('option','',branch.title),{value:branch.id})));}
    if(selectedBranch!=='all'&&!all.branches.some(b=>b.id===selectedBranch))selectedBranch='all';branchSelector.value=selectedBranch;
    const projection=selectedBranch==='all'?all:taskGraph(current.graph,selectedTurn,current.messages??[],selectedBranch),taskIds=new Set(projection.nodes.map(node=>node.taskId));
    const visibleTasks=selectedBranch==='all'&&String(selectedTurn)===String(turns.at(-1)??null)?tasks:tasks.filter(task=>taskIds.has(task.id));
    const taskTitle=(current.messages??[]).find(m=>m.kind==='task_summary'&&!m.cancelled&&String(m.turn)===String(selectedTurn))?.text;
    projection.historical = !current.running || String(current.turn) !== String(selectedTurn);
    const latestTurn = String(selectedTurn) === String(current.turn);
    const title = latestTurn ? current.title : selectedTurn != null ? '第 ' + selectedTurn + ' 轮' : '';
    flow.update(projection,visibleTasks,taskTitle||title||'当前任务');
  }
  function render(data) {
    onSnapshot?.(data);
    canTranslate = data?.translatorAvailable === true;
    flashAvailable = data?.flashAvailable;
    stopNotSaved = data?.stopNotSaved;
    flashLimit = data?.flashLimit ?? data?.state?.flashLimit;
    canNarrate = flashAvailable !== false;
    decisionProviders = data?.decisionProviders;
    supportsDefault=data?.defaultSource==='local' || Object.hasOwn(decisionNames,data?.defaultSource);
    defaultSource=supportsDefault ? data.defaultSource : 'opencode';
    openCodeBlocked=data?.openCodeBlocked===true;
    connectionStatus=data?.connection??connectionStatus;billingStatus=data?.billingIntegration??billingStatus;
    current=data?.state??data;
    if(!directionSaving){selectedFlowDirection=(current?.flowDirection??data?.flowDirection)==='vertical'?'vertical':'horizontal';flow.setDirection(selectedFlowDirection);for(const selector of ['.jev-flow-direction','.jev-flow-direction-setting'])q(selector).value=selectedFlowDirection;}
    if(!policySaving){selectedPolicy=current?.outputPolicy??data?.outputPolicy??selectedPolicy;showPolicy();}
    if(!displaySaving) {
      const visible=(current?.showStatusBar??data?.showStatusBar)!==false;
      root.dataset.showStatusBar=String(visible);q('.jev-display-switch').checked=visible;
      if(!visible)toggleHistory(true);
    }
    if(!appearanceSaving) {
      selectedAppearance=current?.appearance??data?.appearance??'whale';showAppearance();
    }
    if(!summaryAppearanceSaving) {
      selectedSummaryAppearance=current?.summaryAppearance??data?.summaryAppearance??'plain';
      q('.jev-summary-appearance').value=selectedSummaryAppearance;
    }
    if(!modeSaving) {
      const nextMode = current?.summaryMode ?? data?.summaryMode ?? 'local';
      if (selectedMode !== nextMode) {
        clearDraft();
        modeDraft = null;
        q('.jev-save-mode').textContent = '';
      }
      selectedMode = nextMode;
      refreshMode();
    }
    const routeNote = {
      disabled:'任务进度已关闭',
      workspace_filtered:'当前工作区未启用进度',
      unsupported_model:'仅支持 DeepSeek 官方 Flash 和 Pro 会话',
      sessions_busy:'活跃会话较多，请稍后再试',
    }[data?.enabled===false?'disabled':data?.observation];
    welcome.hidden=page || welcomeDismissed || !dismissWelcome || !data?.showWelcome ||
      !canNarrate || !providerCheck || !!routeNote || openCodeBlocked || selectedMode!=='opencode' ||
      current?.turn!=null || !!current?.running || root.dataset.showStatusBar==='false';
    showBarLabel(progressBarLabel(current, selectedMode, routeNote));
    q('.jev-bar').dataset.jevAnimate=String(current.running===true && !routeNote);
    q('.jev-bar').dataset.network=String(selectedMode!=='local');
    renderHistory();renderUsage();
    q('.jev-subtitle').textContent=progressHistory(current).length ? '选择阶段或工作项查看记录' : '任务开始后在这里查看记录';
    const live=q('.jev-live'),liveIcon=current.running&&!current.issue?'dot':'circle';
    const liveLabel=routeNote||current.issue||(!current.running&&current.turn==null?'等待任务':'')||`${current.running?'正在执行':'本轮已结束'}${current.busy?' · 正在整理进度':''}`;
    if(live.textContent!==liveLabel||live.dataset.icon!==liveIcon){live.innerHTML=uiIcon(liveIcon);live.append(container.ownerDocument.createTextNode(liveLabel));live.dataset.icon=liveIcon;}
    renderGraph();

  }
  async function poll() {
    if(disposed||running||container.ownerDocument.hidden)return;
    if (!page && !dialog.open && !settings.open && container.closest('[inert]')) {
      timer=setTimeout(poll,1500);
      return;
    }
    running=true;
    const version=requestVersion;
    try{const result=await load();if(!disposed&&version===requestVersion&&!modeSaving&&!appearanceSaving&&!displaySaving&&!summaryAppearanceSaving&&!policySaving&&!keyBusy&&!directionSaving)render(result);}
    catch{if(!disposed&&version===requestVersion)showBarLabel('正在重新连接进度服务');}
    finally{running=false;if(!disposed&&!container.ownerDocument.hidden)timer=setTimeout(poll,page?5000:current?.running||current?.busy?850:3000);}
  }
  function visibilityChanged(){
    clearTimeout(timer);
    if(container.ownerDocument.hidden)requestVersion++;
    else void poll();
  }
  container.ownerDocument.addEventListener('visibilitychange',visibilityChanged);
  void poll();if(expanded)open();
  return { render, open, dispose(){disposed=true;clearCredentials();clearTimeout(timer);container.ownerDocument.removeEventListener('visibilitychange',visibilityChanged);flow.dispose();dialog.close();settings.close();container.ownerDocument.removeEventListener('pointerdown',outside);root.remove();} };
}
