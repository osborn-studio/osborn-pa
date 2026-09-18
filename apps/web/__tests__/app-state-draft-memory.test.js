import { expect, it } from 'vitest';
import { createAppStateDraftMemory } from '../lib/app-state-draft-memory.js';
it('copies only data and permanently fences the old epoch', () => {
  let live = true;
  const memory = createAppStateDraftMemory(() => live);
  const draft = { fields: { title: 'unsaved' }, observed: { value: [{ id: 'original' }], generation: 2 } };
  memory.set('one', draft); memory.set('two', { value: 'unrelated' });
  draft.fields.title = 'mutated'; expect(memory.get('one').fields.title).toBe('unsaved');
  expect(() => memory.set('bad', { callback() {} })).toThrow();
  const data = memory.exportData(); live = false;
  memory.set('one', { value: 'late' }); memory.clear('two');
  const resumed = createAppStateDraftMemory(() => true, data);
  expect(resumed.get('one').fields.title).toBe('unsaved');
  resumed.clear('one'); expect(resumed.get('two').value).toBe('unrelated');
});
