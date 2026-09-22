// __tests__/knowledge-load-all.test.js
// Coverage for the 2026-05-16 "全部载入" bulk cache feature
// (design doc 28_KNOWLEDGE_LOAD_ALL_DESIGN.md).
//
// Two slices:
//   1. Functional tests of loadAllArticles() with fetch + knowledgeRepo
//      stubbed — no real network, no real IndexedDB.
//   2. Structural source-level guards for the LoadAllButton UI contract
//      on app/knowledge/page.js.

import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import { loadAllArticles } from '../lib/knowledge-load-all.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE_SRC = readFileSync(
  resolve(__dirname, '..', 'app/knowledge/page.js'),
  'utf-8',
);
// 2026-07-04 PR9: the knowledge page was split into components. The
// LoadAllButton definition now lives in components/knowledge/LoadAllButton.jsx
// and the icon set in components/knowledge/icons.jsx; page.js keeps the
// <LoadAllButton …> usage site in its list header.
const LOADALL_SRC = readFileSync(
  resolve(__dirname, '..', 'components/knowledge/LoadAllButton.jsx'),
  'utf-8',
);
const ICONS_SRC = readFileSync(
  resolve(__dirname, '..', 'components/knowledge/icons.jsx'),
  'utf-8',
);

// ── helpers ────────────────────────────────────────────────────────────────

function makeArticle(i) {
  return {
    id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    title: `Article ${i}`,
    summary: '',
    tags: [],
    obsidian_path: `05-knowledge/article-${i}.md`,
    created_at: '2026-05-16T00:00:00Z',
  };
}

function makeRepo({ cached = new Set() } = {}) {
  const writes = { metadata: [], content: [] };
  return {
    _writes: writes,
    replaceArticles: vi.fn(async (articles) => { writes.metadata.push(articles); }),
    getCachedArticleContent: vi.fn(async (id) => (cached.has(id) ? `cached body for ${id}` : null)),
    setArticleContent: vi.fn(async (id, content) => { writes.content.push({ id, content }); }),
  };
}

/**
 * fetchImpl factory that returns canned responses + tracks in-flight count
 * so we can assert the concurrency cap.
 */
function makeFetch({ totalArticles, contentErrors = new Set(), pageSize = 50 } = {}) {
  let inFlight = 0;
  let maxInFlight = 0;
  const calls = { list: [], content: [] };

  const articles = Array.from({ length: totalArticles }, (_, i) => makeArticle(i));

  const fetchImpl = async (url, opts) => {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    try {
      // Yield a tick so multiple concurrent ones can pile up before we resolve.
      await new Promise((r) => setTimeout(r, 1));
      if (url.startsWith('/api/knowledge-list?')) {
        const sp = new URLSearchParams(url.split('?')[1]);
        const page = parseInt(sp.get('page') || '1', 10);
        const limit = parseInt(sp.get('limit') || String(pageSize), 10);
        calls.list.push({ url, opts });
        const from = (page - 1) * limit;
        const slice = articles.slice(from, from + limit);
        return {
          ok: true,
          json: async () => ({
            articles: slice,
            total: articles.length,
            pages: Math.ceil(articles.length / limit),
          }),
        };
      }
      if (url.startsWith('/api/knowledge-content?')) {
        const sp = new URLSearchParams(url.split('?')[1]);
        const id = sp.get('id');
        calls.content.push({ id, opts });
        if (contentErrors.has(id)) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
        return {
          ok: true,
          json: async () => ({ id, content: `body for ${id}` }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    } finally {
      inFlight -= 1;
    }
  };

  return { fetchImpl, calls, getMaxInFlight: () => maxInFlight };
}

const TOKEN = 'load-all-test-bearer';

// ── 1. loadAllArticles — happy path ────────────────────────────────────────

describe('loadAllArticles — happy path', () => {
  it('fetches all 174 articles when nothing is cached', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 174 });
    const result = await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });

    expect(result.total).toBe(174);
    expect(result.cached).toBe(0);
    expect(result.fetched).toBe(174);
    expect(result.errors).toBe(0);

    // List endpoint hit for pagination.
    expect(calls.list.length).toBeGreaterThan(0);
    // Each id fetched exactly once for content.
    expect(calls.content.length).toBe(174);

    // Metadata bulk-upsert happened.
    expect(repo.replaceArticles).toHaveBeenCalledTimes(1);
    expect(repo._writes.metadata[0].length).toBe(174);

    // Per-article content writes match fetched count.
    expect(repo._writes.content.length).toBe(174);
  });

  it('paginates correctly with default pageSize 50 over 174 articles (4 pages)', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 174 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });
    // 174 / 50 = 3 full + 1 partial = 4 list calls
    expect(calls.list.length).toBe(4);
  });

  it('respects custom pageSize', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 30 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo, pageSize: 10 });
    expect(calls.list.length).toBe(3);
  });
});

