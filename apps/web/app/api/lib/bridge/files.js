import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { safePath, MAX_FILES, MAX_FILE_BYTES, MAX_PACK_BYTES } from './pack.js';
import { fail } from './json.js';
export async function readPackDirectory(root) {
  if (!(await fs.lstat(root)).isDirectory()) fail('invalid_path');
  const files = Object.create(null); let total = 0, entries = 0;
  async function visit(dir, prefix = '') {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (++entries > MAX_FILES) fail('input_limit');
      const rel = prefix + entry.name, full = path.join(dir, entry.name);
      const stat = await fs.lstat(full);
      if (stat.isSymbolicLink()) fail('invalid_path');
      if (stat.isDirectory()) {
        if (!/^[a-z0-9_-]+$/.test(entry.name) || prefix.split('/').length > 4) fail('invalid_path');
        await visit(full, rel + '/'); continue;
      }
      safePath(rel);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES || (total += stat.size) > MAX_PACK_BYTES) fail('input_limit');
      const handle = await fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const current = await handle.stat();
        if (current.ino !== stat.ino || current.size !== stat.size || current.nlink !== 1) fail('invalid_path');
        // Bounded read even if another process grows the file after stat.
        const buffer = Buffer.alloc(stat.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== stat.size) fail('input_limit');
        files[rel] = buffer.subarray(0, bytesRead);
      } finally { await handle.close(); }
    }
  }
  await visit(root); return files;
}
export async function writePackDirectory(root, files) {
  // Exclusive directory creation prevents overwriting prior snapshots or following an existing symlink.
  await fs.mkdir(root, { mode: 0o700 });
  for (const [relative, body] of Object.entries(files)) {
    safePath(relative);
    const dest = path.join(root, relative);
    await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await fs.writeFile(dest, body, { flag: 'wx', mode: 0o600 });
  }
}
