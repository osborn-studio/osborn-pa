// __tests__/eval/e2e.eval.js — 端到端成功率评估
// 用法：OPENAI_API_KEY=xxx E2E_TOKEN=xxx npx vitest run __tests__/eval/e2e.eval.js
// 覆盖：文字输入 + 模拟语音转写 + 模拟图片 OCR → understand → 验证响应

import { describe, it, expect, beforeAll } from "vitest";

const SKIP = !process.env.OPENAI_API_KEY || process.env.SKIP_EVAL === "1";

// understand API 地址（本地或远程）
const API_URL = process.env.E2E_API_URL || "https://tidecalendar-web.vercel.app";
const TOKEN = process.env.E2E_TOKEN || process.env.INBOX_TOKEN;
if (!SKIP && !TOKEN) throw new Error("Set E2E_TOKEN or INBOX_TOKEN before running the evaluation.");

async function callUnderstand(input, chatId = "e2e-test") {
  const res = await fetch(`${API_URL}/api/understand`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      input,
      input_type: "text",
      context: { chat_id: chatId },
      dry_run: true,
    }),
  });
  return { status: res.status, body: await res.json() };
}

// ── 测试案例 ──────────────────────────────────────────────────────────────────

const CASES = [
  // === 文字输入 — 日程创建 ===
  {
    input: "明天下午三点和李明在星巴克聊项目",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "文字→日程：完整信息",
  },
  {
    input: "周六晚上七点和朋友吃火锅",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "文字→日程：周末聚餐",
  },
  {
    input: "下周一上午九点团队周会",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "文字→日程：工作会议",
  },
  {
    input: "后天中午十二点去机场接爸妈",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "文字→日程：家庭事务",
  },
  {
    input: "今天下午四点半和客户视频会议",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "文字→日程：当天安排",
  },

  // === 文字输入 — 目标创建 ===
  {
    input: "这周要把季度报告写完",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "文字→目标：本周目标",
  },
  {
    input: "今天要联系三个客户",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "文字→目标：今日目标",
  },
  {
    input: "今年要跑完一个全程马拉松",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "文字→目标：年度目标",
  },
  {
    input: "下个月之前把驾照科目三考了",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "文字→目标：月度目标",
  },
  {
    input: "记得给正阳买生日礼物",
    expectType: "goal",
    expectFields: ["text"],
    desc: "文字→目标：待办提醒",
  },

  // === 文字输入 — 查询 ===
  {
    input: "明天有什么安排",
    expectType: "query",
    expectFields: [],
    desc: "文字→查询：日程查询",
  },
  {
    input: "这周目标完成了多少",
    expectType: "query",
    expectFields: [],
    desc: "文字→查询：目标查询",
  },

  // === 文字输入 — 更新 ===
  {
    input: "明天的会改到后天同一时间",
    expectType: "update",
    expectFields: ["search_keyword"],
    desc: "文字→更新：改日期",
  },
  {
    input: "周六的聚餐改到晚上八点",
    expectType: "update",
    expectFields: ["search_keyword"],
    desc: "文字→更新：改时间",
  },

  // === 文字输入 — 删除 ===
  {
    input: "取消明天下午的会议",
    expectType: "delete",
    expectFields: ["search_keyword"],
    desc: "文字→删除：取消日程",
  },

  // === 文字输入 — 纠正 ===
  {
    input: "不对，刚才那个应该是目标不是日程",
    expectType: "correction",
    expectFields: [],
    desc: "文字→纠正：重新分类",
  },

  // === 文字输入 — unknown ===
  {
    input: "今天天气真好",
    expectType: "unknown",
    expectFields: [],
    desc: "文字→unknown：闲聊",
  },

  // === 模拟语音转写结果（STT 已转文字）===
  {
    input: "明天上午十点半去浦东新区陆家嘴世纪大道八号国金中心见王总谈合作",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "语音→日程：商务会面（长句）",
  },
  {
    input: "周三下午两点到四点在会议室开产品评审会",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    desc: "语音→日程：有时长的会议",
  },
  {
    input: "帮我记一下这个月要把新项目的技术方案定下来",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "语音→目标：月度目标",
  },
  {
    input: "嗯这周末带正阳去迪士尼玩一天",
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "语音→日程：周末家庭活动（口语化）",
  },
  {
    input: "那个报告不用写了帮我删掉",
    expectType: "delete",
    expectFields: [],
    desc: "语音→删除：口语化删除",
  },

  // === 模拟图片 OCR 结果 ===
  {
    input: "3月28号晚上19:30在万达影城IMAX厅看《哪吒之魔童闹海》，座位 7排15座",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR→日程：电影票",
  },
  {
    input: "3月29号中午12:00在海底捞火锅（南京西路店）牡丹包厢，预约人：小王，4人",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR→日程：餐厅预订",
  },
  {
    input: "4月1号上午10:00 上海虹桥机场T2航站楼 东方航空MU5101 飞往北京首都T3",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR→日程：航班信息",
  },
  {
    input: "3月30号下午14:00-16:00 上海展览中心 2026人工智能大会 VIP票 座位A区12排",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR→日程：展会门票",
  },

  // === 边界/歧义案例 ===
  {
    input: "今天开个会讨论一下",
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "歧义：有时间词+动作→应分类为日程或目标",
    ambiguous: true,
  },
  {
    input: "找个时间和小李聊聊",
    expectType: ["goal", "schedule"],
    expectFields: [],
    desc: "歧义：无明确时间→应分类为目标或日程",
    ambiguous: true,
  },
  {
    input: "下周的事情太多了",
    expectType: ["query", "unknown"],
    expectFields: [],
    desc: "歧义：感叹句→查询或闲聊",
    ambiguous: true,
  },
  // === 更多挑战案例 ===
  {
    input: "提醒我下午给快递签收一下",
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "短提醒：应创建日程或目标",
    ambiguous: true,
  },
  {
    input: "晚上八点的航班别忘了",
    expectType: "schedule",
    expectFields: ["title", "timeStart"],
    desc: "隐含日程：有具体时间",
  },
  {
    input: "把上次和老张说的那个方案整理一下发给他",
    expectType: "goal",
    expectFields: ["text"],
    desc: "工作任务：无时间→目标",
  },
  {
    input: "下周三到周五去杭州出差",
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "多日日程：日期范围",
  },
  {
    input: "每周二和周四晚上去健身房",
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "重复日程：应识别为日程或目标",
    ambiguous: true,
  },

  // === 更多真实场景 ===
  {
    input: "下午三点半的高铁，记得提前半小时到站",
    expectType: "schedule",
    expectFields: ["title", "timeStart"],
    desc: "交通：高铁提醒",
  },
  {
    input: "周末把房间收拾一下",
    expectType: ["goal", "schedule"],
    expectFields: [],
    desc: "家务：无具体时间",
    ambiguous: true,
  },
  {
    input: "这个项目下个月必须上线",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "工作deadline：月度目标",
  },
  {
    input: "明天早上空腹去医院做体检",
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "医疗：早上无具体时刻",
  },
  {
    input: "帮我查一下明天和后天的安排",
    expectType: "query",
    expectFields: [],
    desc: "多日查询",
  },
  {
    input: "我想取消下周一的那个面试",
    expectType: "delete",
    expectFields: ["search_keyword"],
    desc: "删除：下周的日程",
  },
  {
    input: "把明天的客户拜访从两点改到三点",
    expectType: "update",
    expectFields: ["search_keyword", "changes"],
    desc: "更新：精确改时间",
  },
  {
    input: "今晚和老婆去看电影，七点半场的",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "日程：今晚+家庭",
  },
  {
    input: "这学期要把日语N2考下来",
    expectType: "goal",
    expectFields: ["text"],
    desc: "长期目标：学期级别",
  },
  {
    input: "周三下午请假陪孩子去打疫苗",
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "日程：请假+家庭事务",
  },

  // === 极端边界案例 ===
  {
    input: "开会",
    expectType: ["schedule", "goal", "unknown"],
    expectFields: [],
    desc: "极短输入：两字",
    ambiguous: true,
  },
  {
    input: "明天三点",
    expectType: ["schedule", "unknown"],
    expectFields: [],
    desc: "极短输入：时间但无事件",
    ambiguous: true,
  },
  {
    input: "meeting with John at Starbucks tomorrow 3pm",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "英文输入",
  },
  {
    input: "明天下午3点meeting，在星巴克和John聊一下project update",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "中英混搭输入",
  },
  {
    input: "❌ 取消明天的安排",
    expectType: "delete",
    expectFields: [],
    desc: "带 emoji 的输入",
  },
  {
    input: "1. 买菜 2. 接孩子 3. 做饭",
    expectType: ["goal", "schedule", "unknown"],
    expectFields: [],
    desc: "列表式输入（多条目，归类困难）",
    ambiguous: true,
  },
  {
    input: "我觉得这周的工作效率不太高",
    expectType: "unknown",
    expectFields: [],
    desc: "纯感叹/反思（应为 unknown）",
  },
  {
    input: "2026年4月10日 14:00-16:00 上海市浦东新区世纪大道1号 东方明珠 会议室3楼 参加人：张三、李四、王五",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    desc: "结构化文本：完整信息（OCR风格）",
  },

  // === 字段提取精度 ===
  {
    input: "4月5号早上八点半和张三在人民广场咖啡厅谈投资方案，大概聊两个小时",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    expectValues: { timeStart: "08:30", date: /2026-04-05/ },
    desc: "字段精度：时间+时长+地点+人名",
  },
  {
    input: "明天下午三点开会，大概一个半小时",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    expectValues: { timeStart: "15:00" },
    desc: "字段精度：时间+时长推算",
  },
];

