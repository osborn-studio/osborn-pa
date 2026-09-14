import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { build } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";

// Run from any cwd. Real React components/handlers in jsdom; synthetic parent,
// HTTP, clock, viewport, dialogs and drag events. No browser/layout/E2E claim.
process.env.TZ = 'Asia/Shanghai';
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const hiddenKey = "tidecal:goal-board-hidden-columns-v1";
const horizons = [
  ["inbox", "目标 Inbox"], ["today", "今日目标"], ["tomorrow", "明日目标"],
  ["this_week", "本周目标"], ["next_week", "下周目标"],
  ["this_month", "本月目标"], ["next_month", "下月目标"],
  ["this_year", "今年目标"], ["lifetime", "终身目标"],
];
const fixture = {
  id: "synthetic-blocked-goal", text: "合成目标：等待依赖", column: "today",
  done: false, status: "blocked", date: "2026-09-18", dueDate: "2026-09-20",
  source: "manual", archived: false, note: "Synthetic characterization fixture",
};
const bundle = await build({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import GoalBoard from './components/GoalBoard.jsx';
      import MonthCalendarView from './components/MonthCalendarView.jsx';
      const initial = Object.freeze({ ...${JSON.stringify(fixture)}, done: window.__done });
      const evidence = window.__legacy = { moves: [], other: [], openedDays: [] };
      function Harness() {
        const [goals, setGoals] = useState([initial]);
        evidence.goals = goals;
        const record = name => (...args) => evidence.other.push({ name, args });
        const move = (...args) => {
          evidence.moves.push(args);
          const [id, column] = args;
          // Simulated parent: apply ONLY the callback's column argument.
          // This is not TideCalendar.patchGoal or an API persistence test.
          setGoals(previous => previous.map(goal => goal.id === id
            ? Object.freeze({ ...goal, column }) : goal));
        };
        return <>
          <section id="board">
            <GoalBoard goals={goals} onMove={move}
              onToggle={record('toggle')} onStatus={record('status')}
              onDelete={record('delete')} onArchive={record('archive')}
              onAdd={record('add')} onRename={record('rename')}
              onToSchedule={record('schedule')} onCopyColumn={record('copyColumn')}
              onDeleteColumn={record('deleteColumn')} onMoveColumn={record('moveColumn')} />
          </section>
          <section id="month">
            <MonthCalendarView onOpenDay={date => evidence.openedDays.push(date)} />
          </section>
        </>;
      }
      const root = createRoot(document.getElementById('root'));
      window.__act = React.act;
      window.__mount = () => root.render(<Harness />);
      window.__unmount = () => root.unmount();
    `,
    resolveDir: webRoot, loader: "jsx",
  },
  bundle: true, write: false, format: "iife", jsx: "automatic",
  loader: { ".js": "jsx" },
  define: { "process.env.NODE_ENV": '"development"' },
});

// Convert evidence across the jsdom realm before strict deep comparison.
const plain = value => JSON.parse(JSON.stringify(value));
const all = (root, selector) => [...root.querySelectorAll(selector)];
function one(root, selector) {
  const matches = all(root, selector);
  assert.equal(matches.length, 1, `Expected one ${selector}`);
  return matches[0];
}
function button(root, name) {
  const matches = all(root, "button").filter(node =>
    (node.getAttribute("aria-label") || node.textContent.trim()) === name);
  assert.equal(matches.length, 1, `Expected one button: ${name}`);
  return matches[0];
}
let passed = 0;
const dragStyleWarning = "%s a style property during rerender (%s) when a conflicting property is set (%s) can lead to styling bugs. To avoid this, don't mix shorthand and non-shorthand properties for the same value; instead, replace the shorthand with separate values. Removing borderColor border";
async function scenario(name, run, { done = false, hidden = [], width = 2200, expectedConsoleErrors = [] } = {}) {
  const errors = [], consoleErrors = [], requests = [], channels = [];
  const console = new VirtualConsole();
  console.on("jsdomError", error => errors.push(error.message));
  console.on("error", (...args) => consoleErrors.push(args.join(" ")));
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "https://legacy-gui.invalid/", runScripts: "outside-only",
    pretendToBeVisual: true, virtualConsole: console,
    beforeParse(window) {
      // React.act needs MessageChannel, which jsdom does not supply.
      window.MessageChannel = class extends MessageChannel {
        constructor() { super(); channels.push(this); }
      };
      const RealDate = window.Date;
      window.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : ["2026-09-13T04:00:00Z"])); }
        static now() { return new RealDate("2026-09-13T04:00:00Z").getTime(); }
      };
      window.IS_REACT_ACT_ENVIRONMENT = true;
      window.__done = done;
      window.innerWidth = width;
      window.localStorage.setItem(hiddenKey, JSON.stringify(hidden));
      window.fetch = async (input, options) => {
        const url = new URL(input, window.location.href);
        if (url.origin !== window.location.origin || url.pathname !== "/api/notion-schedule"
          || (options?.method || "GET") !== "GET") {
          errors.push(`Unexpected fetch: ${input}`);
          throw new Error(`Unexpected fetch: ${input}`);
        }
        requests.push(Object.fromEntries(url.searchParams));
        return { ok: true, json: async () => [{ id: "synthetic-event", date: "2026-09-18",
          title: "合成日程", timeStart: "09:00", done: false }] };
      };
      window.confirm = window.prompt = () => { throw new Error("Unexpected dialog"); };
    },
  });
  const { window } = dom;
  try {
    window.eval(bundle.outputFiles[0].text);
    const act = async action => { await window.__act(action); };
    const click = async element => { await act(() => element.click()); };
    await act(window.__mount);
    await run({ window, document: window.document, act, click, requests });
    await act(window.__unmount);
    assert.deepEqual(errors, [], "No React/jsdom errors or unexpected requests");
    assert.deepEqual(consoleErrors, expectedConsoleErrors, "Only explicitly characterized legacy console warnings");
    globalThis.console.log(`PASS ${name}`);
    passed++;
  } finally {
    window.close();
    for (const channel of channels) { channel.port1.close(); channel.port2.close(); }
  }
}
const column = (document, id) => one(document, `[data-goal-column="${id}"]`);
function assertMoved({ window, document }, done, target) {
  const card = one(column(document, target), ".goal-card-shell");
  assert.equal(all(column(document, "today"), ".goal-card-shell").length, 0);
  one(card, '[title="截止日期 2026-09-20"]');
  button(card, done ? "取消完成" : "完成目标");
  assert.equal(card.classList.contains("goal-card-done"), done);
  assert.equal(card.textContent.includes("🚫 卡住了"), !done);
  assert.deepEqual(plain(window.__legacy.moves), [[fixture.id, target]], "onMove(id, column) only");
  assert.deepEqual(plain(window.__legacy.other), [], "No status/completion/scheduling callbacks");
  assert.deepEqual(plain(window.__legacy.goals), [{ ...fixture, done, column: target }]);
}

await scenario("PF02: nine rendered horizon columns and labels", async ({ document }) => {
  assert.deepEqual(all(document, "[data-goal-column]").map(node => node.dataset.goalColumn), horizons.map(([id]) => id));
  for (const [id, label] of horizons) {
    button(column(document, id), `${label} 更多看板操作`);
    assert.ok(all(column(document, id), "span").some(node => node.textContent === label));
  }
});

for (const done of [false, true]) {
  await scenario(`PF04/F08: drag handlers preserve blocked status, dates and done=${done}`, async env => {
    const { window, document, act } = env;
    const card = one(column(document, "today"), ".goal-card-shell");
    const data = new Map();
    const dataTransfer = { setData: (type, value) => data.set(type, value) };
    const dispatch = async (node, type) => act(() => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      node.dispatchEvent(event);
      if (type === "dragover") assert.equal(event.defaultPrevented, true, "Dragover must allow a native drop");
    });
    // Separate act calls let React commit dragId before the drop handler runs.
    await dispatch(card, "dragstart");
    assert.deepEqual(JSON.parse(data.get("application/x-osborn-goal")), {
      id: fixture.id, title: fixture.text, column: "today",
    });
    await dispatch(column(document, "next_week"), "dragover");
    await dispatch(column(document, "next_week"), "drop");
    assertMoved(env, done, "next_week");
  }, { done, expectedConsoleErrors: [dragStyleWarning] });
}

await scenario("PF04/F08: narrow viewport menu dispatches the same move contract", async env => {
  const { document, click } = env;
  await click(button(column(document, "today"), "更多目标操作"));
  await click(button(one(document, '[role="menu"]'), "下月"));
  assertMoved(env, false, "next_month");
}, { width: 390 });

await scenario("PF05: stored hidden columns cannot hide Inbox; restore survives remount", async ({ window, document, click, act }) => {
  assert.equal(all(document, "[data-goal-column]").length, 8);
  assert.equal(all(document, '[data-goal-column="tomorrow"]').length, 0);
  column(document, "inbox");
  assert.deepEqual(JSON.parse(window.localStorage.getItem(hiddenKey)), ["tomorrow"]);
  await click(button(document, "目标 Inbox 更多看板操作"));
  const deleteInbox = button(one(document, '[role="menu"]'), "删除看板");
  assert.equal(deleteInbox.disabled, true);
  await click(deleteInbox);
  column(document, "inbox");
  await click(button(document, "恢复 明日"));
  column(document, "tomorrow");
  assert.equal(all(document, "[data-goal-column]").length, 9);
  assert.deepEqual(JSON.parse(window.localStorage.getItem(hiddenKey)), []);
  assert.deepEqual(plain(window.__legacy.other), []);
  // Remount from the persisted view preference using a fresh bundle/root.
  await act(window.__unmount);
  window.eval(bundle.outputFiles[0].text);
  await window.__act(window.__mount);
  assert.equal(all(document, "[data-goal-column]").length, 9);
}, { hidden: ["inbox", "tomorrow", "unknown-column"] });

await scenario("PF05: empty-column hide requires both confirmations and can be restored", async ({ window, document, click }) => {
  const answers = [false, true, "wrong", true, "本周"];
  const dialogs = [];
  window.confirm = message => { dialogs.push(["confirm", message]); return answers.shift(); };
  window.prompt = message => { dialogs.push(["prompt", message]); return answers.shift(); };
  for (let attempt = 0; attempt < 3; attempt++) {
    await click(button(document, "本周目标 更多看板操作"));
    await click(button(one(document, '[role="menu"]'), "删除看板"));
    if (attempt < 2) {
      column(document, "this_week");
      assert.deepEqual(plain(window.__legacy.other), []);
    }
  }
  assert.equal(all(document, '[data-goal-column="this_week"]').length, 0);
  assert.deepEqual(plain(window.__legacy.other), [{ name: "deleteColumn", args: ["this_week"] }]);
  assert.deepEqual(dialogs.map(([type]) => type), ["confirm", "confirm", "prompt", "confirm", "prompt"]);
  assert.ok(dialogs[0][1].includes("空看板"));
  assert.deepEqual(answers, []);
  assert.deepEqual(JSON.parse(window.localStorage.getItem(hiddenKey)), ["this_week"]);
  await click(button(document, "恢复 本周"));
  column(document, "this_week");
  assert.deepEqual(JSON.parse(window.localStorage.getItem(hiddenKey)), []);
});

await scenario("PF06: Monday-first 42-cell month, exact date callbacks and navigation", async ({ window, document, click, requests }) => {
  const month = one(document, "#month");
  // The real day buttons have no title; navigation buttons have titles.
  const cells = () => all(month, "button:not([title])");
  const sequence = (start, count) => Array.from({ length: count }, (_, index) => start + index);
  const checkMonth = (label, start, end, expectedNumbers) => {
    assert.equal(one(month, "strong").textContent, label);
    assert.equal(cells().length, 42);
    assert.deepEqual(cells().map(node => Number(node.firstElementChild.textContent)), expectedNumbers);
    assert.deepEqual(requests.at(-1), { from: start, to: end });
  };
  // Explicit expected calendar dates, not the production month-range helper.
  checkMonth("2026年9月", "2026-08-31", "2026-10-11", [31, ...sequence(1, 30), ...sequence(1, 11)]);
  assert.deepEqual([...month.firstElementChild.children[1].children].map(node => node.textContent), ["一", "二", "三", "四", "五", "六", "日"]);
  assert.ok(cells()[18].textContent.includes("09:00 合成日程"));
  for (const index of [0, 18, 41]) await click(cells()[index]);
  assert.deepEqual(plain(window.__legacy.openedDays), ["2026-08-31", "2026-09-18", "2026-10-11"]);
  await click(one(month, '[title="下个月"]'));
  checkMonth("2026年10月", "2026-09-28", "2026-11-08", [...sequence(28, 3), ...sequence(1, 31), ...sequence(1, 8)]);
  await click(cells()[3]);
  assert.equal(window.__legacy.openedDays.at(-1), "2026-10-01");
  await click(one(month, '[title="本月"]'));
  checkMonth("2026年9月", "2026-08-31", "2026-10-11", [31, ...sequence(1, 30), ...sequence(1, 11)]);
  await click(one(month, '[title="上个月"]'));
  checkMonth("2026年8月", "2026-07-27", "2026-09-06", [...sequence(27, 5), ...sequence(1, 31), ...sequence(1, 6)]);
  await click(cells()[5]);
  assert.equal(window.__legacy.openedDays.at(-1), "2026-08-01");
  assert.equal(requests.length, 4);
});

globalThis.console.log(JSON.stringify({ passed: true, scenarios: passed,
  evidence: "Real React components in jsdom; synthetic DOM drag, parent callbacks, clock and HTTP; not browser/production E2E" }));
