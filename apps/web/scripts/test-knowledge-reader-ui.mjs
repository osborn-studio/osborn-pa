import { build } from "esbuild";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { mkdtemp, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

// Real production components + synthetic HTTP fixtures. This deliberately
// does not claim to test production login, Supabase REST, or capture channels.
const output = resolve(
  process.env.KNOWLEDGE_UI_EVIDENCE ||
    "docs/knowledge-implementation/evidence/reader-ui",
);
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "osborn-reader-ui-"));
const component = resolve(
  "apps/web/components/knowledge/reader/ReaderWorkspace.jsx",
);
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import ${JSON.stringify(resolve("apps/web/app/globals.css"))};import ReaderWorkspace from ${JSON.stringify(component)};createRoot(document.getElementById('root')).render(<ReaderWorkspace/>);`,
    resolveDir: process.cwd(),
    loader: "jsx",
  },
  bundle: true,
  jsx: "automatic",
  outfile: join(temp, "app.js"),
  define: { "process.env.NODE_ENV": '"production"' },
});
// Keep synthetic records and the browser on the same explicit calendar clock.
// The UTC instant intentionally falls on different dates in LA and Shanghai.
const fixtureNow = new Date("2026-09-14T05:30:00Z");
const timezoneId = process.env.KNOWLEDGE_UI_TIMEZONE || "America/Los_Angeles";
const fixtureDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: timezoneId, year: "numeric", month: "2-digit", day: "2-digit",
}).format(fixtureNow);
const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const makeRecord = (id, title) => ({
  item: {
    id,
    title,
    title_norm: title,
    channel: "浏览器收藏",
    url_norm: "https://example.com/reading",
    current_revision_id: id,
  },
  revision: {
    id,
    extraction_state: "complete",
    body_text:
      "**证据链** 与 [原始证据](https://example.com/evidence)\n\n[禁止脚本](javascript:alert%281%29)\n\n| 判断 | 依据 |\n| --- | --- |\n| 值得精读 | 有原始证据 |\n\n> 保留原文中的不确定性。\n\n![图例](https://example.com/figure.png)\n\n# 注意力应该花在哪里\n\n这是一段用于组件验收的合成文章。收藏可以帮助我们保留上下文，但真正重要的是：把注意力留给那些值得深入理解的内容。\n\n## 从保存走向判断\n\n好的阅读体验应保留原文、评分依据和个人判断之间的区别。规则分只统计结构信号，不保证事实为真。\n\n- 我可以给文章 0 分。\n- 我可以不打分就明确读完。\n- 重复提交不应覆盖另一处的修改。\n\n<script>window.__sourceExecuted=true</script>\n\n" +
      "读完一篇文章之后，我们会获得新的背景知识，也会发现尚未解决的问题。\n\n".repeat(
        6,
      ),
  },
  reader: null,
  values: [],
  score: {
    applicability: "applicable",
    current_valid: true,
    level: "S",
    score: 90,
    max_score: 110,
    details: {
      depth: { score: 30, max: 30, chars: 8000 },
      data_indicators: { score: 10, max: 10, count: 12 },
      domain_terms: { score: 8, max: 8, count: 5, matched: ["AI", "Agent"] },
      citations: { score: 7, max: 7, tier: "tier1" },
      headings: { score: 10, max: 10, count: 5 },
      lists: { score: 8, max: 8, count: 6 },
      conclusion: { score: 7, max: 7, matched: true },
      research_value: {
        score: 10,
        max: 30,
        tiers: { primary: { hit: true, score: 10 } },
      },
    },
  },
  legacy_body: null,
});
let readGetCount = 0;
let readPolicy;
let records,
  requests,
  conflictNext = false,
  failAfterSave = false,
  malformedAfterSave = false;
const reset = () => {
  readPolicy = {
    version: 1,
    rule_min: 80,
    value_min: 75,
    allow_personal_override: false,
  };
  records = {
    [first]: makeRecord(first, "把好内容，读成自己的判断"),
    [second]: makeRecord(second, "第二篇资料：保持独立的阅读状态"),
  };
  requests = [];
  conflictNext = false;
  failAfterSave = false;
};
reset();
const replay = new Map();
let holdGet = false,
  holdReading = false;
const heldGets = [],
  heldReadings = [];
async function waitHeld(queue) {
  for (let i = 0; i < 100 && !queue.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(queue.length, "expected held HTTP response");
}
const server = createServer(async (req, res) => {
  const send = (status, data) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js" || url.pathname === "/app.css") {
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith(".css") ? "text/css" : "text/javascript",
    );
    res.end(await readFile(join(temp, url.pathname.slice(1))));
    return;
  }
  if (url.pathname === "/api/knowledge/read-policy") {
    if (req.method === "GET") {
      send(200, readPolicy);
      return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    requests.push({ kind: "policy", ...body });
    if (replay.has(body.event_uuid)) {
      send(200, replay.get(body.event_uuid));
      return;
    }
    if (body.expected_version !== readPolicy.version) {
      send(409, { error: { code: "VERSION_CONFLICT" } });
      return;
    }
    readPolicy = {
      version: readPolicy.version + 1,
      rule_min: body.rule_min,
      value_min: body.value_min,
      allow_personal_override: body.allow_personal_override,
    };
    replay.set(body.event_uuid, readPolicy);
    send(200, readPolicy);
    return;
  }
  if (url.pathname === "/api/knowledge/reading-queue") {
    const result = {
      policy: readPolicy,
      automatic: [],
      priority: [],
      scanned_count: Object.keys(records).length,
      has_more: false,
      next_cursor: null,
    };
    for (const r of Object.values(records)) {
      const v = r.values.find((v) => v.phase === "after_read")?.value;
      if (
        r.reader?.completed_at ||
        r.score.current_valid !== true ||
        (v != null && v < readPolicy.value_min)
      )
        continue;
      const bucket =
        r.score.score >= readPolicy.rule_min
          ? "automatic"
          : readPolicy.allow_personal_override &&
              v != null &&
              v >= readPolicy.value_min
            ? "priority"
            : null;
      if (bucket)
        result[bucket].push({
          item: r.item,
          revision_id: r.revision.id,
          rule_score: r.score,
          after_read_value: v ?? null,
        });
    }
    send(200, result);
    return;
  }
  if (url.pathname === "/api/knowledge/activity") {
    send(200, {
      days: [{ local_date: fixtureDate, count: 1 }],
    });
    return;
  }
  if (url.pathname === "/api/knowledge/items") {
    send(200, {
      items: Object.values(records).map((r) => r.item),
      next_cursor: null,
    });
    return;
  }
  const match = url.pathname.match(
    /^\/api\/knowledge\/items\/([^/]+)(?:\/(value|reading))?$/,
  );
  if (match) {
    const record = records[match[1]];
    if (!record) {
      send(404, { error: { code: "NOT_FOUND" } });
      return;
    }
    if (req.method === "GET") {
      readGetCount++;
      if (holdGet) {
        holdGet = false;
        const snapshot = structuredClone(record);
        heldGets.push(() => send(200, snapshot));
        return;
      }
      send(200, record);
      return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    requests.push({ kind: match[2], ...body });
    if (replay.has(body.event_uuid)) {
      send(200, replay.get(body.event_uuid));
      return;
    }
    if (conflictNext) {
      conflictNext = false;
      if (match[2] === "reading")
        record.reader = {
          completed_at: "2026-09-13T00:00:00Z",
          row_version: 1,
        };
      else record.values = [{ phase: "after_read", value: 80, row_version: 1 }];
      send(409, { error: { code: "VERSION_CONFLICT", current_version: 1 } });
      return;
    }
    let result;
    if (match[2] === "value") {
      result = {
        phase: "after_read",
        value: body.value,
        row_version: body.expected_version + 1,
      };
      record.values = [result];
    } else {
      result = {
        completed_at:
          body.action === "complete" ? "2026-09-13T00:00:00Z" : null,
        row_version: body.expected_version + 1,
      };
      record.reader = result;
    }
    replay.set(body.event_uuid, result);
    if (match[2] === "reading" && holdReading) {
      holdReading = false;
      heldReadings.push(() => send(200, result));
      return;
    }
    if (malformedAfterSave) {
      malformedAfterSave = false;
      send(200, null);
      return;
    }
    if (failAfterSave) {
      failAfterSave = false;
      send(503, { error: { code: "TEMPORARILY_UNAVAILABLE" } });
      return;
    }
    send(200, result);
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(
    '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div style="background:#e6ebdf;color:#234338;padding:6px;text-align:center;font:12px sans-serif">组件验收 · 合成数据 · 非生产账户</div><div id="root"></div><script src="/app.js"></script></body></html>',
  );
});
await new Promise((resolveListen) =>
  server.listen(0, "127.0.0.1", resolveListen),
);
const address = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const errors = [];
const checks = [];
try {
  const page = await browser.newPage({ timezoneId });
  await page.clock.setFixedTime(fixtureNow);
  page.on("pageerror", (error) => errors.push(error.message));
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(address);
    await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).waitFor();
    await page.screenshot({path:join(output, `collection-${width}.png`),fullPage:true});
    await page.locator("summary").filter({hasText:"阅读门槛"}).click();
    await page.getByLabel("规则分至少",{exact:true}).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,`collection/policy overflow at ${width}`);
    await page.screenshot({path:join(output, `policy-${width}.png`),fullPage:true});
    await page.locator("summary").filter({hasText:"阅读门槛"}).click();
    checks.push(`${width}px: collection, heatmap and policy controls fit viewport`);
    await page
      .getByRole("button", { name: /把好内容，读成自己的判断/ })
      .click();
    await page
      .getByRole("heading", { name: "把好内容，读成自己的判断" })
      .waitFor();
    await page.getByLabel("我的价值分 · 0～100").fill("0");
    await page.getByRole("button", { name: "保存评分", exact: true }).click();
    await page.getByText("价值分已保存。", { exact: true }).waitFor();
    await page.getByRole("button", { name: "我已读完", exact: true }).click();
    await page.getByRole("button", { name: "撤销读完", exact: true }).waitFor();
    assert.equal(records[first].values[0].value, 0);
    assert.equal(
      await page.evaluate(() => Boolean(window.__sourceExecuted)),
      false,
    );
    const dimensions = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }));
    assert.ok(
      dimensions.document <= dimensions.viewport,
      `horizontal overflow at ${width}: ${JSON.stringify(dimensions)}`,
    );
    await page
      .getByRole("heading", { name: "我的资料库", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(output, `reader-${width}.png`),
      fullPage: true,
    });
    checks.push(
      `${width}px: zero value, explicit completion, escaped source, no overflow`,
    );
    reset();
    replay.clear();
  }
  await page.goto(address);
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  await page.getByLabel("我的价值分 · 0～100").fill("50");
  conflictNext = true;
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  records[first].revision.id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  records[first].item.current_revision_id = records[first].revision.id;
  await page
    .getByRole("button", { name: "读取最新状态，保留我的草稿" })
    .click();
  await page
    .getByText("已读取最新状态。检查后可再次保存当前草稿。", { exact: true })
    .waitFor();
  assert.equal(await page.getByLabel("我的价值分 · 0～100").inputValue(), "50");
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page.getByText("价值分已保存。", { exact: true }).waitFor();
  assert.equal(records[first].values[0].value, 50);
  assert.equal(requests.at(-1).based_on_revision_id, first);
  await page.getByText("正文已更新。当前评分草稿仍基于打开时的旧版原文；保存时会保留这个版本来源。", {exact:true}).waitFor();
  checks.push("conflict refresh preserves draft, frozen revision provenance and explicit retry");
  await page.getByLabel("我的价值分 · 0～100").fill("75");
  failAfterSave = true;
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page
    .getByText("保存未确认，请重试。草稿已保留。", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page.getByText("价值分已保存。", { exact: true }).waitFor();
  assert.equal(requests.at(-1).event_uuid, requests.at(-2).event_uuid);
  checks.push("ambiguous save response retries frozen event UUID");
  malformedAfterSave = true;
  await page.getByLabel("我的价值分 · 0～100").fill("25");
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page
    .getByText("保存未确认，请重试。草稿已保留。", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page.getByText("价值分已保存。", { exact: true }).waitFor();
  assert.equal(requests.at(-1).event_uuid, requests.at(-2).event_uuid);
  checks.push("malformed success response preserves frozen event for retry");
  await page.getByRole("button", { name: "← 返回列表" }).click();
  await page.getByRole("button", { name: /第二篇资料/ }).click();
  await page
    .getByRole("heading", { name: "第二篇资料：保持独立的阅读状态" })
    .waitFor();
  assert.equal(await page.getByLabel("我的价值分 · 0～100").inputValue(), "");
  checks.push("another item starts unrated");
  await page.getByRole("button", { name: "← 返回列表" }).click();
  const date = fixtureDate;
  assert.equal(await page.evaluate(() => new Intl.DateTimeFormat("en-CA", {year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())), fixtureDate);
  await page.getByLabel("按日期查看", { exact: false }).selectOption(date);
  await page.getByRole("heading", { name: date + " 的收藏" }).waitFor();
  assert.ok(page.url().includes("date=" + date));
  checks.push("heatmap date selector updates collection scope and URL");
  await page.getByRole("button", { name: "查看全部日期" }).click();
  const heat = page.getByRole("button", {
    name: new RegExp(date + "，首次收藏"),
  });
  await heat.focus();
  await page.keyboard.press("ArrowUp");
  assert.notEqual(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    date + "，首次收藏 1 篇",
  );
  checks.push("heatmap arrow-key navigation");
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  assert.equal(
    await page
      .getByRole("link", { name: "原始证据", exact: true })
      .getAttribute("href"),
    "https://example.com/evidence",
  );
  assert.equal(
    await page.getByRole("link", { name: "禁止脚本", exact: true }).count(),
    0,
  );
  assert.equal(
    await page.locator("article strong").first().textContent(),
    "证据链",
  );
  assert.equal(await page.getByRole("table").count(), 1);
  assert.equal(
    await page.getByRole("button", { name: "显示图片：图例" }).count(),
    1,
  );
  assert.equal(await page.locator("article img").count(), 0);
  checks.push(
    "rich Markdown renders tables/links/quotes; unsafe links blocked and remote images opt in",
  );
  await page.locator("summary").filter({ hasText: "规则 S" }).click();
  await page.getByRole("meter", { name: "内容篇幅", exact: true }).waitFor();
  assert.equal(await page.getByRole("meter").count(), 8);
  assert.equal(await page.locator("details pre").count(), 0);
  checks.push(
    "score explanation uses eight readable dimensions rather than raw implementation JSON",
  );
  reset();
  replay.clear();
  await page.goto(address+"?view=collection");
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  holdReading = true;
  await page.getByRole("button", { name: "我已读完", exact: true }).click();
  await waitHeld(heldReadings);
  await page.getByRole("button", { name: "← 返回列表" }).click();
  holdGet = true;
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  await waitHeld(heldGets);
  heldReadings.shift()();
  await page.getByText("正在打开原文…", { exact: true }).waitFor();
  heldGets.shift()();
  await page
    .getByRole("heading", { name: "把好内容，读成自己的判断" })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "撤销读完", exact: true }).count(),
    1,
  );
  for (const width of [390,1440]) {
    reset(); replay.clear();
    records[first].score={...records[first].score,current_valid:false,coverage_current:true,scoring_state:"complete",quality_basis:"available_text",language_coverage:"unvalidated",category_match:"default"};
    await page.setViewportSize({width,height:900});
    await page.goto(address + "?view=collection");
    await page.getByRole("button",{name:/把好内容，读成自己的判断/}).click();
    await page.locator("summary").filter({hasText:"规则 S · 90/110"}).click();
    await page.getByText("当前语言未经词表验证。",{exact:true}).waitFor();
    await page.getByText("使用默认财经领域规则。",{exact:true}).waitFor();
    assert.equal(await page.getByRole("meter").count(),8);
    await page.screenshot({path:join(output,`coverage-${width}.png`),fullPage:true});
    records[first].score={current_valid:false,coverage_current:true,scoring_state:"waiting_body",score:null};
    await page.reload();
    await page.locator("summary").filter({hasText:"规则 待获取正文"}).waitFor();
    assert.equal(await page.locator("summary").filter({hasText:"0/110"}).count(),0);
    checks.push(`coverage limitations and missing-body distinction at ${width}px`);
  }
  assert.deepEqual(errors, []);
  checks.push(
    "late reading response cannot corrupt reopened item during loading",
  );
  reset();
  replay.clear();
  await page.goto(address);
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  await page.getByLabel("我的价值分 · 0～100").fill("50");
  conflictNext = true;
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  holdGet = true;
  await page
    .getByRole("button", { name: "读取最新状态，保留我的草稿" })
    .click();
  await waitHeld(heldGets);
  await page.getByRole("button", { name: "我已读完", exact: true }).click();
  await page.getByRole("button", { name: "撤销读完", exact: true }).waitFor();
  heldGets.shift()();
  await page
    .getByText("暂时无法读取最新状态，请重试。", { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "撤销读完", exact: true }).count(),
    1,
  );
  checks.push("older refresh cannot overwrite a completed reading mutation");
  reset();
  replay.clear();
  await page.goto(address);
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  conflictNext = true;
  await page.getByRole("button", { name: "我已读完", exact: true }).click();
  await page.getByRole("button", { name: "读取最新阅读状态" }).waitFor();
  const beforeRefresh = readGetCount;
  holdGet = true;
  await page
    .getByRole("button", { name: "读取最新阅读状态" })
    .evaluate((button) => {
      button.click();
      button.click();
    });
  await waitHeld(heldGets);
  assert.equal(readGetCount, beforeRefresh + 1);
  heldGets.shift()();
  await page.getByRole("button", { name: "撤销读完", exact: true }).waitFor();
  await page.getByText("状态已更新，请重新选择。", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("读取失败，请重试。", { exact: true }).count(),
    0,
  );
  assert.equal(await page.getByLabel("我的价值分 · 0～100").inputValue(), "");
  checks.push(
    "reading conflict refresh is single-flight and preserves an unrated value",
  );
  reset();
  replay.clear();
  records[second].score.score = 20;
  records[second].score.level = "C";
  await page.goto(address);
  await page.getByRole("heading", { name: "达标精读", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: /第二篇资料/ }).count(),
    0,
  );
  await page.getByLabel("资料范围", { exact: true }).selectOption("collection");
  await page.getByRole("button", { name: /第二篇资料/ }).waitFor();
  await page.getByLabel("资料范围", { exact: true }).selectOption("automatic");
  await page.locator("summary").filter({ hasText: "阅读门槛" }).click();
  await page.getByLabel("规则分至少", { exact: true }).fill("100");
  await page
    .getByRole("button", { name: "保存并启用新门槛", exact: true })
    .click();
  await page
    .getByText("新门槛已启用。历史评分保持不变。", { exact: true })
    .waitFor();
  await page
    .getByRole("heading", { name: "目前没有达标文章", exact: true })
    .waitFor();
  assert.equal(readPolicy.rule_min, 100);
  assert.equal(readPolicy.version, 2);
  checks.push(
    "default qualified queue hides low scores; explicit versioned policy never relaxes an empty queue",
  );
  reset();
  replay.clear();
  await page.goto(address + "?view=collection");
  await page.getByRole("button", { name: /把好内容，读成自己的判断/ }).click();
  await page.getByLabel("我的价值分 · 0～100").fill("70");
  await page.evaluate(() => Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true }));
  await page.getByRole("button", { name: "保存评分", exact: true }).click();
  await page.getByText("保存未确认，请重试。草稿已保留。", { exact: true }).waitFor({timeout:3000});
  assert.equal(await page.getByRole("button", { name: "保存评分", exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "我已读完", exact: true }).click();
  await page.getByText("保存未确认，请重试。", { exact: true }).waitFor({timeout:3000});
  assert.equal(await page.getByRole("button", { name: "我已读完", exact: true }).isEnabled(), true);
  await page.locator("summary").filter({ hasText: "阅读门槛" }).click();
  await page.getByLabel("规则分至少", { exact: true }).fill("85");
  await page.getByRole("button", { name: "保存并启用新门槛", exact: true }).click();
  await page.getByText("保存未确认，请重试。草稿已保留。", { exact: true }).nth(0).waitFor();
  assert.equal(await page.getByRole("button", { name: "保存并启用新门槛", exact: true }).isEnabled(), true);
  assert.equal(requests.length, 0);
  checks.push("missing secure UUID never locks mutation controls or submits an unstable event");
  reset();
  replay.clear();
  await page.goto(address + "?item=..%2Factivity");
  await page.getByRole("heading", { name: "达标精读", exact: true }).waitFor();
  assert.equal(
    await page.getByText("正在打开原文…", { exact: true }).count(),
    0,
  );
  checks.push("invalid item URL does not become an API path");
  for (const width of [390,1440]) {
    reset(); replay.clear();
    records[first].score={...records[first].score,current_valid:false,coverage_current:true,scoring_state:"complete",quality_basis:"available_text",language_coverage:"unvalidated",category_match:"default"};
    await page.setViewportSize({width,height:900});
    await page.goto(address + "?view=collection");
    await page.getByRole("button",{name:/把好内容，读成自己的判断/}).click();
    await page.locator("summary").filter({hasText:"规则 S · 90/110"}).click();
    await page.getByText("当前语言未经词表验证。",{exact:true}).waitFor();
    await page.getByText("使用默认财经领域规则。",{exact:true}).waitFor();
    assert.equal(await page.getByRole("meter").count(),8);
    await page.screenshot({path:join(output,`coverage-${width}.png`),fullPage:true});
    records[first].score={current_valid:false,coverage_current:true,scoring_state:"waiting_body",score:null};
    await page.reload();
    await page.locator("summary").filter({hasText:"规则 待获取正文"}).waitFor();
    assert.equal(await page.locator("summary").filter({hasText:"0/110"}).count(),0);
    checks.push(`coverage limitations and missing-body distinction at ${width}px`);
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "validation.json"),
    JSON.stringify(
      {
        passed: true,
        scope:
          "browser component integration with synthetic HTTP fixtures; not production E2E",
        timezone: timezoneId,
        fixed_time: fixtureNow.toISOString(),
        fixture_date: fixtureDate,
        checks,
        pageErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ passed: true, checks: checks.length, evidence: output }),
  );
} finally {
  for (const release of [...heldGets, ...heldReadings]) release();
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
