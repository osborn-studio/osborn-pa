import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { INBOX_CHANNELS } from '../../../packages/domain/src/values.js';

// The bookmarklet loads /clipper.js from the site on every click; the channel it sends must be one that
// /api/knowledge-save accepts, or every bookmark save fails with "channel must be one of …".
describe('public/clipper.js', () => {
  it('sends a knowledge channel the save endpoint accepts', () => {
    const source = readFileSync(new URL('../public/clipper.js', import.meta.url), 'utf8');
    const channels = [...source.matchAll(/channel:\s*"([^"]+)"/g)].map(m => m[1]);
    expect(channels.length).toBeGreaterThan(0);
    for (const channel of channels) expect(INBOX_CHANNELS).toContain(channel);
  });
});
