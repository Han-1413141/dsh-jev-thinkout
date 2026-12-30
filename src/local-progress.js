// Only these fixed phrases can leave the local recognizer. They describe
// the subject under discussion, never a completed action or a verified result.
const topics = [
  ['fix', /排查|调试|复现|定位.{0,8}(?:错误|问题)|\b(?:debugging|troubleshooting|investigating a failure)\b/i, '正在分析问题原因'],
  ['verify', /核对|验算|复核|检查.{0,10}(?:遗漏|重复|结果|条件)|验证|自检|\b(?:verify|verifying|double.check|cross.check|checking|validate|validation)\b/i, '正在核对条件和结果'],
  ['research', /查阅|查找资料|核实来源|对照文档|\b(?:reading the|researching|reviewing (?:the )?sources)\b/i, '正在梳理参考资料'],
  ['compare', /比较|对比|枚举|列举|可行方案|所有(?:组合|可能)|\b(?:combinations?|feasible|possibilities)\b|\b(?:compare|comparing|enumerate|alternatives|all possible)\b/i, '正在比较可行方案'],
  ['plan', /限制|约束|前提|需求|已知条件|任务拆分|\b(?:constraints?|requirements?|prerequisites?)\b/i, '正在梳理任务条件'],
  ['implement', /实现方式|实现方案|代码结构|设计方案|\b(?:implementation|design approach)\b/i, '正在梳理实现方案'],
  ['deliver', /整理(?:成|最终)|输出格式|汇总结果|组织答案|\b(?:format the answer|prepare the final|summarize the results)\b/i, '正在整理答复'],
];

const tools = new Map([
  ['read', ['research', '正在读取文件']],
  ['grep', ['search', '正在查找内容']],
  ['glob', ['search', '正在查找文件']],
  ['edit', ['implement', '正在修改文件']],
  ['write', ['produce_files', '正在写入文件']],
  ['bash', ['command', '正在运行命令']],
  ['shell', ['command', '正在运行命令']],
]);

// Match a subject and an action independently. Only approved vocabulary
// enters the transcript. Names, file paths, calculations and quotes stay out.
const subjects = [
  [/排班|班次|早班|中班|晚班|\b(?:shifts|(?:morning|evening|afternoon|night|work) shift|shift schedule)\b/i, '班次分配'],
  [/出勤|值班|人员安排|人员分配/, '人员安排'],
  [/预算|经费|开销|\bbudget\b/i, '预算分配'],
  [/单价|总价|费用|成本|\bcosts?\b/i, '费用明细'],
  [/行程|路线|车程|换乘|\bitinerary\b/i, '出行路线'],
  [/日程|时间安排|排期|工期|\bschedule\b/i, '时间安排'],
  [/界面|布局|样式|\blayout\b/i, '界面布局'],
  [/用例|单元测试|回归测试|\btests?\b/i, '测试用例'],
  [/异常处理|错误处理|\berror handling\b/i, '异常处理'],
  [/接口|\bAPI\b/i, '接口行为'],
  [/依赖|版本兼容|兼容性|\bdependenc(?:y|ies)\b/i, '版本依赖'],
  [/数据|样本|\bdataset\b/i, '数据处理'],
  [/表格|\btable\b/i, '表格内容'],
  [/文档|参考文献|\bsources?\b/i, '参考资料'],
];
const verbs = { fix:'分析', verify:'核对', research:'查阅', compare:'比较', plan:'梳理', implement:'设计', deliver:'整理' };

export function localSubject(text) {
  return subjects.find(([pattern]) => pattern.test(text))?.[1];
}

export function localTopic(line, goalSubject) {
  const entry = topics.find(([, pattern]) => pattern.test(line));
  const subject = localSubject(line) ?? (entry && goalSubject);
  if (!entry && !subject) return null;
  const activity = entry?.[0] ?? 'review';
  const text = subject ? '正在' + (verbs[activity] ?? '分析') + subject : entry[2];
  return { activity, text, subject };
}

export function localRecap(rows) {
  const focus = [...new Set(rows.map(row => row.subject).filter(Boolean))].slice(-3);
  const actions = { compare:'方案比较', plan:'条件梳理', verify:'结果核对', fix:'问题排查',
    deliver:'答复整理', research:'资料查阅', implement:'实现工作' };
  // The status may already have been rewritten. Never concatenate free text
  // into a local recap or pass it on to the next rewrite as local context.
  const recent = [...new Set(rows.map(row => actions[row.activity]).filter(Boolean))];
  const aspects = [...focus, ...recent.slice(-(4 - focus.length))];
  return aspects.length ? '本阶段涉及' + aspects.join('、') + '。' : '';
}

export function localTool(name) {
  const [activity, text] = tools.get(String(name).toLowerCase()) ?? ['tool', '正在使用工具'];
  return { activity, text };
}

export function localTitle(goal) {
  if (/排班|班次|值班|日程|排期/.test(goal)) return '日程安排';
  if (/行程|游览|路线/.test(goal)) return '行程规划';
  if (/预算|报价|费用/.test(goal)) return '费用分析';
  if (/调试|修复|报错/.test(goal)) return '问题排查';
  if (/测试|验证|检查/.test(goal)) return '结果检查';
  if (/开发|代码|编写|实现/.test(goal)) return '开发任务';
  if (/分析|计算|统计/.test(goal)) return '分析任务';
  return '当前任务';
}
