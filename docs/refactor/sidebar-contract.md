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

`ResizeObserver` reads the root's content-box width, not the viewport. Before its
first measurement, the shell uses mobile mode. Main overflow scrolls locally;
there is no forced mobile minimum width. Bottom navigation occupies a separate
grid row, includes safe-area padding, and cannot overlay main's last action.
Caller-supplied fixed-position overlays remain the caller's responsibility.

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
  preference, visually clamped by the current container.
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
  last 180ms, with no transition during dragging or under reduced motion.

## Focused verification

From the repository root, the parent verifier runs:

```sh
cd apps/web
../../node_modules/.bin/vitest run __tests__/sidebar-layout.test.js && node scripts/test-sidebar-ui.mjs
```

Vitest covers width boundaries, fractional/invalid measurements, the desktop
content budget, independent preferences, corrupt storage parsing, gap snapping
and keyboard bounds. The browser script embeds its JSX fixture and bundles the
actual component/CSS using installed esbuild. It serves only in-memory fixture
assets on `127.0.0.1` at an ephemeral port, launches installed Playwright Chromium
and blocks all requests outside the fixture assets. No Next server or external
services are involved. No jsdom fallback or skipped-browser success is provided.

Browser assertions cover 320/390/700/701/768/863/864/1024/1440, narrow containers
inside a 1440px viewport, ARIA visibility/values, state/focus/DOM identity,
overflow, keyboard/toggle/reset, real mouse dragging far beyond the handle,
end-only persistence, remount/reload, cancellation, storage failures and reduced
motion. Real capture is required. Escape uses real keyboard input; native lost
capture releases actual capture; browser blur must be trusted when another page
takes focus. Synthetic pointercancel/lostcapture/blur and foreign-pointer checks
are separately labeled and do not claim physical touch/OS coverage.

Screenshots at 390/864/1440 go to a temporary directory, reported on success.
Optional `RESIZABLE_SHELL_ARTIFACT_DIR` selects the artifact directory;
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` selects an existing Chromium executable.
Limits: Chromium desktop automation only; safe-area CSS is checked with desktop
inset=0, without a physical notched device. Native touch/pen and OS-generated
pointercancel are not verified by synthetic event dispatch.

Local execution in the isolated coding sandbox: Vitest passes; esbuild bundles
successfully; the HTTP listener fails with `listen EPERM 127.0.0.1` before browser
launch. Browser assertions therefore still require the parent verifier outside
the nested sandbox. This is a blocked browser run, not a browser pass.

The implementation is confined to these six files:

1. `apps/web/components/shell/ResizableShell.jsx`
2. `apps/web/components/shell/sidebar-layout.js`
3. `apps/web/components/shell/shell.css`
4. `apps/web/__tests__/sidebar-layout.test.js`
5. `apps/web/scripts/test-sidebar-ui.mjs`
6. `docs/refactor/sidebar-contract.md`
