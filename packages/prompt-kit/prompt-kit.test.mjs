import assert from "node:assert/strict";
import {
  buildUnderstandReply,
  buildUnderstandSystemPrompt,
  postProcessUnderstoodResult,
  semanticMatchCandidates,
} from "./src/index.js";

const prompt = buildUnderstandSystemPrompt("2026-04-04");
assert.ok(prompt.includes("2026-04-04"));
assert.ok(/星期[日一二三四五六]/.test(prompt));
assert.ok(prompt.includes("用户生活节奏"));

const scheduleResult = postProcessUnderstoodResult({
  type: "schedule",
  data: {
    title: "和妈妈吃饭",
    timeStart: "18:00",
  },
}, "2026-04-04");
assert.equal(scheduleResult.data.date, "2026-04-04");
assert.equal(scheduleResult.data.timeEnd, "19:00");
assert.equal(scheduleResult.data.category, "Family");

const reply = buildUnderstandReply("query", { date: "2026-04-04" }, {
  schedules: [{ title: "Standup", timeStart: "09:00", timeEnd: "09:30", done: false }],
});
assert.ok(reply.includes("Standup"));

const candidate = await semanticMatchCandidates("项目", [
  { title: "项目会" },
  { title: "家庭晚餐" },
], {
  callLLM: async () => ({ ok: true, raw: "1" }),
});
assert.deepEqual(candidate, { title: "项目会" });

console.log("prompt-kit package ok");
