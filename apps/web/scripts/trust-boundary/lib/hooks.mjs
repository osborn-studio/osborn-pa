// Module resolution hooks for driving the real route modules outside Next.js: the auth session
// comes from the harness, `next/*` deep imports resolve to their CJS files, and the Notion SDK is
// replaced by a recorder. Nothing else is substituted — supabase-js, the route handlers and every
// service module are the real ones.
import { registerHooks } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const shim = name => pathToFileURL(resolvePath(here, '../shims', name)).href;

let installed = false;
export function installModuleHooks({ webRoot }) {
  if (installed) return; installed = true;
  const serverClient = pathToFileURL(resolvePath(webRoot, 'lib/supabase/server.js')).href;
  const webRootUrl = pathToFileURL(webRoot).href + '/';
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') specifier = 'next/server.js';
      if (specifier === 'next/headers' || specifier === 'next/headers.js') return { url: shim('next-headers.mjs'), shortCircuit: true };
      if (specifier === '@notionhq/client') return { url: shim('notion-client.mjs'), shortCircuit: true };
      let result;
      try { result = nextResolve(specifier, context); }
      catch (error) {
        // Next's bundler resolves extensionless relative imports (`../lib/notion`); plain Node does not.
        if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(error?.code) || !/^\.{1,2}\//.test(specifier) || !context.parentURL) throw error;
        const base = resolvePath(dirname(fileURLToPath(context.parentURL)), specifier);
        const candidate = [`${base}.js`, `${base}.mjs`, `${base}.jsx`, resolvePath(base, 'index.js')].find(p => existsSync(p) && statSync(p).isFile());
        if (!candidate) throw error;
        result = nextResolve(pathToFileURL(candidate).href, context);
      }
      if (result.url === serverClient) return { ...result, url: shim('supabase-server.mjs') };
      return result;
    },
    load(url, context, nextLoad) {
      // JSON data files are imported without an attribute under the bundler; serve them as a module.
      // Only the app's own data files: CommonJS dependencies keep requiring their JSON as JSON.
      if (url.endsWith('.json') && url.startsWith(webRootUrl) && !url.includes('/node_modules/') && !context.importAttributes?.type) {
        return { format: 'module', shortCircuit: true, source: `export default ${readFileSync(fileURLToPath(url), 'utf8')};` };
      }
      return nextLoad(url, context);
    },
  });
}
