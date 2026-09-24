// Parser isolation regressions. Every fixture is SYNTHETIC HTML or a synthetic
// thread script; nothing here is publisher or channel acceptance evidence, and
// the extraction worker itself stays OFF. Thread scripts are real
// node:worker_threads Workers spawned through the production spawn path
// (createParserWorker / runIsolatedParse), only their entry module is injected.
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExtractionTransientError, LIMITS, createStaticTransport, extractArticleFromHtml, extractArticleIsolated, extractPublicArticle,
} from '../app/api/lib/knowledge/public-extractor.js';
import {
  PARSER_FAILURE_CODES, PARSER_ISOLATION, PARSER_THREAD_URL, createParserWorker, runIsolatedParse, sanitizeParserResult,
} from '../app/api/lib/knowledge/public-extractor-isolation.js';

const paragraph = (seed, length = 220) => `第${seed}段：本段用于合成测试，讨论技术研究、实验证据与方法论。`.repeat(Math.ceil(length / 30)).slice(0, length);
const article = ({ paragraphs = 6, title = '合成长文标题', extra = '' } = {}) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body><nav><a href="/">首页</a></nav>
  <article><h1>${title}</h1>${Array.from({ length: paragraphs }, (_, i) => `<p>${paragraph(i + 1)}</p>`).join('\n')}${extra}</article>
  <script>window.leak="SECRET_SCRIPT"</script><footer>版权</footer></body></html>`;
const url = 'https://a-synthetic.com/post';
const lookup = (host, options, callback) => callback(null, [{ address: '203.0.114.1', family: 4 }]);

/** A synthetic thread entry module. It receives the same workerData the production thread does. */
const script = code => new URL('data:text/javascript,' + encodeURIComponent(`import { parentPort, workerData } from 'node:worker_threads';\n${code}`));
// Same readiness handshake as the production thread: shared flag first, then the message.
const READY = "Atomics.store(workerData.ready, 0, 1); parentPort.postMessage({ type: 'ready' });";
// Generous deadline for paths that must NOT time out, so a loaded CI host cannot turn them into parser_timeout.
const FAST = { timeoutMs: 15000, exitGraceMs: 300, terminateGraceMs: 1000 };
const parse = (html, isolation = {}, limits = LIMITS) => runIsolatedParse({ html: Buffer.from(html), url, contentType: null, limits }, { ...FAST, ...isolation });

afterEach(() => { delete process.env.PA_ISOLATION_TEST_SECRET; });

describe('real threaded extraction', () => {
  it('extractPublicArticle parses through an isolated thread and still publishes the pinned contract', async () => {
    const transport = createStaticTransport({ [url]: { body: article() } });
    const result = await extractPublicArticle(url, { lookup, transport });
    expect(result).toMatchObject({ outcome: 'complete', reason_code: null, article_format: 'longform', language: 'zh-CN', original_title: '合成长文标题' });
    expect(result.source_metadata.checks).toMatchObject({ parser_isolated: true, parser_exit_code: 0, container: 'article', uncovered_container_blocks: 0 });
    expect(result.body_text).not.toContain('SECRET_SCRIPT');
  }, 30000);
  it('the isolated result equals the pure in-process result, plus only the parser provenance checks', async () => {
    const html = Buffer.from(article({ extra: '<figure><img src="https://x-synthetic.com/c.png" alt="图"><figcaption>说明</figcaption></figure>' }));
    const [isolated, pure] = await Promise.all([extractArticleIsolated(html, url), extractArticleFromHtml(html, url)]);
    expect(isolated.checks).toMatchObject({ parser_isolated: true, parser_exit_code: 0 });
    const { parser_isolated, parser_exit_code, ...checks } = isolated.checks;
    expect({ ...isolated, checks }).toEqual(pure);
    expect(isolated).toMatchObject({ outcome: 'partial', reason: 'images_omitted' });
  }, 30000);
  it('a finished thread exits on its own (exit code 0): no lingering handles from jsdom', async () => {
    const run = await parse(article({ paragraphs: 3 }));
    expect(run).toMatchObject({ ok: true, exitCode: 0 });
    expect(run.result).toMatchObject({ outcome: 'complete', article_format: 'short' });
  }, 30000);
  it('hostile deeply nested HTML stays within the deadline plus grace and returns a validated outcome', async () => {
    const depth = 4000; // Readability is superlinear in nesting depth; in-process this blocks the event loop for minutes.
    const hostile = `<!DOCTYPE html><html><head><title>n</title></head><body><article>${'<div><span>'.repeat(depth)}x${'</span></div>'.repeat(depth)}<p>${paragraph(1)}</p><p>${paragraph(2)}</p></article></body></html>`;
    const isolation = { timeoutMs: 2500, terminateGraceMs: 2000 };
    const started = Date.now();
    const result = await extractArticleIsolated(Buffer.from(hostile), url, { isolation });
    const elapsed = Date.now() - started;
    expect(['complete', 'partial', 'failed', 'blocked']).toContain(result.outcome);
    expect(result.checks.parser_isolated).toBe(true);
    expect([0, 1]).toContain(result.checks.parser_exit_code);
    expect(Buffer.byteLength(result.body_text)).toBeLessThanOrEqual(LIMITS.maxBodyBytes);
    if (result.outcome === 'failed' || result.outcome === 'blocked') {
      expect(result.body_text).toBe('');
      expect(PARSER_FAILURE_CODES).toContain(result.reason);
    }
    expect(elapsed).toBeLessThan(isolation.timeoutMs + isolation.terminateGraceMs + 5000);
  }, 20000);
  it('oversized HTML is refused before any thread is spawned', async () => {
    const limits = { ...LIMITS, maxHtmlBytes: 100 };
    const result = await extractArticleIsolated(Buffer.from(article()), url, { limits, isolation: { workerUrl: script('throw new Error("must not spawn")') } });
    expect(result).toEqual({ outcome: 'blocked', reason: 'oversize', body_text: '', checks: {} });
  });
});

describe('isolation boundary (synthetic thread scripts through the production spawn path)', () => {
  it('the thread environment carries no process.env, no exec flags and no argv', async () => {
    process.env.PA_ISOLATION_TEST_SECRET = 'SECRET_ENV_VALUE';
    const probe = script("parentPort.postMessage({ keys: Object.keys(process.env), secret: process.env.PA_ISOLATION_TEST_SECRET, execArgv: process.execArgv, argv: process.argv.slice(2), kind: workerData.kind });");
    const worker = createParserWorker({ kind: 'pa-html-parser' }, { workerUrl: probe });
    worker.stdout.resume(); worker.stderr.resume();
    const seen = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
    const exit = await new Promise(resolve => worker.once('exit', resolve));
    expect(seen).toEqual({ keys: [], secret: undefined, execArgv: [], argv: [], kind: 'pa-html-parser' });
    expect(exit).toBe(0);
    expect(process.env.PA_ISOLATION_TEST_SECRET).toBe('SECRET_ENV_VALUE'); // parent untouched
  });
  it('a busy thread is terminated at the parent deadline: fixed code, exit code 1, bounded wall clock', async () => {
    const started = Date.now();
    const run = await parse('<p>x</p>', { workerUrl: script(READY + ' for (;;) {}'), timeoutMs: 300 });
    expect(run).toEqual({ ok: false, code: 'parser_timeout', exitCode: 1 });
    expect(Date.now() - started).toBeLessThan(300 + FAST.terminateGraceMs + 3000);
  });
  it('a heap-exhausting thread is reported as parser_resource_exceeded and published as blocked without text', async () => {
    const bomb = script(READY + ' const keep = []; for (;;) keep.push(new Array(100000).fill(Math.random()));');
    const isolation = { workerUrl: bomb, resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 8 } };
    expect(await parse('<p>x</p>', isolation)).toEqual({ ok: false, code: 'parser_resource_exceeded', exitCode: 1 });
    const result = await extractArticleIsolated(Buffer.from(article()), url, { isolation: { ...FAST, ...isolation } });
    expect(result).toEqual({ outcome: 'blocked', reason: 'parser_resource_exceeded', body_text: '', original_title: '', language: null, checks: { parser_isolated: true, parser_exit_code: 1 } });
  }, 15000);
  it('uncaught thread errors after ready become parser_crashed and never leak the exception text', async () => {
    const run = await parse('<p>x</p>', { workerUrl: script(READY + " throw new Error('boom SECRET_EXCEPTION');") });
    expect(run).toEqual({ ok: false, code: 'parser_crashed', exitCode: 1 });
    const result = await extractArticleIsolated(Buffer.from(article()), url, { isolation: { ...FAST, workerUrl: script(READY + " throw new Error('boom SECRET_EXCEPTION');") } });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'parser_crashed', body_text: '' });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
  it('a thread that exits after ready without a result is parser_exited; a caught parser exception is parser_error', async () => {
    expect(await parse('<p>x</p>', { workerUrl: script(READY) })).toEqual({ ok: false, code: 'parser_exited', exitCode: 0 });
    expect(await parse('<p>x</p>', { workerUrl: script(READY + " parentPort.postMessage({ type: 'result', ok: false, code: 'parser_error' });") })).toMatchObject({ ok: false, code: 'parser_error' });
    const failed = await extractArticleIsolated(Buffer.from(article()), url, { isolation: { ...FAST, workerUrl: script(READY) } });
    expect(failed).toMatchObject({ outcome: 'failed', reason: 'parser_exited', body_text: '', checks: { parser_isolated: true, parser_exit_code: 0 } });
  });
  it('a crash immediately after ready is still the page (parser_crashed), even when the error event outruns the ready message', async () => {
    // Only the shared flag is set; no ready message is posted at all before the throw.
    const run = await parse('<p>x</p>', { workerUrl: script("Atomics.store(workerData.ready, 0, 1); throw new Error('instant SECRET');") });
    expect(run).toEqual({ ok: false, code: 'parser_crashed', exitCode: 1 });
  });
  it('a thread that dies before ready is an environment failure: retryable parser_unavailable, never a page result', async () => {
    expect(await parse('<p>x</p>', { workerUrl: script('') })).toMatchObject({ ok: false, code: 'parser_unavailable', exitCode: 0 });
    expect(await parse('<p>x</p>', { workerUrl: script("throw new Error('module load SECRET')") })).toMatchObject({ ok: false, code: 'parser_unavailable' });
    expect(await parse('<p>x</p>', { workerUrl: new URL('./does-not-exist-synthetic.js', PARSER_THREAD_URL) })).toMatchObject({ ok: false, code: 'parser_unavailable' });
    const error = await extractArticleIsolated(Buffer.from(article()), url, { isolation: { ...FAST, workerUrl: script('') } }).catch(e => e);
    expect(error).toBeInstanceOf(ExtractionTransientError); expect(error).toMatchObject({ code: 'parser_unavailable' });
  });
  it('out-of-shape or oversize thread output is parser_result_invalid: the thread is not trusted', async () => {
    const post = value => script(READY + ` parentPort.postMessage({ type: 'result', ok: true, result: ${value} });`);
    const cases = [
      "{ outcome: 'complete', reason: null, body_text: 'x'.repeat(400), original_title: 't', language: 'zh-CN', article_format: 'longform', checks: { note: 'y'.repeat(65) } }",
      "{ outcome: 'complete', reason: null, body_text: 'x'.repeat(400), original_title: 't', language: 'zh-CN', article_format: 'epic', checks: {} }",
      "{ outcome: 'failed', reason: 'has spaces', body_text: '', checks: {} }",
      "{ outcome: 'failed', reason: 'no_article_found', body_text: 'leaked text', checks: {} }",
      "{ outcome: 'complete', reason: null, body_text: 'x'.repeat(400), original_title: 't', language: 'klingon-1', article_format: 'short', checks: {} }",
      "{ outcome: 'partial', reason: 'images_omitted', body_text: 'x'.repeat(400), checks: { evil: { nested: true } } }",
      "'a string'",
    ];
    for (const value of cases) expect(await parse('<p>x</p>', { workerUrl: post(value) })).toMatchObject({ ok: false, code: 'parser_result_invalid' });
    const tooLong = await parse('<p>x</p>', { workerUrl: post("{ outcome: 'partial', reason: 'images_omitted', body_text: 'x'.repeat(500), checks: {} }") }, { ...LIMITS, maxBodyBytes: 400 });
    expect(tooLong).toMatchObject({ ok: false, code: 'parser_result_invalid' });
    const fine = await parse('<p>x</p>', { workerUrl: post("{ outcome: 'partial', reason: 'images_omitted', body_text: 'ok text', checks: { og_type: 'article' } }") });
    expect(fine).toMatchObject({ ok: true, result: { outcome: 'partial', reason: 'images_omitted', body_text: 'ok text', original_title: '', language: null, checks: { og_type: 'article' } } });
  }, 20000);
  it('unknown message types are ignored and the deadline still applies', async () => {
    const run = await parse('<p>x</p>', { workerUrl: script(READY + " parentPort.postMessage({ type: 'bogus' }); parentPort.postMessage('str'); for(;;){}"), timeoutMs: 300 });
    expect(run).toEqual({ ok: false, code: 'parser_timeout', exitCode: 1 });
  });
});

describe('thread module and result sanitizer', () => {
  it('the parser thread module refuses to run on the main thread, so it can never parse or spawn in-process', async () => {
    await expect(import('../app/api/lib/knowledge/public-extractor-parser-thread.js')).rejects.toThrow('PARSER_THREAD_ONLY');
  });
  it('every failure code is fixed and known', () => {
    expect(PARSER_FAILURE_CODES).toEqual(['parser_timeout', 'parser_resource_exceeded', 'parser_error', 'parser_crashed', 'parser_exited', 'parser_result_invalid', 'parser_unavailable']);
    for (const code of PARSER_FAILURE_CODES) expect(code).toMatch(/^[a-z0-9_:.-]{1,64}$/); // the RPC reason_code grammar
    expect(PARSER_ISOLATION.resourceLimits.maxOldGenerationSizeMb).toBeGreaterThan(0);
    expect(PARSER_ISOLATION.timeoutMs).toBeLessThanOrEqual(30000);
  });
  it('sanitizeParserResult keeps only known fields and enforces every bound', () => {
    const good = { outcome: 'complete', reason: null, body_text: 'body', original_title: 't', language: 'zh-Hans-CN', article_format: 'short', checks: { a: 1, b: true, c: null, d: 'x' }, extra: 'dropped' };
    expect(sanitizeParserResult(good, LIMITS)).toEqual({ outcome: 'complete', reason: null, body_text: 'body', original_title: 't', language: 'zh-Hans-CN', checks: { a: 1, b: true, c: null, d: 'x' }, article_format: 'short' });
    expect(sanitizeParserResult({ outcome: 'blocked', reason: 'oversize', body_text: '' }, LIMITS)).toEqual({ outcome: 'blocked', reason: 'oversize', body_text: '', original_title: '', language: null, checks: {} });
    expect(sanitizeParserResult({ outcome: 'complete', reason: 'x', body_text: 'b', article_format: 'short' }, LIMITS)).toBeNull();
    expect(sanitizeParserResult({ outcome: 'partial', reason: 'x', body_text: '' }, LIMITS)).toBeNull();
    expect(sanitizeParserResult({ outcome: 'partial', reason: 'x', body_text: 'b', article_format: 'short' }, LIMITS)).toBeNull();
    expect(sanitizeParserResult({ outcome: 'partial', reason: 'x', body_text: 'b', original_title: 't'.repeat(1025) }, LIMITS)).toBeNull();
    expect(sanitizeParserResult({ outcome: 'partial', reason: 'x', body_text: 'b', checks: { 'Bad Key': 1 } }, LIMITS)).toBeNull();
    expect(sanitizeParserResult({ outcome: 'partial', reason: 'x', body_text: 'b', checks: Object.fromEntries(Array.from({ length: 49 }, (_, i) => ['k' + 'a'.repeat(i), 1])) }, LIMITS)).toBeNull();
    expect(sanitizeParserResult(null, LIMITS)).toBeNull(); expect(sanitizeParserResult([], LIMITS)).toBeNull();
  });
});
