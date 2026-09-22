#!/usr/bin/env node
import { constants } from 'node:fs';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { freezeDelivery, deliverCaptureBatch } from './capture-delivery.mjs';

async function readPrivateJson(path, optional = false) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 10 * 1024 * 1024) throw Error('INVALID_PRIVATE_FILE');
    const data = Buffer.alloc(10 * 1024 * 1024 + 1);
    let length = 0;
    while (length < data.length) {
      const result = await handle.read(data, length, data.length - length, null);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length === data.length) throw Error('INVALID_PRIVATE_FILE');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length)));
  } catch (error) { if (optional && error.code === 'ENOENT') return undefined; throw error; }
  finally { await handle?.close(); }
}

async function directory(path) {
  const actual = await realpath(path);
  if (actual !== resolve(path)) throw Error('INVALID_PRIVATE_DIRECTORY');
  const handle = await open(actual, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (((await handle.stat()).mode & 0o077) !== 0) throw Error('INVALID_PRIVATE_DIRECTORY');
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

async function writeNew(path, value) {
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value) + '\n'); await handle.sync(); }
  finally { await handle.close(); }
}

export async function runDeliveryCli(args, env = process.env, fetchImpl = fetch) {
  const [mode, input, output, ...extra] = args;
  if (!['prepare', 'apply'].includes(mode) || !input || !output || extra.length) throw Error('INVALID_DELIVERY_ARGUMENTS');
  if (mode === 'apply' && env.KNOWLEDGE_CAPTURE_DELIVERY !== 'apply') throw Error('CAPTURE_DELIVERY_DISABLED');
  const data = await readPrivateJson(input);
  if (mode === 'prepare') {
    const manifest = freezeDelivery(data), dir = await directory(dirname(resolve(output)));
    try { await writeNew(output, manifest); await dir.sync(); }
    finally { await dir.close(); }
    return { scope: 'capture_manifest_only', entries: manifest.entries.length, digest: manifest.digest };
  }
  const frozen = freezeDelivery(data);
  if (data.digest !== frozen.digest) throw Error('INVALID_DELIVERY');
  const dir = await directory(output);
  try {
    const target = join(resolve(output), `capture-${frozen.digest}.json`);
    const state = await readPrivateJson(target, true);
    const checkpoint = async progress => {
      const temporary = join(resolve(output), `.capture-${randomUUID()}.tmp`);
      try { await writeNew(temporary, progress); await rename(temporary, target); await dir.sync(); }
      finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    };
    const result = await deliverCaptureBatch({ manifest: data, state, endpoint: env.KNOWLEDGE_DELIVERY_ENDPOINT,
      principal: env.KNOWLEDGE_DELIVERY_PRINCIPAL, token: env.INTEGRATION_TOKEN, checkpoint, fetchImpl });
    return { scope: result.scope, accepted: result.accepted, remaining: result.remaining, stop_code: result.stop_code };
  } finally { await dir.close(); }
}

const entry = process.argv[1] && await realpath(process.argv[1]).catch(() => null);
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runDeliveryCli(process.argv.slice(2)).then(result => {
    process.stdout.write(JSON.stringify(result) + '\n');
    if (result.remaining || result.stop_code) process.exitCode = 2;
  }).catch(error => {
    const allowed = new Set(['INVALID_PRIVATE_FILE', 'INVALID_PRIVATE_DIRECTORY', 'INVALID_DELIVERY_ARGUMENTS', 'INVALID_DELIVERY',
      'CAPTURE_DELIVERY_DISABLED', 'CHECKPOINT_FAILED']);
    process.stderr.write((allowed.has(error.message) ? error.message : error.code === 'EEXIST' ? 'OUTPUT_EXISTS' : 'CAPTURE_DELIVERY_FAILED') + '\n');
    process.exitCode = 1;
  });
}
