// Parser isolation for the public-web extractor. HTML parsing (jsdom +
// Readability) is CPU- and memory-unbounded on hostile input, so it never runs
// on the credential-bearing worker event loop. Every parse gets its own
// node:worker_threads Worker with:
//   - an empty environment (no process.env, no credentials, no service keys),
//   - finite V8 resource limits (heap, young generation, stack),
//   - a wall-clock deadline enforced from the parent, not from inside the thread,
//   - bounded input (caller checks maxHtmlBytes before spawning) and bounded,
//     shape-validated output (fixed codes only, body under maxBodyBytes),
//   - termination and cleanup on every terminal path.
// This module has no dependency on public-extractor.js; the thread module
// imports the pure parser, so importing this module never spawns anything.
import { Worker } from 'node:worker_threads';

export const PARSER_THREAD_URL = new URL('./public-extractor-parser-thread.js', import.meta.url);

export const PARSER_ISOLATION = Object.freeze({
  timeoutMs: 20000, // absolute wall clock for spawn + module load + parse
  exitGraceMs: 1000, // how long a finished thread may take to exit on its own before it is terminated
  terminateGraceMs: 2000, // how long to wait for terminate() to be acknowledged before giving up on the handle
  resourceLimits: Object.freeze({ maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 }),
  workerUrl: null, // test injection only; production uses PARSER_THREAD_URL
});

/** Fixed failure codes this module can return. Nothing else ever leaves the worker boundary. */
export const PARSER_FAILURE_CODES = Object.freeze([
  'parser_timeout', // deadline elapsed; thread terminated
  'parser_resource_exceeded', // V8 heap limit hit while parsing (ERR_WORKER_OUT_OF_MEMORY after ready)
  'parser_error', // the parser threw inside the thread (caught there; message discarded)
  'parser_crashed', // uncaught error in the thread after it reported ready
  'parser_exited', // thread exited after ready without posting a result
  'parser_result_invalid', // result failed shape/bounds validation
  'parser_unavailable', // thread could not start or died before reporting ready (environment, not page)
]);

const OUTCOMES = new Set(['complete', 'partial', 'blocked', 'failed']);
const REASON_CODE = /^[a-z0-9_]+(?::[a-z0-9_]+)?$/;
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/;
const CHECK_KEY = /^[a-z_]{1,48}$/;
const MAX_CHECKS = 48;
const MAX_CHECK_STRING = 64;
const MAX_TITLE_CHARS = 1024;

function sanitizeChecks(checks) {
  if (checks === undefined) return {};
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return null;
  const keys = Object.keys(checks);
  if (keys.length > MAX_CHECKS) return null;
  const out = {};
  for (const key of keys) {
    if (!CHECK_KEY.test(key)) return null;
    const value = checks[key];
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
    else if (typeof value === 'string' && value.length <= MAX_CHECK_STRING) out[key] = value;
    else return null;
  }
  return out;
}

/**
 * Validate a parser result posted by the thread. Returns a fresh object with
 * only the known fields, or null when anything is out of shape or out of bounds.
 * The thread is not trusted to be well-behaved: it parsed attacker-controlled HTML.
 */
export function sanitizeParserResult(raw, limits) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { outcome, reason, body_text, original_title, language, article_format, checks } = raw;
  if (!OUTCOMES.has(outcome)) return null;
  const complete = outcome === 'complete';
  if (complete ? reason !== null : !(typeof reason === 'string' && reason.length <= 64 && REASON_CODE.test(reason))) return null;
  if (typeof body_text !== 'string' || Buffer.byteLength(body_text, 'utf8') > limits.maxBodyBytes) return null;
  if ((outcome === 'blocked' || outcome === 'failed') && body_text !== '') return null;
  if ((outcome === 'partial' || complete) && body_text === '') return null;
  if (!(original_title === undefined || (typeof original_title === 'string' && original_title.length <= MAX_TITLE_CHARS))) return null;
  if (!(language === undefined || language === null || (typeof language === 'string' && LANGUAGE.test(language)))) return null;
  if (complete ? !['longform', 'short'].includes(article_format) : article_format !== undefined) return null;
  const safeChecks = sanitizeChecks(checks);
  if (!safeChecks) return null;
  const result = { outcome, reason, body_text, original_title: original_title ?? '', language: language ?? null, checks: safeChecks };
  if (complete) result.article_format = article_format;
  return result;
}

