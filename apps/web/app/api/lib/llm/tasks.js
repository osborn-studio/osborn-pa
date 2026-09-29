// Code-owned task catalogue (design §2, §6, §8). Output mode, refusal policy and artifact
// status are not editable on the admin page.
const t = (output, refusal, extra = {}) => Object.freeze({ output, refusal, artifact: false, maxResponseBytes: 1048576, ...extra });
export const TASKS = Object.freeze({
  polish: t('text', 'none'),
  classify: t('json_loose', 'substring'),
  title: t('text', 'substring'),
  understand: t('json_loose', 'substring'),
  understand_match: t('text', 'substring'),
  briefing: t('json', 'none'),
  grain: t('json', 'none'),
  portal_translate: t('text', 'none'),
  reschedule: t('text', 'none'),
  voice_command: t('json', 'none'),
  translate: t('stream', 'none', { artifact: true }),
  digest: t('json', 'none', { artifact: true, requireResponseModel: true, maxDeadlineMs: 50000, maxResponseBytes: 131072 }),
});