// ── 测试执行 ──────────────────────────────────────────────────────────────────

describe.skipIf(SKIP)("端到端成功率评估", () => {
  const results = { pass: 0, fail: 0, errors: [] };

  CASES.forEach(({ input, expectType, expectFields, expectValues, desc, ambiguous }) => {
    it(`${desc}: "${input.slice(0, 30)}..."`, async () => {
      const { status, body } = await callUnderstand(input, `e2e-${Date.now()}`);

      // 1. HTTP 成功
      if (status !== 200) {
        results.fail++;
        results.errors.push({ desc, error: `HTTP ${status}`, body });
        expect(status).toBe(200);
        return;
      }

      // 2. 返回 status: success
      if (body.status !== "success") {
        results.fail++;
        results.errors.push({ desc, error: `status=${body.status}`, reply: body.reply_text });
        expect(body.status).toBe("success");
        return;
      }

      // 3. 类型分类正确
      const actualType = body.details?.type;
      const typeOk = ambiguous
        ? expectType.includes(actualType)
        : actualType === expectType;

      if (!typeOk) {
        results.fail++;
        results.errors.push({ desc, error: `type=${actualType}, expected=${expectType}` });
        if (!ambiguous) expect(actualType).toBe(expectType);
        else expect(expectType).toContain(actualType);
        return;
      }

      // 4. 必需字段存在
      const missingFields = expectFields.filter(f => !body.details?.[f]);
      if (missingFields.length > 0) {
        results.fail++;
        results.errors.push({ desc, error: `missing fields: ${missingFields.join(",")}`, details: body.details });
        expect(missingFields).toEqual([]);
        return;
      }

      // 5. 字段值校验（如果有）
      if (expectValues) {
        for (const [key, expected] of Object.entries(expectValues)) {
          const actual = body.details?.[key];
          if (expected instanceof RegExp) {
            if (!expected.test(actual)) {
              results.fail++;
              results.errors.push({ desc, error: `${key}=${actual}, expected=${expected}` });
              expect(actual).toMatch(expected);
              return;
            }
          } else if (actual !== expected) {
            results.fail++;
            results.errors.push({ desc, error: `${key}=${actual}, expected=${expected}` });
            expect(actual).toBe(expected);
            return;
          }
        }
      }

      // 6. 有 reply_text
      if (!body.reply_text) {
        results.fail++;
        results.errors.push({ desc, error: "no reply_text" });
        expect(body.reply_text).toBeTruthy();
        return;
      }

      results.pass++;
    }, 30_000);
  });

  it("端到端成功率摘要", () => {
    const total = results.pass + results.fail;
    if (total === 0) return;
    const rate = (results.pass / total * 100).toFixed(1);

    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 端到端成功率: ${results.pass}/${total} = ${rate}%`);
    console.log(`   通过: ${results.pass}  失败: ${results.fail}`);
    if (results.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      results.errors.forEach(e => console.log(`   ${e.desc}: ${e.error}`));
    }
    console.log(`${"=".repeat(60)}\n`);

    // 输出机器可读的指标（供 autoresearch 解析）
    console.log(`E2E_SCORE=${rate}`);
  });
});
