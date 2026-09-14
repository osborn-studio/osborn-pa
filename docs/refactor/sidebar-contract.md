# R05.01: independent ResizableShell

Implements plan §3.2 as an opt-in JSX/JS component. No production layout imports
it. Existing pages, components, routes, auth, APIs, dependencies and default
behavior are unchanged. Commit creation belongs to the parent osstack process.

## Composition and ownership

```jsx
import ResizableShell from './components/shell/ResizableShell.jsx';

<ResizableShell
  sidebar={({ collapsed, width }) => (
    <YourSidebar collapsed={collapsed} width={width} />
  )}
  mobileNavigation={<YourMobileNavigation />}
>
  <YourExistingContent />
</ResizableShell>
```

`sidebar` accepts a React node or a render function receiving `{ collapsed,
width }`. `mobileNavigation` and `children` accept React nodes. The caller owns
real destinations, accessible icon labels and business state. The shell creates
no links, providers, data requests or business persistence. The render function
should return a stable component type; do not use width as a child key.

The parent supplies available width and a bounded height (for example, a flex
region with `min-height: 0`). The root fills that region. The same `<main>` and
the same children position exist in every mode; there are no breakpoint branches
or keys around children. Input state and focus survive layout changes. An explicit
caller unmount/key change still has normal React semantics.

The server cannot know the actual container width or read browser `localStorage`.
SSR and the initial hydration render therefore use explicit `data-mode="unmeasured"`:
CSS and `hidden` hide all shell navigation, including the mobile bottom bar, while
the same main and children remain readable at full available width. With delayed
or absent hydration, navigation stays hidden. This does not promise a shift-free
server paint: main's available width can change when hydration reveals navigation.
No viewport guess or fictional server container measurement is used.

On the client, `useLayoutEffect` reads storage and synchronously measures the
root's content-box width before client paint. Computed CSS width (adjusted for
border-box padding/borders) preserves fractional container sizes; `ResizeObserver`
then tracks that same content box, not the viewport. Transitions remain disabled
through the initial measured paint opportunity and enable after two animation
frames. Effect-local cleanup cancels either pending frame and ignores stale
observer callbacks, including StrictMode's setup/cleanup replay. Readiness changes
do not replace or re-key main or children.

Main overflow scrolls locally; there is no forced mobile minimum width. Bottom
navigation occupies a separate grid row, includes safe-area padding, and cannot
overlay main's last action. Caller-supplied fixed-position overlays remain the
caller's responsibility.

## Width and preference policy

| Actual container W | Presentation |
| --- | --- |
| W ≤ 700 | Sidebar/separator hidden visually and from accessibility; bottom navigation visible |
| 700 < W < 864 | Automatic 56px icon rail; resize/toggle disabled |
| W ≥ 864 | User-collapsed 56px, otherwise clamp preferred width to 144…min(240, W−720) |

The default expanded preference is 160px, rendering at 144px for W=864.
Expanded widths leave at least 720px of main content at the settled layout.
The 8px separator overlays the boundary and consumes no grid width.
Transient caps and automatic collapse never overwrite either stored preference.

Only `osborn.layout.resizable-shell.v1` is read/written, with the schema
`{ "collapsed": false, "expandedWidth": 160 }`. It is account-neutral and
contains no account identifier, route or content. Reads validate types, bound
finite widths to 144…240 and discard unrelated fields. Missing/corrupt values
use defaults; getter/read/write exceptions leave controls usable in memory.
Defaults and automatic measurements are not persisted. There is no cross-tab
preference synchronization in this component.

## Interaction contract

- Named, vertical `separator` with min/max/current/text ARIA values. It is
  keyboard-focusable only where resizing is available. The explicit toggle is
  44×44px and exposes its controlled sidebar and expanded state.
- Left/right arrows move 8px within the expanded range. Left at minimum collapses;
  right from collapsed enters the 144px minimum (56…144 is an unavailable gap).
  Home collapses, End expands to the current maximum, Enter toggles while
  preserving the preferred expanded width. Double-click restores the 160px
  preference, visually clamped by the current container. Keyboard no-ops retain
  preference identity and do not write storage: repeated Home/Left while collapsed,
  Right at the current maximum, End at an already-preferred maximum, and reset at
  the default. In particular, Right at W=864 retains a preferred 232px even though
  only 144px fits. End explicitly chooses and persists 144px in that same situation.
- When a width change will disable or hide the focused separator or toggle, focus
  moves to the existing main with `preventScroll: true` before disabling/hiding the
  control. Main has `tabIndex=-1` for this fallback, without entering the Tab order.
  Focus in a business input is left alone.
- Dragging accepts only a primary pointer with button 0, tracks one pointer ID,
  and captures it so movement outside the handle continues. The unavailable
  56…144 gap snaps at its midpoint, 100px. Foreign pointers and right-clicks
  cannot replace or end an active drag.
- Pointer-up applies the final coordinate and persists once. Pointer movement
  never persists. A click or a drag returning exactly to its start retains the
  original preference, including a temporarily capped width.
