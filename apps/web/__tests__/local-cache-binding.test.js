// Every fetch-then-cache path captures the requesting account before the request and binds the
// cache write to it (design §3.7 / I10): a response landing after an account switch is dropped and
// never written into the new account's namespace.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const sites = {
  'app/knowledge/page.js': ['replaceArticles(data.articles || [], { userId: requester })'],
  'components/knowledge/useTranslationReader.js': ['setArticleContent(selectedId, original, { userId: requester })', 'getScopeUserId() === requester'],
  'components/DailyScheduleView.jsx': ['replaceDate(data || [], targetDate, { userId: requester })'],
  'components/WeekGridView.jsx': ['replaceRange(items || [], { from, to, userId: requester })'],
  'components/WeekScheduleView.jsx': ['replaceRange(items || [], { from, to, userId: requester })'],
  'components/TideCalendar.jsx': ['goalRepo.replaceGoals(all || [], { userId: requester })'],
  'lib/knowledge-load-all.js': ['replaceArticles(allArticles, { userId: requester })', 'setArticleContent(id, data.content, { userId: requester })'],
};

// TideCalendar awaits ensureScope in its load effect before fetching; useTranslationReader starts a
// session only once useLocalScope reports a user (and restarts on change).
const resolvesInline = new Set(['app/knowledge/page.js', 'components/DailyScheduleView.jsx', 'components/WeekGridView.jsx', 'components/WeekScheduleView.jsx', 'lib/knowledge-load-all.js']);

describe('fetch-then-cache writers are bound to the requesting account', () => {
  for (const [file, needles] of Object.entries(sites)) {
    it(file, () => {
      const src = read(file);
      // The account is known before the request: either the fetch path awaits ensureScope right before
      // capturing the requester, or the component only requests once the resolved scope is in hand.
      if (resolvesInline.has(file)) expect(src).toMatch(/await ensureScope\(\);[\s\S]{0,160}const requester = getScopeUserId\(\)/);
      else expect(src).toMatch(/const requester = getScopeUserId\(\)/);
      expect(src).toMatch(/getScopeUserId\(\) !== requester|getScopeUserId\(\) === requester/);
      for (const needle of needles) expect(src).toContain(needle);
    });
  }
});
