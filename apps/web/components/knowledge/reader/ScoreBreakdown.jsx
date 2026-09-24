import { scoreCoverageLabel } from "../../../lib/knowledge/score-coverage-label.mjs";
const dimensions = [
  [
    "depth",
    "内容篇幅",
    (d) => `${d.chars ?? 0} 字符的篇幅信号，不等同于论证深度。`,
  ],
  [
    "data_indicators",
    "量化信息",
    (d) => `检测到 ${d.count ?? 0} 处数字或数据表达。`,
  ],
  [
    "domain_terms",
    "领域术语",
    (d) =>
      Array.isArray(d.matched) && d.matched.length
        ? `命中：${d.matched.slice(0, 12).join("、")}。`
        : "未检测到配置词表中的术语。",
  ],
  [
    "citations",
    "引用线索",
    (d) =>
      d.score
        ? "检测到引用提示词；来源及事实仍需核验。"
        : "未检测到规则所定义的引用线索。",
  ],
  ["headings", "章节结构", (d) => `检测到 ${d.count ?? 0} 个结构标题。`],
  ["lists", "条目结构", (d) => `检测到 ${d.count ?? 0} 个列表条目。`],
  [
    "conclusion",
    "结论信号",
    (d) => (d.matched ? "检测到结论或总结表达。" : "未检测到结论或总结表达。"),
  ],
  [
    "research_value",
    "研究主题",
    (d) => {
      const labels = {
        primary: "核心主题",
        secondary: "相关主题",
        tertiary: "背景主题",
        research_weight_bonus: "研究权重信号",
      };
      const hits = Object.entries(d.tiers ?? {})
        .filter(([, v]) => v?.hit)
        .map(([key]) => labels[key])
        .filter(Boolean);
      return hits.length
        ? `命中：${hits.join("、")}。`
        : "未命中当前领域的研究主题词表。";
    },
  ],
];
const reasons = {
  incomplete_original: "全文还未完整取得。",
  original_required: "当前内容尚未确认为原文。",
  missing_original_body: "原文内容为空。",
  unsupported_language: "当前规则尚未支持这篇内容的语言。",
  unsupported_domain: "这篇内容的领域尚未纳入评分规则。",
  unsupported_format: "当前规则适用于中文长文，此内容格式尚不适用。",
};
export default function ScoreBreakdown({ score }) {
  const coverage=scoreCoverageLabel(score);
  if (score?.current_valid !== true && !["scored","provisional"].includes(coverage.state))
    return (
      <p>{score?.coverage_current===true ? (score.reason_code==="unsupported_format" ? "当前正文格式不支持评分。" : coverage.label) : (reasons[score?.reason_code] || coverage.label)}</p>
    );
  if (score.fast_rejected)
    return (
      <><div>{coverage.warnings.map(text=><p key={text}>{text}</p>)}</div><p>
        命中短文或快讯标题过滤，规则分为 0/110。你仍可阅读原文并记录个人判断。
      </p></>
    );
  return (
    <>
      {coverage.warnings.map(text=><p key={text}>{text}</p>)}
      <dl className="score-dimensions">
        {dimensions.map(([key, label, explain]) => {
          const d = score.details?.[key];
          if (
            !d ||
            !Number.isInteger(d.score) ||
            !Number.isInteger(d.max) ||
            d.max <= 0 ||
            d.score < 0 ||
            d.score > d.max
          )
            return null;
          return (
            <div key={key}>
              <dt>
                {label}
                <span>
                  {d.score}/{d.max}
                </span>
              </dt>
              <dd>
                <meter min="0" max={d.max} value={d.score} aria-label={label} />
                <p>{explain(d)}</p>
              </dd>
            </div>
          );
        })}
      </dl>
      {score.engine_version && (
        <small>评分规则版本：{score.engine_version}</small>
      )}
    </>
  );
}
