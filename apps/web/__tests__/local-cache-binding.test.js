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

describe('fetch-then-cache writers are bound to the requesting account', () => {
  for (const [file, needles] of Object.entries(sites)) {
    it(file, () => {
      const src = read(file);
      expect(src).toMatch(/const requester = getScopeUserId\(\)/);
      expect(src).toMatch(/getScopeUserId\(\) !== requester|getScopeUserId\(\) === requester/);
      for (const needle of needles) expect(src).toContain(needle);
    });
  }
});