/**
 * Spawn the parser thread with the fixed isolation options. Exposed so tests can
 * prove the real spawn path (empty env, no inherited exec flags) with their own
 * thread script; production callers use runIsolatedParse.
 */
export function createParserWorker(workerData, isolation = PARSER_ISOLATION, transferList = []) {
  const options = { ...PARSER_ISOLATION, ...isolation };
  return new Worker(options.workerUrl ?? PARSER_THREAD_URL, {
    name: 'pa-html-parser',
    workerData,
    transferList,
    env: {}, // never process.env: the thread parses untrusted HTML and must hold no credentials
    execArgv: [],
    argv: [],
    stdout: true, // captured and discarded by the caller: page-derived console noise never reaches worker logs
    stderr: true,
    resourceLimits: { ...PARSER_ISOLATION.resourceLimits, ...(options.resourceLimits || {}) },
  });
}

/**
 * Run one parse in a fresh isolated thread.
 * Resolves (never rejects) with { ok:true, result, exitCode } or
 * { ok:false, code, exitCode } where code is one of PARSER_FAILURE_CODES.
 * exitCode is the thread's exit code when it was observed (0 = exited on its
 * own after posting, 1 = terminated), otherwise null.
 */
export function runIsolatedParse({ html, url, contentType = null, limits }, isolation = PARSER_ISOLATION) {
  const options = { ...PARSER_ISOLATION, ...isolation };
  return new Promise(resolve => {
    let worker; let settled = false; let ready = false; let pending = null; let exitCode = null;
    let deadline; let exitGrace;
    const finish = value => {
      if (settled) return;
      settled = true; clearTimeout(deadline); clearTimeout(exitGrace);
      if (exitCode !== null) return resolve({ ...value, exitCode });
      // Not exited yet: terminate and wait for the exit acknowledgement (bounded).
      let done = false;
      const complete = code => { if (done) return; done = true; clearTimeout(terminateGrace); resolve({ ...value, exitCode: code }); };
      const terminateGrace = setTimeout(() => { try { worker.unref(); } catch { /* handle already gone */ } complete(null); }, options.terminateGraceMs);
      worker.once('exit', complete);
      Promise.resolve().then(() => worker.terminate()).catch(() => {});
    };
    // Readiness is a shared atomic flag the thread sets once its modules are
    // loaded. A `ready` message and an `error` event travel on different
    // channels and may be observed out of order under load; the flag is read
    // synchronously at decision time, so a crash right after loading is never
    // misclassified as an environment failure (or vice versa).
    const readyFlag = new Int32Array(new SharedArrayBuffer(4));
    const isReady = () => ready || Atomics.load(readyFlag, 0) === 1;
    // Own copy of the bytes: a pooled Buffer shares its ArrayBuffer with unrelated data, so only a private copy may be transferred.
    const copy = new Uint8Array(html.length); copy.set(html);
    try { worker = createParserWorker({ kind: 'pa-html-parser', ready: readyFlag, html: copy, url, contentType, limits }, options, [copy.buffer]); }
    catch { return resolve({ ok: false, code: 'parser_unavailable', exitCode: null }); }
    worker.stdout?.resume(); worker.stderr?.resume();
    deadline = setTimeout(() => finish({ ok: false, code: 'parser_timeout' }), options.timeoutMs);
    worker.on('message', message => {
      if (settled || pending || !message || typeof message !== 'object') return;
      if (message.type === 'ready') { ready = true; return; }
      if (message.type !== 'result') return;
      if (message.ok !== true) return finish({ ok: false, code: 'parser_error' });
      const result = sanitizeParserResult(message.result, limits);
      if (!result) return finish({ ok: false, code: 'parser_result_invalid' });
      // Let a well-behaved thread exit on its own (exit code 0 proves no lingering handles); otherwise terminate it.
      pending = { ok: true, result };
      exitGrace = setTimeout(() => finish(pending), options.exitGraceMs);
    });
    worker.on('error', error => {
      if (settled || pending) return;
      const oom = Boolean(error) && error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      if (!isReady()) return finish({ ok: false, code: 'parser_unavailable' });
      finish({ ok: false, code: oom ? 'parser_resource_exceeded' : 'parser_crashed' });
    });
    worker.on('exit', code => {
      exitCode = code;
      if (settled) return;
      if (pending) return finish(pending);
      finish({ ok: false, code: isReady() ? 'parser_exited' : 'parser_unavailable' });
    });
  });
}