// ── 2. Idempotency ────────────────────────────────────────────────────────

describe('loadAllArticles — idempotent on re-run', () => {
  it('skips every article whose _content is already cached', async () => {
    const allIds = Array.from({ length: 50 }, (_, i) => makeArticle(i).id);
    const cached = new Set(allIds);
    const repo = makeRepo({ cached });
    const { fetchImpl, calls } = makeFetch({ totalArticles: 50 });

    const result = await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });

    expect(result.total).toBe(50);
    expect(result.cached).toBe(50);
    expect(result.fetched).toBe(0);
    expect(result.errors).toBe(0);

    // List still paginated (metadata always refreshed), but NO content fetches.
    expect(calls.content.length).toBe(0);
    expect(repo.setArticleContent).not.toHaveBeenCalled();
  });

  it('partial cache: only missing ones are fetched', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => makeArticle(i).id);
    const cached = new Set(ids.slice(0, 7)); // first 7 already cached
    const repo = makeRepo({ cached });
    const { fetchImpl, calls } = makeFetch({ totalArticles: 10 });

    const result = await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });

    expect(result.cached).toBe(7);
    expect(result.fetched).toBe(3);
    expect(calls.content.length).toBe(3);
  });
});

// ── 3. Concurrency cap ────────────────────────────────────────────────────

describe('loadAllArticles — concurrency cap', () => {
  it('never exceeds the configured concurrency (default 4)', async () => {
    const repo = makeRepo();
    const { fetchImpl, getMaxInFlight } = makeFetch({ totalArticles: 40 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });
    // Max parallel content fetches must be <= 4. (List is sequential, so
    // peak is one list OR up to 4 content workers — either way <= 4.)
    expect(getMaxInFlight()).toBeLessThanOrEqual(4);
  });

  it('honours custom concurrency value', async () => {
    const repo = makeRepo();
    const { fetchImpl, getMaxInFlight } = makeFetch({ totalArticles: 20 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo, concurrency: 2 });
    expect(getMaxInFlight()).toBeLessThanOrEqual(2);
  });
});

// ── 4. Progress callback ──────────────────────────────────────────────────

describe('loadAllArticles — progress events', () => {
  it('emits enumerate and content phases with monotonically increasing loaded', async () => {
    const repo = makeRepo();
    const { fetchImpl } = makeFetch({ totalArticles: 25 });
    const events = [];
    await loadAllArticles({
      inboxToken: TOKEN, fetchImpl, repoImpl: repo,
      onProgress: (p) => events.push(p),
    });
    const phases = new Set(events.map((e) => e.phase));
    expect(phases.has('enumerate')).toBe(true);
    expect(phases.has('content')).toBe(true);
    expect(phases.has('done')).toBe(true);

    // Monotonic check inside each phase
    const contentEvents = events.filter((e) => e.phase === 'content');
    let last = -1;
    for (const e of contentEvents) {
      expect(e.loaded).toBeGreaterThanOrEqual(last);
      last = e.loaded;
    }
  });

  it('listener errors do not abort the run', async () => {
    const repo = makeRepo();
    const { fetchImpl } = makeFetch({ totalArticles: 5 });
    const result = await loadAllArticles({
      inboxToken: TOKEN, fetchImpl, repoImpl: repo,
      onProgress: () => { throw new Error('listener boom'); },
    });
    expect(result.total).toBe(5);
    expect(result.fetched).toBe(5);
  });
});

