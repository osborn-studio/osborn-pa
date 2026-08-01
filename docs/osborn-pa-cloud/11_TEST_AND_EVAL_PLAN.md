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

Recent verified commands:

```bash
npm test --workspace human-calendar -- __tests__/knowledge-translate.test.js __tests__/repository-adapters.test.js
npm run ci:governance
npm run test:shared
npm run build --workspace human-calendar
npm run verify:generated
npm run verify:safari-bundle
npm run test:clipper
npm run test:safari-clipper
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

## Knowledge-to-Action Release Gate

Run the three contract groups before the full suite:

```bash
npm --prefix apps/web test -- knowledge-save knowledge-save.service knowledge-save-strategy sdk-contracts
npm --prefix apps/web test -- materializers knowledge-vault-mirror dedicated-knowledge-vault
npm --prefix apps/web test -- review-queue knowledge-actionize timeline-journal product-metrics
npm --prefix apps/web test
npm --prefix apps/web run build
```

The release is accepted only when all of the following are true:

- Existing clients still receive top-level `saved`, `queued`, or `duplicate`.
- Reimporting one `(user_id, channel, external_id)` returns the same canonical ID.
- One canonical record has at most one open knowledge Review item.
- Every action decision has one `knowledge_action_links` row and a traceable
  `knowledge.actionized` event.
- Materialized Markdown includes canonical ID, source provenance, corpus state,
  and action state without changing human-readable note content.
- Metrics select event metadata only; article `content` and `summary` are never
  selected for product funnel aggregation.
- Browser Review, Timeline, Journal, Actionize, and Metrics requests require a
  validated Supabase session. Private integrations may use `INBOX_TOKEN`, but
  the new UI must not depend on `NEXT_PUBLIC_INBOX_TOKEN` for these endpoints.
- RLS-protected orchestration uses the server-only service role after user
  resolution and still scopes every repository operation by `user_id`.

Real IMA idempotency must be checked against preview or another non-production
PA Cloud environment. A mocked response or payload unit test is useful local
evidence, but does not satisfy this deployment gate.

## Life OS Test Matrix

| Area | Evidence |
| --- | --- |
| Goal hover actions | Desktop hover reveals four corner affordances without layout shift. |
| Completion | Clicking the upper-left circle marks goal done and keeps the card visible with a check mark. |
| Achievement | Upper-right archive/achievement action removes done card from active planning and preserves history. |
| Goal card layout | One-line goal card keeps enough minimum height for controls and text. |
| Goal card drag | Lower-left six-dot handle/card remains draggable without competing with completion circle. |
| Goal card menu | Lower-right three-dot menu opens and remains clickable. |
| Dynamic rollover | Tomorrow becomes today at Beijing day boundary. |
| Pinned goals | Pinned or manually deferred goals do not roll unexpectedly. |
| Long-term goals | Lifetime/year/month goals can decompose into shorter action items. |
| Desktop split workspace | Goals and schedule are visible together without crowding core controls. |
| Goal to schedule drag | Dragging a goal into a time slot creates or links a schedule event. |
| Schedule to goal drag | Dragging a schedule item into goals creates or attaches an action item. |
| Completion sync | Completing a linked goal updates linked schedule/action cards. |
| Utility modules | Project tracking and utility entry points remain accessible but do not dominate core UX. |
| Telegram commands | Create, update, complete, and query use shared Life OS command contract. |
| Feishu commands | Same command set is supported through Feishu Bot. |
| Mobile voice | Common calendar and goal operations work without drag gestures. |
| Calendar Skill direct route | `/calendar` works without depending on Goal Skill internals. |
| Goal Skill direct route | `/goal` works without depending on Calendar Skill internals. |
| Shell composition | `/` can show Calendar and Goal together through link contracts. |
| Calendar UX | Google Calendar-style day/3-day/week/month grid remains scannable on web. |
| Morning Focus empty state | With no active today/tomorrow/this-week goals, Morning Focus hides. |
| Morning Focus ranking | With active goals across today, tomorrow, and this week, Morning Focus shows up to three ranked priorities. |
| Morning Focus refresh | Clicking the refresh/decision action reruns the resolver immediately. |
| Mobile navigation | Mobile keeps Goal Board and Schedule visible and hides the desktop Workspace tab. |

## Skill-Informed Evaluation Additions

- GStack-style product review: confirm Morning Focus strengthens the daily Life
  OS value loop and does not over-promote secondary modules.
- Superpowers-style test review: require explicit tests or manual repro steps
  for priority ranking, empty-state hiding, refresh behavior, and responsive
  navigation.
- Agent Skills-style engineering review: confirm the resolver has a stable
  contract and does not leak private component state across Calendar and Goal.

## Known Local Test Risk

Vitest may fail to start on macOS if the `rolldown` native binding is blocked by
system policy. That is an environment issue, not proof of application test
failure. Reinstall dependencies or fix local code signing before relying on the
test result.

## Production Deployment Checks

- GitHub Actions `Monorepo Health` should complete successfully for pushed
  commits.
- Vercel deployment metadata should show author `gilosbornhello` for production
  deployments in the current team.
- `POST https://osbornpa.com/api/life/links` without auth should return `401`,
  proving the deployed route exists and is protected.
- `https://osbornpa.com/clipper-safari/manifest.json` should return `200`.
