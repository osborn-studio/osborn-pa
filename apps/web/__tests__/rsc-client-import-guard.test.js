// Server/client module boundary guard (settings hub design 2026-10-18 §8, Codex r1-7 / r2-1).
// renderToStaticMarkup cannot reproduce Next's module boundary, so this is a static scan: a Server
// Component (app/**/page.{js,jsx} or app/**/layout.js without a 'use client' directive) may import a
// 'use client' module ONLY as a default import rendered as JSX. A named import (reading a client
// export's value on the server, e.g. `import { AUTH_S } from '../../auth-ui'`, #131 P1) is refused.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const APP = join(WEB_ROOT, 'app');

const DIRECTIVE = /^(?:\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*(['"])use client\1\s*;?/;
export const isClientModule = source => DIRECTIVE.test(source);

const IMPORT = /import\s+([^'";]*?)\s+from\s+(['"])([^'"]+)\2/g;
const defaultOnly = clause => /^[A-Za-z_$][\w$]*$/.test(clause.trim());

/**
 * Pure checker: `read(file)` returns a module's source or null for non-files/packages.
 * Returns one violation per named import of a client module.
 */
export function clientImportViolations(file, source, read) {
  if (isClientModule(source)) return [];
  const violations = [];
  for (const match of source.matchAll(IMPORT)) {
    const [, clause, , specifier] = match;
    if (!specifier.startsWith('.')) continue;
    const base = resolve(dirname(file), specifier);
    const target = [base, `${base}.js`, `${base}.jsx`, join(base, 'index.js'), join(base, 'index.jsx')]
      .map(candidate => [candidate, read(candidate)]).find(([, text]) => typeof text === 'string');
    if (!target || !isClientModule(target[1])) continue;
    if (!defaultOnly(clause)) violations.push({ file, specifier, clause: clause.trim() });
  }
  return violations;
}

const readDisk = path => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, 'utf8') : null);
const serverFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return serverFiles(path);
  return /^page\.(js|jsx)$|^layout\.js$/.test(entry.name) ? [path] : [];
});

describe('RSC boundary guard: server pages/layouts import client modules as default components only', () => {
  it('scans every app/**/page.{js,jsx} and app/**/layout.js', () => {
    const files = serverFiles(APP);
    expect(files.length).toBeGreaterThan(10);
    expect(files.map(f => relative(WEB_ROOT, f))).toContain('app/settings/page.js');
    const violations = files.flatMap(file => clientImportViolations(file, readFileSync(file, 'utf8'), readDisk));
    expect(violations.map(v => `${relative(WEB_ROOT, v.file)}: import ${v.clause} from '${v.specifier}'`)).toEqual([]);
  });

  it('positive: a server page importing a client component by default import passes', () => {
    const files = {
      '/web/app/x/page.jsx': "import Widget from '../../components/Widget.jsx';\nexport default function P() { return <Widget />; }\n",
      '/web/components/Widget.jsx': "'use client';\nexport default function Widget() { return null; }\nexport const STYLE = {};\n",
    };
    expect(clientImportViolations('/web/app/x/page.jsx', files['/web/app/x/page.jsx'], p => files[p] ?? null)).toEqual([]);
  });

  it('negative: the #131 shape (named import of a client export) is caught, including mixed default + named', () => {
    const files = {
      '/web/app/settings/account/layout.js': "import { headers } from 'next/headers';\nimport { AUTH_S } from '../../auth-ui';\nexport default function L() { return null; }\n",
      '/web/app/auth-ui.js': "// comment first\n'use client';\nexport const AUTH_S = { link: {} };\n",
      '/web/app/y/page.js': "import Widget, { helper } from '../../components/Widget';\n",
      '/web/components/Widget.js': "\"use client\";\nexport default () => null; export const helper = 1;\n",
    };
    const read = p => files[p] ?? null;
    expect(clientImportViolations('/web/app/settings/account/layout.js', files['/web/app/settings/account/layout.js'], read))
      .toEqual([{ file: '/web/app/settings/account/layout.js', specifier: '../../auth-ui', clause: '{ AUTH_S }' }]);
    expect(clientImportViolations('/web/app/y/page.js', files['/web/app/y/page.js'], read)).toHaveLength(1);
  });

  it('a client page may import anything from a client module (the guard applies to server files only)', () => {
    const files = {
      '/web/app/z/page.js': "'use client';\nimport { AUTH_S } from '../auth-ui';\n",
      '/web/app/auth-ui.js': "'use client';\nexport const AUTH_S = {};\n",
    };
    expect(clientImportViolations('/web/app/z/page.js', files['/web/app/z/page.js'], p => files[p] ?? null)).toEqual([]);
  });

  it('detects the directive only at the top of a module', () => {
    expect(isClientModule("'use client';\nexport {}")).toBe(true);
    expect(isClientModule('// note\n/* block */\n"use client"\nexport {}')).toBe(true);
    expect(isClientModule("import x from 'y';\n'use client';\n")).toBe(false);
    expect(isClientModule("export const s = \"'use client'\";")).toBe(false);
  });
});