// ── 5. Error tolerance ───────────────────────────────────────────────────

describe('loadAllArticles — per-article error tolerance', () => {
  it('a single 500 from content fetch is counted but does not abort', async () => {
    const repo = makeRepo();
    const broken = makeArticle(3).id;
    const { fetchImpl } = makeFetch({
      totalArticles: 10,
      contentErrors: new Set([broken]),
    });
    const result = await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });
    expect(result.total).toBe(10);
    expect(result.fetched).toBe(9);
    expect(result.errors).toBe(1);
    expect(result.lastError).toBeTruthy();
  });

  it('throws when list endpoint itself fails (no partial state)', async () => {
    const repo = makeRepo();
    const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await expect(
      loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo }),
    ).rejects.toThrow(/knowledge-list failed/);
  });

  it('uses same-origin session auth without a public token', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 5 });
    const result = await loadAllArticles({ fetchImpl, repoImpl: repo });
    expect(result.fetched).toBe(5);
    for (const c of [...calls.list, ...calls.content]) {
      expect(c.opts.headers).not.toHaveProperty('Authorization');
    }
  });
});

// ── 6. Auth header on every request ───────────────────────────────────────

describe('loadAllArticles — Bearer auth on every outgoing request', () => {
  it('every fetch carries Authorization: Bearer <inboxToken>', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 5 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });
    for (const c of calls.list) {
      expect(c.opts.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
    for (const c of calls.content) {
      expect(c.opts.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });
});

// ── 7. Skip archived ──────────────────────────────────────────────────────

describe('loadAllArticles — only loads active rows', () => {
  it('never appends ?status=archived to list requests', async () => {
    const repo = makeRepo();
    const { fetchImpl, calls } = makeFetch({ totalArticles: 5 });
    await loadAllArticles({ inboxToken: TOKEN, fetchImpl, repoImpl: repo });
    for (const c of calls.list) {
      expect(c.url).not.toMatch(/status=archived/);
    }
  });
});

// ── 8. LoadAllButton UI structural guards ────────────────────────────────

describe('LoadAllButton — UI source contract', () => {
  it('LoadAllButton.jsx imports loadAllArticles from lib/knowledge-load-all', () => {
    expect(LOADALL_SRC).toMatch(
      /import\s*\{\s*loadAllArticles\s*\}\s*from\s*['"]\.\.\/\.\.\/lib\/knowledge-load-all['"]/,
    );
  });

  it('defines a LoadAllButton component', () => {
    expect(LOADALL_SRC).toMatch(/function LoadAllButton\(\{[^}]*inboxToken[^}]*\}\)/);
  });

  it('renders <LoadAllButton> in the list header, between title and count', () => {
    const headerBlock = KNOWLEDGE_SRC.match(/<div style=\{S\.listHeaderTop\}>[\s\S]*?<\/div>/)?.[0] || '';
    expect(headerBlock).toMatch(/<I\.Book/);
    const titleIdx = headerBlock.indexOf('知识库');
    const buttonIdx = headerBlock.indexOf('<LoadAllButton');
    const countIdx = headerBlock.indexOf('S.listCount');
    expect(titleIdx).toBeGreaterThan(-1);
    expect(buttonIdx).toBeGreaterThan(-1);
    expect(countIdx).toBeGreaterThan(-1);
    expect(buttonIdx).toBeGreaterThan(titleIdx);
    expect(countIdx).toBeGreaterThan(buttonIdx);
  });

  it('the LoadAllButton receives inboxToken={TOKEN} and isMobile={isMobile}', () => {
    const headerBlock = KNOWLEDGE_SRC.match(/<div style=\{S\.listHeaderTop\}>[\s\S]*?<\/div>/)?.[0] || '';
    expect(headerBlock).toMatch(/<LoadAllButton[^>]*inboxToken=\{TOKEN\}/);
    expect(headerBlock).toMatch(/<LoadAllButton[^>]*isMobile=\{isMobile\}/);
  });

  // 2026-05-16 — design doc 30, bug-2 fix.
  // The old onComplete={fetchArticles} caused a "加载中…" flicker in the
  // list area after every successful load-all. The list metadata didn't
  // change anyway — bodies live in IDB and ReadingPanel reads from cache.
  it('does NOT pass onComplete={fetchArticles} (would flicker the list)', () => {
    const headerBlock = KNOWLEDGE_SRC.match(/<div style=\{S\.listHeaderTop\}>[\s\S]*?<\/div>/)?.[0] || '';
    expect(headerBlock).not.toMatch(/<LoadAllButton[^>]*onComplete=\{fetchArticles\}/);
  });

  it('LoadAllButton exposes "全部载入" idle label', () => {
    expect(LOADALL_SRC).toMatch(/label:\s*['"]全部载入['"]/);
  });

  it('LoadAllButton surfaces aria-label="全部载入" for screen readers', () => {
    expect(LOADALL_SRC).toMatch(/aria-label=["']全部载入["']/);
  });

  it('LoadAllButton uses aria-live="polite" so progress labels are announced', () => {
    const block = LOADALL_SRC.match(/function LoadAllButton[\s\S]*?\n\}\n/)?.[0] || '';
    expect(block).toMatch(/aria-live=["']polite["']/);
  });

  it('I.Download icon is defined (used inside the button)', () => {
    expect(ICONS_SRC).toMatch(/Download\s*:\s*\(\)\s*=>\s*<svg/);
  });

  it('button shows progress phases ("枚举", "载入") and finished states ("已载入" / "已最新" / "重试")', () => {
    // Labels appear inside the LoadAllButton's setState calls.
    expect(LOADALL_SRC).toMatch(/枚举/);
    expect(LOADALL_SRC).toMatch(/载入/);
    expect(LOADALL_SRC).toMatch(/已载入/);
    expect(LOADALL_SRC).toMatch(/已最新/);
    expect(LOADALL_SRC).toMatch(/重试/);
  });

  // 2026-05-16 — design doc 30, bug-3 fix.
  // The 3 s teal flash was easy to miss. Bump to >=5 s with a stronger
  // visual (solid teal bg + white text) AND lock the button during done
  // so users can actually register completion before re-clicking.
  it('done-state flash duration is >= 5000ms (was 3000)', () => {
    const block = LOADALL_SRC.match(/function LoadAllButton[\s\S]*?\n\}\n/)?.[0] || '';
    const match = block.match(/DONE_FLASH_MS\s*=\s*(\d+)/) || LOADALL_SRC.match(/DONE_FLASH_MS\s*=\s*(\d+)/);
    expect(match).toBeTruthy();
    expect(Number(match[1])).toBeGreaterThanOrEqual(5000);
  });

  it('done state renders solid teal #5dafb8 background + white text inside LoadAllButton', () => {
    const block = LOADALL_SRC.match(/function LoadAllButton[\s\S]*?\n\}\n/)?.[0] || '';
    // The done branch must use the literal hex (not a low-alpha overlay).
    expect(block).toMatch(/done\s*\?\s*['"]#5dafb8['"]/);
    expect(block).toMatch(/done\s*\?\s*['"]#fff['"]/);
  });

  it('button is disabled while in done state (so user has time to register)', () => {
    const block = LOADALL_SRC.match(/function LoadAllButton[\s\S]*?\n\}\n/)?.[0] || '';
    // Either `busy || done` directly, or an equivalent `disabled` prop
    // that references done.
    expect(block).toMatch(/disabled=\{[^}]*done[^}]*\}/);
  });

  // 2026-05-16 — design doc 30, bug-4 fix. Mobile icon-only variant.
  it('LoadAllButton accepts isMobile prop', () => {
    expect(LOADALL_SRC).toMatch(/function LoadAllButton\(\{[^}]*isMobile/);
  });

  it('mobile branch renders icon-only with 36×36 tap target', () => {
    const block = LOADALL_SRC.match(/function LoadAllButton[\s\S]*?\n\}\n/)?.[0] || '';
    // There must be an `if (isMobile)` early return that uses a 36×36 box.
    expect(block).toMatch(/if\s*\(\s*isMobile\s*\)/);
    expect(block).toMatch(/width:\s*36/);
    expect(block).toMatch(/height:\s*36/);
  });
});