- Escape, pointercancel, lost capture and window blur restore the exact drag-start
  preference and release capture without storage writes. Any container width
  change also cancels, including breakpoint and desktop cap changes. Unmount
  disconnects the observer/listeners and releases capture without saving.
- CSS uses JARVIS tokens: background `#080c12`, panel `#0d1420`, raised panel
  `#111a2b`, primary `#4ecdc4`, judgment `#e8a87c`, text `#e0e6ed`. Selectors are
  prefixed `r05-shell`; no global element rules are added. Layout/handle transitions
  last 180ms, with no transition before initial measured paint, during dragging,
  or under reduced motion. The requested separator hit zone remains exactly 8px.

## Focused verification

From the repository root, the parent verifier runs:

```sh
cd apps/web
../../node_modules/.bin/vitest run __tests__/sidebar-layout.test.js
RESIZABLE_SHELL_HEADED=1 node scripts/test-sidebar-ui.mjs
```

Vitest covers width boundaries, fractional/invalid measurements, the desktop
content budget, independent preferences, corrupt storage parsing, gap snapping
and keyboard bounds/no-op identity (28 tests, preserving the original 26). The
browser script embeds its JSX fixture and bundles the
actual component/CSS using installed esbuild. It serves only in-memory fixture
assets on `127.0.0.1` at an ephemeral port, launches installed Playwright Chromium
and blocks all requests outside the fixture assets. No Next server or external
services are involved. No jsdom fallback or skipped-browser success is provided.

The original seven browser groups remain, with two additional readiness/focus
and persistence groups. Readiness checks server-render the actual component,
inspect deferred unhydrated markup, then hydrate the same tree. Client commit and
animation-frame probes check stored/capped/collapsed geometry, fractional width,
mobile/icon modes in a desktop viewport, storage rejection, and transition gating.
StrictMode probes require cancellation on unmount both before the first frame and
between the two frames. DOM identity and focused SSR input survive hydration.
These probes inspect frame-boundary layout; they do not claim physical display
scanout measurement. Keyboard focus tests use Shift+Tab to reach separator/toggle,
then change container width and verify main focus, retained scroll, and preservation
of an independently focused business input. Persistence checks count actual writes.

Existing browser assertions cover 320/390/700/701/768/863/864/1024/1440, narrow containers
inside a 1440px viewport, ARIA visibility/values, state/focus/DOM identity,
overflow, keyboard/toggle/reset, real mouse dragging far beyond the handle,
end-only persistence, remount/reload, cancellation, storage failures and reduced
motion. Real capture is required. Escape uses real keyboard input; native lost
capture releases actual capture; browser blur must be trusted when another page
takes focus. This native blur assertion requires headed mode
(`RESIZABLE_SHELL_HEADED=1`); it remains mandatory, and a headless run must not be
reported as passing all groups. Synthetic pointercancel/lostcapture/blur and foreign-pointer checks
are separately labeled and do not claim physical touch/OS coverage.

Screenshots at 390/864/1440 go to a temporary directory, reported on success.
Optional `RESIZABLE_SHELL_ARTIFACT_DIR` selects the artifact directory;
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` selects an existing Chromium executable.
Limits: Chromium desktop automation only; safe-area CSS is checked with desktop
inset=0, without a physical notched device. Native touch/pen and OS-generated
pointercancel are not verified by synthetic event dispatch.

Prior verification, before this fix: the parent osstack verifier reported
Chromium 149 passing all seven existing groups in headed mode, including trusted
native blur. That result belongs to the pre-fix revision.

New builder verification (2026-09-13, this isolated worktree): all 28 Vitest tests
pass. Both client and server esbuild bundles succeed, and actual server-rendered
markup assertions pass. Running `RESIZABLE_SHELL_HEADED=1 node
apps/web/scripts/test-sidebar-ui.mjs` then fails at the HTTP listener with
`listen EPERM 127.0.0.1`, before browser launch. This is a builder sandbox limitation,
not a browser regression or pass. This limitation applied to the coding child; the parent verification below supersedes the pending browser status.

The implementation is confined to these six files:

1. `apps/web/components/shell/ResizableShell.jsx`
2. `apps/web/components/shell/sidebar-layout.js`
3. `apps/web/components/shell/shell.css`
4. `apps/web/__tests__/sidebar-layout.test.js`
5. `apps/web/scripts/test-sidebar-ui.mjs`
6. `docs/refactor/sidebar-contract.md`


Parent verifier closeout — 2026-09-14 06:28 UTC (2026-09-13 local):
The osstack parent verifier, outside the coding child sandbox, passed all 28
pure Vitest checks and all nine headed Chromium 149.0.7827.55 browser groups
on code revision 95ad8eef28a8ad4ce8d3c945612eb9f3b4293366. This includes first
paint/SSR readiness, StrictMode cleanup, real pointer capture and trusted browser
blur. Evidence: research/refactor-execution-2026-09-13/evidence/R05-paint-browser.log
and R05-paint-LOOP-STATE.json in the original Osborn-PA research workspace.
The Fable 5.1 closure review found no blocking code defect and required this
evidence correction. Physical touch/notched-device and integrated application
acceptance remain separate gates. This closeout changes documentation only.
