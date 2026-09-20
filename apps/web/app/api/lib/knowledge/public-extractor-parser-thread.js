// Entry module of the isolated HTML parser thread (see public-extractor-isolation.js).
// It runs ONLY inside a node:worker_threads Worker spawned with an empty
// environment and finite resource limits. It imports the pure parser function,
// never extractPublicArticle or the isolation module's spawn path, so a thread
// can never spawn further threads. It posts exactly two messages: `ready` after
// its modules loaded, then one `result`. Failures are reported as a fixed code;
// exception messages never leave the thread.
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

// Refuse to run anywhere but inside a thread spawned by public-extractor-isolation.js
// (main thread, a test runner's own worker pool, or a foreign Worker).
if (isMainThread || !parentPort || workerData?.kind !== 'pa-html-parser') throw new Error('PARSER_THREAD_ONLY');

// Load every parser dependency before reporting ready, so an environment
// problem (missing module, heap too small to even load jsdom) is reported as
// `parser_unavailable` by the parent rather than being blamed on the page.
const { extractArticleFromHtml } = await import('./public-extractor.js');
await import('jsdom');
await import('@mozilla/readability');

// Synchronous readiness for the parent (see runIsolatedParse), then the message.
if (workerData.ready instanceof Int32Array) Atomics.store(workerData.ready, 0, 1);
parentPort.postMessage({ type: 'ready' });

try {
  const { html, url, contentType, limits } = workerData;
  const bytes = html instanceof Uint8Array ? Buffer.from(html.buffer, html.byteOffset, html.byteLength) : Buffer.alloc(0);
  const result = await extractArticleFromHtml(bytes, url, { limits, contentType });
  parentPort.postMessage({ type: 'result', ok: true, result });
} catch {
  parentPort.postMessage({ type: 'result', ok: false, code: 'parser_error' });
}
