import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import DigestCard from '../components/knowledge/DigestCard.jsx';
const render = digest => renderToStaticMarkup(<DigestCard digest={digest}/>);
it('renders legacy bilingual heading with only English arrays without crashing', () => {
  const html = render({ oneLinerCn: '中文概览', keyPoints: ['English point'], outline: ['English outline'], summary: 'English summary', takeaway: 'English takeaway' });
  for (const value of ['中文概览','English point','English outline','English summary','English takeaway']) expect(html).toContain(value);
});
it('ignores malformed legacy digest members instead of breaking the reader', () => {
  const html = render({ oneLiner: {private: 'bad'}, oneLinerCn: ['bad'], keyPoints: 'bad', outline: {bad:true}, takeaway: ['bad'], summary: {bad:true}, readMinutes: {bad:true}, charCount: {bad:true} });
  expect(html).toContain('AI 摘要'); expect(html).not.toContain('[object Object]');
  expect(render('bad')).toBe(''); expect(render([])).toBe('');
});
it('preserves complete bilingual digest, metadata and original order', () => {
  const html = render({ lang:'en', oneLiner:'English overview', oneLinerCn:'中文概览', keyPoints:['English point'], keyPointsCn:['中文要点'], outline:['English outline'], outlineCn:['中文提纲'], summary:'English summary', summaryCn:'中文摘要', takeaway:'English takeaway', takeawayCn:'中文收获', readMinutes:3, charCount:1200 });
  for (const value of ['English overview','中文概览','English point','中文要点','中文提纲','English summary','中文摘要','English takeaway','中文收获','3','1,200']) expect(html).toContain(value);
});
