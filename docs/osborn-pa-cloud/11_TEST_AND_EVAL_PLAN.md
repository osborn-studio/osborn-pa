# 11 Test and Eval Plan

## Testing Philosophy

Tests are evidence. For behavior changes, use red-green-refactor. For bugs,
write a failing reproduction test before fixing. Documentation-only changes do
not require code tests, but they should pass structure checks.

## Test Pyramid

- Unit: payload builders, frontmatter generation, URL classification, SSRF.
- Integration: API route auth, save/list/content/read flows, queue writes.
- E2E/manual: clippers, mobile Safari, Telegram, WeChat, reader playback.

## Current Commands

```bash
npm run test:shared
npm run test:web
npm run test:bot
npm run test:clipper
npm run test:safari-clipper
npm run test:governance
npm run verify:safari-bundle
```

## Knowledge Pipeline Test Matrix

| Area | Evidence |
| --- | --- |
| Auth | Missing or bad Bearer token returns 401. |
| Validation | Invalid type/content returns 400. |
| Dedupe | Existing URL returns `duplicate` and canonical metadata. |
| Extraction | Web, YouTube, Twitter, WeChat pending, bookmark fallback. |
| Classification | Folder, tags, summary fallback safely. |
| Materialization | Online writer returns saved; offline queues. |
| Reader | List, content, read/unread, archive, star. |
| TTS | MiniMax returns MP3 for allowed voice and speed. |
| Translation | Long responses stream progress and save back. |
| Safari bundle | Local and remote manifest hash match bundle. |

## Life OS Test Matrix

| Area | Evidence |
| --- | --- |
| Goal hover actions | Desktop hover reveals complete and Achieve affordances without layout shift. |
| Completion | Clicking the completion circle marks goal done and removes it from active column. |
| Achievement | Achieve/archive action preserves history and review visibility. |
| Dynamic rollover | Tomorrow becomes today at Beijing day boundary. |
| Pinned goals | Pinned or manually deferred goals do not roll unexpectedly. |
| Long-term goals | Lifetime/year/month goals can decompose into shorter action items. |
| Desktop split workspace | Goals and schedule are visible together without crowding core controls. |
| Goal to schedule drag | Dragging a goal into a time slot creates or links a schedule event. |
| Schedule to goal drag | Dragging a schedule item into goals creates or attaches an action item. |
| Completion sync | Completing a linked goal updates linked schedule/action cards. |
| Secondary modules | Project tracking and standalone calendar remain accessible but do not dominate core UX. |
| Telegram commands | Create, update, complete, and query use shared Life OS command contract. |
| Feishu commands | Same command set is supported through Feishu Bot. |
| Mobile voice | Common calendar and goal operations work without drag gestures. |
| Calendar UX | Google Calendar-style day/week grid remains scannable on web. |

## Known Local Test Risk

Vitest may fail to start on macOS if the `rolldown` native binding is blocked by
system policy. That is an environment issue, not proof of application test
failure. Reinstall dependencies or fix local code signing before relying on the
test result.
