// node build.mjs <before|after>  → dist-<mode>/index.html + bundle.js
import { build } from '<WORKTREE>/node_modules/esbuild/lib/main.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] === 'before' ? 'before' : 'after';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = '<WORKTREE>';
const WEB = join(ROOT, 'apps/web');
const out = join(HERE, `dist-${mode}`);
mkdirSync(out, { recursive: true });

// "before" serves the HEAD (d4ce5917) versions of the component and catalogs.
const headFiles = {
  [join(WEB, 'components/today/TodayCommandCenter.jsx')]: 'apps/web/components/today/TodayCommandCenter.jsx',
  [join(WEB, 'messages/zh-CN.json')]: 'apps/web/messages/zh-CN.json',
  [join(WEB, 'messages/en.json')]: 'apps/web/messages/en.json',
};
const headPlugin = {
  name: 'head-files',
  setup(b) {
    b.onLoad({ filter: /(TodayCommandCenter\.jsx|zh-CN\.json|en\.json)$/ }, (args) => {
      const rel = headFiles[args.path];
      if (!rel) return null;
      const contents = execFileSync('git', ['-C', ROOT, 'show', `HEAD:${rel}`], { encoding: 'utf8' });
      return { contents, loader: rel.endsWith('.json') ? 'json' : 'jsx', resolveDir: dirname(args.path) };
    });
  },
};

await build({
  entryPoints: [join(HERE, 'harness.jsx')],
  bundle: true,
  outfile: join(out, 'bundle.js'),
  format: 'esm',
  jsx: 'automatic',
  loader: { '.js': 'jsx' },
  alias: { WEB, 'next-intl': 'use-intl' },
  nodePaths: [join(ROOT, 'node_modules'), join(WEB, 'node_modules')],
  define: { 'process.env.NEXT_PUBLIC_INBOX_TOKEN': 'undefined', 'process.env.NODE_ENV': '"development"' },
  plugins: mode === 'before' ? [headPlugin] : [],
  logLevel: 'warning',
});
copyFileSync(join(WEB, 'app/globals.css'), join(out, 'globals.css'));
writeFileSync(join(out, 'index.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WEB-P2-001 harness</title><link rel="stylesheet" href="./globals.css"></head><body style="margin:0;background:var(--bg-0)"><div id="root"></div><script type="module" src="./bundle.js"></script></body></html>`);
console.log(`built ${mode} → ${out}`);
