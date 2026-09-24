#!/usr/bin/env node
// Runs the unchanged business assertions with the exact observed CI cleanup
// error injected twice. Uses real native Chromium and Node's real rm retry path.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const realRmdir = fs.rmdir;
let injected = 0;
fs.rmdir = function(file, ...args) {
  const normalized = String(file).replaceAll('\\', '/');
  if (/\/pa-draft-native-[^/]+\/Default$/.test(normalized) && injected < 2) {
    injected++;
    const callback = args.at(-1);
    const error = Object.assign(new Error('synthetic ENOTEMPTY during owned Chromium profile cleanup'), {
      code:'ENOTEMPTY', syscall:'rmdir', path:String(file),
    });
    queueMicrotask(() => callback(error));
    return;
  }
  return realRmdir.call(this, file, ...args);
};
try {
  await import('./test-app-state-draft-recovery-browser.mjs');
  assert.ok(!process.exitCode, 'Native draft recovery assertions must pass');
  assert.equal(injected, 2, 'Both simulated cleanup races must be exercised');
  console.log(JSON.stringify({passed:true, injectedCleanupErrors:injected}));
} finally {
  fs.rmdir = realRmdir;
}
