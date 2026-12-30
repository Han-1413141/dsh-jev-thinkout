// Reduce a request to a boolean locally. No user text is retained here.
const check = /验证|验收|核查|核对|检查|回归|实测|测试|复测|压测|重放|\b(?:test(?:ing|s)?|verify|verification|validation|replay)\b/iu;
const proposal = /(?:如何|怎么|怎样|计划|打算|准备|拟|下一步|建议|接下来|将要|需要|应当|可以|可通过|可用|可在|只(?:给|写|需|要|提供|列))[^。！？]{0,36}(?:验证|验收|核查|核对|检查|回归|实测|测试|复测|压测|重放)|(?:验证|验收|核查|测试|复测|压测|回归)(?:修复.{0,6})?(?:方案|思路|计划|方法|步骤|方式|策略|清单)|(?:^|[，。；\s])(?:验收标准|通过条件|预期结果|预期行为)(?:为|是|[:：，\s])|\b(?:how to|plan to|would|should|will|can|could)\b.{0,42}\b(?:verify|validate|run|test|replay)|\b(?:test|verification|validation) (?:plan|strategy|steps|criteria)\b/iu;
const notStarted = /不要|尚未|还没|暂未|未曾|并未|无需|请勿|禁止|没有(?:实际)?(?:运行|执行|验证|测试)|未执行|未开始|未运行|未实际|\b(?:not yet|do not|haven't|hasn't|never ran)\b/iu;
const observed = /(?:已(?:经)?|刚刚|正在|实际)(?:完成|执行|运行|进行|通过|跑|验证|核查|核对|复测|实测|压测|重放)|(?:测试|检查|验证|回归|复测|实测|压测)(?:已|全部|正在|均|结果为|结果显示|已全部)?(?:完成|运行中|进行中|通过|失败|报错|发现)|\b(?:ran|running|verified|passed|failed|executed)\b/iu;
const claims = /正在|现正|开始|已|完成|通过|成功|失败|证实|确认|进行中|结果显示|实测|验证了|核查了|\b(?:ran|running|verified|passed|failed|executed)\b/iu;

export function asksForVerificationPlan(goal) {
  return proposal.test(goal) || goal.split(/[，,。！？；;\n]/u).some(clause=>
    check.test(clause) && notStarted.test(clause));
}

// A conditional question or a proposed test is not evidence of a run.
export function plannedVerification(text, activity, intent, requested=false) {
  if (activity !== 'verify' && !check.test(text)) return false;
  if (asksForVerificationPlan(text)) return true;
  if (observed.test(text) && !/(?:是否|能否|如果|若|假如|\bif\b)/iu.test(text)) return false;
  return requested || intent === 'planned';
}

export const verificationLabel = '正在规划验证步骤';

const causeClaim = /(?:已(?:经)?(?:定位|确认|确定|找出|查明|锁定)|确认.{0,28}(?:原因|根因)|根因(?:在于|是|为)|(?:由于|因未|因没有).{1,40}(?:导致|造成))/u;
function unconfirmedCause(text) {
  return /原因|根因|成因|导致|造成/u.test(text) && causeClaim.test(text) &&
    !/推测|假设|尚未|待(?:核|查|验证)|可能|疑似|不确定|无法确认/u.test(text);
}

function claimsVerification(clause) {
  const text=clause.trim();
  if (!claims.test(text)) return false;
  // An unrelated qualifier ("尚未部署") cannot negate a positive test result.
  if (/(?:验证|验收|核查|核对|检查|测试|复测|压测)(?:已(?:经)?|均已|全部已)(?:通过|完成|成功|失败|执行|运行)/u.test(text) &&
      !/(?:是否|能否|如果|假如|未确认)/u.test(text)) return true;
  if (/^(?:正在)?(?:规划|计划|拟定|设计|制定|梳理|准备|拟核查)/u.test(text)) return false;
  if (/尚未|暂未|还未|未开始|未执行|未运行|并未|没有实际/u.test(text)) return false;
  return check.test(text) || /^(?:已(?:通过|完成|执行|运行)|全部通过|均通过|运行成功)/u.test(text);
}

export function guardVerification(status, summary, planned, activity, planRequested=false) {
  // In a proposal, the model's causal explanation is still a hypothesis.
  if (planRequested) {
    if (unconfirmedCause(status)) status='正在梳理可能原因';
    summary=String(summary??'').split(/(?<=[。！？；\n])/u)
      .filter(part=>!unconfirmedCause(part)).join('').trim();
  }
  if (!planned) return {status,summary};
  const related = check.test(status) || activity === 'verify';
  const safeLabel = /^(?:拟(?:核|验|检)|正在(?:规划|梳理|制定|设计|拟定|准备)(?!完成))[^，。；]*(?:步骤|测试|核查|验证|检查|方案|回归|核对|思路|计划|复测)/u;
  if (related && (!safeLabel.test(status) || /[，；。].*(?:正在|已|通过|失败)/u.test(status))) status=verificationLabel;
  // Keep independent findings, but prevent unsupported claims in a recap.
  const safe = String(summary??'').split(/(?<=[。！？；\n])/u)
    .filter(part=>!part.split(/[，,]/u).some(claimsVerification));
  return {status,summary:safe.join('').trim()};
}
