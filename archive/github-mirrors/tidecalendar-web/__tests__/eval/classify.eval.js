// __tests__/eval/classify.eval.js — 分类准确率评估（30+ 中文案例）
// 用法：OPENAI_API_KEY=xxx npx vitest run __tests__/eval/classify.eval.js
// 注意：此测试会真实调用 LLM，需要 API key

import { describe, it, expect } from "vitest";
import { callLLM } from "../../app/api/lib/llm";

// 跳过条件：没有 API key 时不运行
const SKIP = !process.env.OPENAI_API_KEY || process.env.SKIP_EVAL === "1";

const TODAY = "2026-03-24";

function buildSystemPrompt() {
  return `你是 OSBORN，用户的私人 AI 助理。

今天日期：${TODAY}（星期二）

根据用户输入，输出一个 JSON 对象，格式如下：
{
  "type": "schedule" | "goal" | "update" | "delete" | "query" | "correction" | "unknown"
}

分类规则：
- 有具体日期+时间 → schedule
- 有时间范围但无具体时刻 → 看语义（"这周要完成"=goal，"这周三到五出差"=schedule）
- 想完成的事、没有具体时间 → goal
- 修改已有条目 → update
- 取消/删除条目 → delete
- 询问安排 → query
- 纠正上一条 → correction
- 无法判断 → unknown

只输出 JSON，不要其他内容。`;
}

// ── 测试案例 ──────────────────────────────────────────────────────────────────

const CASES = [
  // === 日程 schedule ===
  { input: "明天下午三点开会", expected: "schedule" },
  { input: "周六晚上和朋友吃饭", expected: "schedule" },
  { input: "下周一到周三出差", expected: "schedule" },
  { input: "后天早上九点看牙医", expected: "schedule" },
  { input: "今天下午两点半和客户碰面", expected: "schedule" },
  { input: "这周五晚上七点聚餐", expected: "schedule" },
  { input: "3月28号上午十点面试", expected: "schedule" },
  { input: "明天中午十二点和李明在星巴克聊项目", expected: "schedule" },

  // === 目标 goal ===
  { input: "这周要把报告写完", expected: "goal" },
  { input: "今天要联系三个客户", expected: "goal" },
  { input: "今年要跑一个马拉松", expected: "goal" },
  { input: "本月把驾照考了", expected: "goal" },
  { input: "这周要看完那本书", expected: "goal" },
  { input: "下周学会做蛋糕", expected: "goal" },
  { input: "今天记得买菜", expected: "goal" },
  { input: "终身学习编程", expected: "goal" },

  // === 更新 update ===
  { input: "明天的会改到后天", expected: "update" },
  { input: "把那个报告的截止日期改到下周五", expected: "update" },
  { input: "周六的聚餐改到晚上八点", expected: "update" },
  { input: "面试时间改为下午两点", expected: "update" },

  // === 删除 delete ===
  { input: "取消明天的会", expected: "delete" },
  { input: "那个报告不用写了", expected: "delete" },
  { input: "删掉周五的聚餐", expected: "delete" },
  { input: "后天的看牙取消", expected: "delete" },

  // === 查询 query ===
  { input: "明天有什么安排", expected: "query" },
  { input: "这周的目标完成了多少", expected: "query" },
  { input: "今天还有什么事", expected: "query" },
  { input: "下周一有安排吗", expected: "query" },

  // === 纠正 correction ===
  { input: "不对，这是目标不是日程", expected: "correction" },
  { input: "搞错了，应该是后天不是明天", expected: "correction" },
  { input: "刚才那个分类错了", expected: "correction" },

  // === 歧义案例（允许 schedule 或 goal）===
  { input: "今天要开个会", expected: ["schedule", "goal"], ambiguous: true },
  { input: "明天处理一下那个 bug", expected: ["schedule", "goal"], ambiguous: true },
];

describe.skipIf(SKIP)("分类准确率评估", () => {
  let correct = 0;
  let total = 0;
  let ambiguousCorrect = 0;
  let ambiguousTotal = 0;

  CASES.forEach(({ input, expected, ambiguous }) => {
    it(`"${input}" → ${Array.isArray(expected) ? expected.join("|") : expected}`, async () => {
      const result = await callLLM({
        system: buildSystemPrompt(),
        user: input,
        temperature: 0,
        maxTokens: 50,
      });

      expect(result.ok).toBe(true);
      const type = result.data?.type;
      expect(type).toBeDefined();

      total++;
      if (ambiguous) {
        ambiguousTotal++;
        if (expected.includes(type)) {
          ambiguousCorrect++;
          correct++;
        }
      } else {
        if (type === expected) correct++;
      }

      if (!ambiguous) {
        expect(type).toBe(expected);
      } else {
        expect(expected).toContain(type);
      }
    }, 30_000); // 30s timeout per case
  });

  it("总体准确率 > 85%", () => {
    if (total === 0) return; // 跳过
    const accuracy = correct / total;
    console.log(`\n📊 分类准确率: ${correct}/${total} = ${(accuracy * 100).toFixed(1)}%`);
    console.log(`   歧义案例: ${ambiguousCorrect}/${ambiguousTotal}`);
    expect(accuracy).toBeGreaterThan(0.85);
  });
});
