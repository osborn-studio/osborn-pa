import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import ScoreBreakdown from '../components/knowledge/reader/ScoreBreakdown.jsx';
const score={coverage_current:true,current_valid:false,applicability:'applicable',scoring_state:'complete',score:85,level:'S',max_score:110,quality_basis:'available_text',language_coverage:'unvalidated',category_match:'default',details:{depth:{score:10,max:30,chars:400}},engine_version:'2.0.0-osborn.1'};
describe('coverage breakdown',()=>{
 it('renders dimensions and limitations for an available text score',()=>{
  const html=renderToStaticMarkup(<ScoreBreakdown score={score}/>);
  expect(html).toContain('10/30');expect(html).toContain('适用范围有限');expect(html).toContain('语言未经词表验证');expect(html).toContain('默认财经领域规则');
 });
 it('does not show stale or malformed dimensions',()=>{
  expect(renderToStaticMarkup(<ScoreBreakdown score={{...score,coverage_current:false}}/>)).not.toContain('<meter');
 });
 it('retains limitations on fast rejection and distinguishes missing body',()=>{
  const html=renderToStaticMarkup(<ScoreBreakdown score={{...score,score:0,level:'C',fast_rejected:true}}/>);
  expect(html).toContain('0/110');expect(html).toContain('适用范围有限');
  expect(renderToStaticMarkup(<ScoreBreakdown score={{scoring_state:'waiting_body'}}/>)).toContain('待获取正文');
 });
});

it('coverage format rejection does not claim Chinese-only rules',()=>{
 const html=renderToStaticMarkup(<ScoreBreakdown score={{coverage_current:true,current_valid:false,scoring_state:'not_applicable',reason_code:'unsupported_format'}}/>);
 expect(html).toContain('当前正文格式不支持评分');expect(html).not.toContain('中文长文');
});
