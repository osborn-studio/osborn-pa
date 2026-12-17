Coordinator review of WEB-P2-001, round 2. The implementation and module are accepted as is. One test gap remains:

Astra R1 requires the abnormal-request case "simulate timeout AND service error → retryable, explicit state".
`__tests__/today-schedule-state.test.jsx` only covers HTTP 500/503 responses; no case has `fetch` itself reject.

Fix (edit ONLY `apps/web/__tests__/today-schedule-state.test.jsx`; do not touch the component, module, catalogs or
any other file; no git commands):

1. Add one jsdom case in which the v2 `state` request rejects with a network error
   (`new TypeError('Failed to fetch')`) and the v1 `/api/life-horizon/daily-decision` request rejects with a timeout
   (`new DOMException('The operation timed out.', 'TimeoutError')` or an Error whose message contains `timeout`).
   Assert: the error banner shows `简报生成失败` and no `展示上次成功结果`; a `重试` button is present; the schedule
   line is `暂无可用日程信息。` (no digits); the schedule section still has `a[href="/workspace"]`; then make the next
   requests succeed with a v2 payload and click `重试`, and assert the new schedule line renders and the banner is gone.
2. Keep the existing afterEach URL allowlist check working for the rejected calls (the URLs are still recorded).
3. Run `npx vitest run __tests__/today-schedule-summary.test.js __tests__/today-schedule-state.test.jsx` (use
   `~/.local/bin/ssd-run env TMPDIR="$PWD/node_modules/.vite-temp"` as before) and report the counts.

Final message: the added test name and the green run totals.
