// Evaluate the real server page with JSX compilation, without a Next server.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../app/workspace/page.js', import.meta.url), 'utf8');
const { code } = await transform(source, { loader: 'jsx', format: 'cjs', jsx: 'automatic' });
const module = { exports: {} };
const TideCalendar = () => null;
runInNewContext(code, {
  module, exports: module.exports,
  require: id => id === '../../components/TideCalendar' ? { __esModule: true, default: TideCalendar } : require(id),
});
const WorkspacePage = module.exports.default;

it.each([
  [{ view: 'priority' }, 'priority'], [{ view: 'matrix' }, 'matrix'], [{ view: 'diary' }, 'diary'],
  [{}, undefined], [{ view: '' }, ''], [{ view: 'invalid' }, 'invalid'], [{ view: 'gantt' }, 'gantt'],
  [{ view: ['matrix', 'diary'] }, 'matrix'],
])('awaits App Router searchParams and forwards the first raw view: %j', async (params, expected) => {
  const result = await WorkspacePage({ searchParams: Promise.resolve(params) });
  expect(result.type).toBe(TideCalendar);
  expect(result.props).toEqual({ surface: 'workspace', queryView: expected });
  expect(result.key).toBeNull(); // Query changes must not force a TideCalendar remount.
});
