/** Coverage describes the available text, not factual reliability or reading admission. */
export function scoreCoverageLabel(score) {
  const empty=(state,label)=>({state,label,warnings:[]});
  if(score?.scoring_state==='waiting_body') return empty('waiting_body','待获取正文');
  if(score?.scoring_state==='not_applicable') return empty('not_applicable','暂不适用');
  const n=score?.score;
  const level=n>=80?'S':n>=60?'A':n>=40?'B':'C';
  if(score?.coverage_current!==true || score.applicability!=='applicable' || score.scoring_state!=='complete'
    || !Number.isInteger(n) || n<0 || n>110 || score.max_score!==110 || score.level!==level
    || !['verified_original','available_text'].includes(score.quality_basis)) return empty('pending','待评分');
  const warnings=[];
  if(score.quality_basis==='available_text') warnings.push('基于已取得的正文评分，适用范围有限。');
  if(score.language_coverage==='unvalidated') warnings.push('当前语言未经词表验证。');
  if(score.category_match==='default') warnings.push('使用默认财经领域规则。');
  if(score.category_match==='fuzzy') warnings.push('按近似领域匹配规则。');
  return {state:score.quality_basis==='available_text'?'provisional':'scored',label:`${level} · ${n}/110`,warnings};
}
