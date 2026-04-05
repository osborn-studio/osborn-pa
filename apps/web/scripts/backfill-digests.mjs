#!/usr/bin/env node
// scripts/backfill-digests.mjs — Batch generate digests for articles
// Usage: node scripts/backfill-digests.mjs          (only missing digests)
//        FORCE=true node scripts/backfill-digests.mjs  (regenerate ALL)
// Requires: SUPABASE_URL, SUPABASE_ANON_KEY, OPENAI_API_KEY in .env.prod

import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';

// Load env from .env.prod
const envText = readFileSync(new URL('../.env.prod', import.meta.url), 'utf8');
const env = {};
for (const line of envText.split('\n')) {
  const m = line.match(/^([A-Z_]+)="?([^"]*)"?/);
  if (m) env[m[1]] = m[2].replace(/\\n$/, '');
}

const sb = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY);
const OPENAI_KEY = env.OPENAI_API_KEY;

function isChinese(text) {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return cn / (text.replace(/\s/g, '').length || 1) > 0.15;
}

async function generateDigest(article) {
  const text = article.content || article.summary || article.title || '';
  if (text.length < 20) return null;

  const truncated = text.slice(0, 8000);
  const isZh = isChinese(truncated);
  const charCount = text.replace(/\s/g, '').length;
  const readMinutes = Math.max(1, Math.round(charCount / (isZh ? 400 : 1000)));

  const prompt = isZh
    ? `你是一个阅读助手。为这篇文章生成「内容梗概」。严格按 JSON 格式输出：
{"oneLiner":"一句话概括（30-40字）","summary":"详细摘要，200-500字，涵盖主要论点、关键论据和核心结论，写成连贯段落","keyPoints":["要点1","要点2","要点3"],"outline":["段落1","段落2"],"takeaway":"收获（一句话）"}
要求：oneLiner有信息量。summary最少200字最多500字，完整概括文章核心内容。keyPoints 3-5个。outline最多8项。`
    : `Generate a bilingual Content Digest. Output JSON:
{"oneLiner":"EN summary (max 40 words)","oneLinerCn":"中文概括（30-40字）","summary":"Detailed summary, 200-500 words, covering main arguments and conclusions in flowing paragraphs","summaryCn":"中文详细摘要，200-500字，涵盖主要论点和结论，写成连贯段落","keyPoints":["EN point 1","EN point 2"],"keyPointsCn":["中文要点1","中文要点2"],"outline":["EN section 1","EN section 2"],"outlineCn":["中文段落1","中文段落2"],"takeaway":"EN takeaway","takeawayCn":"中文收获"}
summary/summaryCn: MUST be 200-500 words/chars. keyPoints: 3-5. outline: max 8. Natural Chinese.`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_KEY}` },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      max_tokens: 2048,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: `标题: ${article.title || '无标题'}\n\n${truncated}` },
      ],
    }),
  });

  if (!res.ok) throw new Error(`OpenAI ${res.status}`);
  const result = await res.json();
  const raw = result.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty response');

  const digest = JSON.parse(raw);
  digest.readMinutes = readMinutes;
  digest.charCount = charCount;
  digest.lang = isZh ? 'zh' : 'en';
  return digest;
}

async function main() {
  const FORCE = process.env.FORCE === 'true';
  // Fetch articles — all if FORCE, otherwise only missing digests
  let query = sb
    .from('saved_urls')
    .select('id, title, summary, content')
    .order('created_at', { ascending: false });
  if (!FORCE) query = query.is('digest', null);
  const { data: articles, error } = await query;

  if (error) { console.error('Fetch error:', error.message); process.exit(1); }
  console.log(`${FORCE ? '[FORCE] Regenerating ALL' : 'Found'} ${articles.length} articles.\n`);

  let success = 0, failed = 0;

  // Process in batches of 3 (rate limit friendly)
  for (let i = 0; i < articles.length; i += 3) {
    const batch = articles.slice(i, i + 3);
    const results = await Promise.allSettled(batch.map(async (a) => {
      const digest = await generateDigest(a);
      if (!digest) return;
      await sb.from('saved_urls').update({ digest }).eq('id', a.id);
      return a.title;
    }));

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        success++;
        console.log(`✓ [${success + failed}/${articles.length}] ${r.value.slice(0, 50)}`);
      } else if (r.status === 'rejected') {
        failed++;
        console.log(`✗ [${success + failed}/${articles.length}] ${r.reason?.message || 'failed'}`);
      }
    }

    // Small delay between batches
    if (i + 3 < articles.length) await new Promise(r => setTimeout(r, 500));
  }

  console.log(`\nDone! Success: ${success}, Failed: ${failed}`);
}

main().catch(e => { console.error(e); process.exit(1); });
