import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {scoreCoverageLabel as label} from '../lib/knowledge/score-coverage-label.mjs';
const valid={coverage_current:true,applicability:'applicable',scoring_state:'complete',score:85,level:'S',max_score:110,quality_basis:'verified_original',language_coverage:'validated',category_match:'exact'};
assert.equal(label(null).state,'pending');
assert.equal(label({...valid,coverage_current:false}).state,'pending');
assert.equal(label({...valid,score:NaN}).state,'pending');
assert.equal(label({...valid,score:111}).state,'pending');
assert.equal(label({...valid,score:85.5}).state,'pending');
assert.equal(label({...valid,level:'C'}).state,'pending');
assert.equal(label({...valid,max_score:100}).state,'pending');
assert.equal(label({...valid,quality_basis:'unknown'}).state,'pending');
assert.equal(label({scoring_state:'waiting_body'}).state,'waiting_body');
assert.equal(label({scoring_state:'not_applicable'}).state,'not_applicable');
assert.deepEqual(label(valid),{state:'scored',label:'S · 85/110',warnings:[]});
assert.deepEqual(label({...valid,score:0,level:'C',fast_rejected:true}).label,'C · 0/110');
const partial={...valid,quality_basis:'available_text',language_coverage:'unvalidated',category_match:'default'};
const before=JSON.stringify(partial);const output=label(partial);
assert.equal(output.state,'provisional');
assert.equal(output.label,'S · 85/110');
assert.deepEqual(output.warnings,['基于已取得的正文评分，适用范围有限。','当前语言未经词表验证。','使用默认财经领域规则。']);
assert.equal(JSON.stringify(partial),before);
assert.deepEqual(label({...valid,quality_basis:'available_text',category_match:'fuzzy'}).warnings,['基于已取得的正文评分，适用范围有限。','按近似领域匹配规则。']);
console.log('score coverage labels: 16 assertions passed');

const config=JSON.parse(readFileSync(new URL('../app/api/lib/knowledge/article-quality/vendor/assets/rating-config.json',import.meta.url),'utf8'));
for(let n=0;n<=config.max_score;n++){
 const grade=n>=config.thresholds.levels.S?'S':n>=config.thresholds.levels.A?'A':n>=config.thresholds.levels.B?'B':config.thresholds.below;
 assert.equal(label({...valid,score:n,level:grade,max_score:config.max_score}).label,`${grade} · ${n}/${config.max_score}`);
}
console.log('all pinned-config grade boundaries agree with coverage labels');
