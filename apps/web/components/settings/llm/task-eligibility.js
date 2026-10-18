// Page-side explanation of the task→model rules in app/api/lib/llm/validate.js (design 2026-10-18 §3③).
// The server still validates on save; this only tells the owner in advance why an option is greyed out.
// Prices are a rule here although validate.js does not check them: admission.js rejects every call
// (including tests) on a model with a missing unit price, so such a model can never serve a task.
const priced = p => p && p.input != null && p.output != null;
/**
 * @returns {{ ok: boolean, reasons: string[] }} reasons in table order:
 * 已停用 / 缺价格 / 输出上限 A < 任务 B (every task) / 不支持流式 (stream tasks) / 未填返回模型名 (requireResponseModel tasks)
 */
export function eligibility(modelId, model, taskName, taskDraft, taskSpec) {
  if (!model || typeof model !== 'object') return { ok: false, reasons: ['模型不存在'] };
  const reasons = [];
  if (model.enabled !== true) reasons.push('已停用');
  if (!priced(model.price)) reasons.push('缺价格');
  const need = taskDraft?.max_tokens;
  if (need != null && !(model.max_output_tokens >= need)) reasons.push(`输出上限 ${model.max_output_tokens} < 任务 ${need}`);
  if (taskSpec?.output === 'stream' && model.stream !== true) reasons.push('不支持流式');
  if (taskSpec?.requireResponseModel && typeof model.expect_response_model !== 'string') reasons.push('未填返回模型名');
  return { ok: reasons.length === 0, reasons };
}
