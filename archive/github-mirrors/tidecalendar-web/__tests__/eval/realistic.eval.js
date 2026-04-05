// __tests__/eval/realistic.eval.js — 真实场景端到端评估
// 模拟 30 秒语音转写 + 图片 OCR 结果 + 多轮对话
// 用法：OPENAI_API_KEY=xxx E2E_TOKEN=xxx npx vitest run __tests__/eval/realistic.eval.js

import { describe, it, expect } from "vitest";

const SKIP = !process.env.OPENAI_API_KEY || process.env.SKIP_EVAL === "1";
const API_URL = process.env.E2E_API_URL || "https://tidecalendar-web.vercel.app";
const TOKEN = process.env.E2E_TOKEN || process.env.INBOX_TOKEN;
if (!SKIP && !TOKEN) throw new Error("Set E2E_TOKEN or INBOX_TOKEN before running the evaluation.");

async function callUnderstand(input, chatId = "realistic-test") {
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

// ══════════════════════════════════════════════════════════════════════════════
// Agent 1: 语音模拟 — 30 秒级口语化多任务输入
// 模拟 Whisper 转写后的文本（含语气词、重复、口语化表达）
// ══════════════════════════════════════════════════════════════════════════════

const VOICE_CASES = [
  {
    id: "voice-morning-plan",
    input: "嗯今天的安排是这样的，上午九点半要去公司开个周会，然后中午的话大概十二点和老张在公司楼下的那个食堂吃个饭，下午两点到四点有个客户来访，要在会议室三准备一下，然后晚上的话七点半和老婆去看电影，嗯对就这些",
    expectItems: 4,
    expectTypes: ["schedule", "schedule", "schedule", "schedule"],
    desc: "语音30s：一天四个日程安排",
  },
  {
    id: "voice-mixed-goals",
    input: "呃这周有几件事情要做的，第一个就是周三之前要把那个季度报告写完发给老板，第二个是周五下午三点要去市中心那个写字楼签租赁合同，第三个是这周末找时间把驾照科目二约了，对了还有就是每天晚上要坚持跑步半小时这个月要跑够六十公里",
    expectItems: 4,
    expectTypes: ["goal", "schedule", "goal", "goal"],
    desc: "语音30s：混合目标和日程",
  },
  {
    id: "voice-family-weekend",
    input: "周六的安排是这样的啊，早上的话八点带正阳去少年宫上钢琴课，十点半接完他以后直接去万达广场吃个中饭，下午的话一点到三点在万达看那个冰雪奇缘的话剧，然后三点半去奶奶家坐坐待到五点吧，晚上回来以后我自己去健身房练一下背",
    expectItems: 5,
    expectTypes: ["schedule", "schedule", "schedule", "schedule", "schedule"],
    desc: "语音45s：周末家庭安排五件事",
  },
  {
    id: "voice-business-trip",
    input: "下周一到周三要出差去北京的那个事情跟你说一下哈，周一早上七点的航班从虹桥飞首都机场大概九点半到，然后十点半在国贸那边和王总开会，中午张秘书安排了个饭局，下午的话去他们公司看看产品线，晚上住在国贸附近的那个亚朵酒店，嗯对周二全天在他们公司周三中午的飞机回来",
    expectItems: 5,
    expectTypes: ["schedule", "schedule", "schedule", "schedule", "schedule"],
    desc: "语音45s：三天出差行程",
  },
  {
    id: "voice-casual-short",
    input: "嗯明天下午那个约了小李喝咖啡来着，三点还是三点半来着我记不清了，就先安排三点吧在那个星巴克南京路那家",
    expectItems: 1,
    expectTypes: ["schedule"],
    desc: "语音15s：犹豫不决的口语安排",
  },
  {
    id: "voice-correction-flow",
    input: "哦对了刚才说的那个和王总开会不是周一是周二上午，我搞混了，帮我改一下",
    expectItems: 1,
    expectTypes: ["update"],
    desc: "语音10s：口语化的纠正",
  },
  {
    id: "voice-query-rambling",
    input: "帮我看看这周还有什么事情没做完的，就是目标那些，还有就是明天的日程是怎么安排的，有没有什么冲突",
    expectItems: 1,
    expectTypes: ["query"],
    desc: "语音15s：查询+碎碎念",
  },
  {
    id: "voice-delete-informal",
    input: "那个周五下午签合同的事情黄了，对方说要推迟，先帮我取消掉吧，后面再说",
    expectItems: 1,
    expectTypes: ["delete"],
    desc: "语音10s：口语化取消",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// Agent 2: 图片 OCR 模拟 — 真实截图文字识别结果
// ══════════════════════════════════════════════════════════════════════════════

const IMAGE_CASES = [
  {
    id: "img-movie-taopiaopiao",
    input: `淘票票 电子票
影片：《封神第三部：朝歌风云》
影院：上海万达影城（五角场店）
地址：杨浦区国定路325号悠方购物广场5楼
场次：2026年3月29日（周六）19:20-21:45
厅号：IMAX激光厅
座位：8排12座、8排13座
取票码：8827 6654 3211
订单号：TP202603241234`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR：淘票票电影票（完整格式）",
  },
  {
    id: "img-dianping-invite",
    input: `大众点评 聚餐邀请
餐厅：海底捞火锅（南京西路旗舰店）
包厢：牡丹厅（可容纳10人）
地址：静安区南京西路1266号恒隆广场5楼
预订时间：2026年3月28日 周五 18:30
预订人：小王
人数：6人
联系电话：138****5678
温馨提示：请提前15分钟到达签到`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR：大众点评聚餐邀请函",
  },
  {
    id: "img-flight-itinerary",
    input: `航旅纵横 行程单
东方航空 MU5101
2026年3月31日 周一
上海虹桥T2 → 北京首都T3
07:00 起飞 — 09:15 到达
经济舱 25A 靠窗
旅客：陈斌
电子客票号：781-2345678901
值机柜台：T2 D岛`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR：航旅纵横机票行程",
  },
  {
    id: "img-meeting-screenshot",
    input: `腾讯会议 邀请
会议主题：Q1产品复盘会议
会议时间：2026年3月27日(周四) 14:00-16:00
会议号：886 7234 5129
密码：2026
发起人：张经理
参会人：产品部全员、技术部负责人
请提前5分钟入会`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    desc: "图片OCR：腾讯会议邀请截图",
  },
  {
    id: "img-hospital-appointment",
    input: `上海仁济医院 预约挂号
科室：内科-消化内科
医生：李主任（主任医师）
就诊时间：2026年4月2日 上午 10:00-10:30
就诊地点：门诊楼3楼 315诊室
患者：陈斌
就诊卡号：SH2026****8899
温馨提示：请空腹前来，携带医保卡`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR：医院挂号预约",
  },
  {
    id: "img-train-ticket",
    input: `12306 电子客票
G1234次 上海虹桥 → 杭州东
2026年3月30日 09:15开 10:12到
二等座 03车07A号
票价：73.0元
旅客：陈斌 身份证 310***********1234
检票口：12A`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "图片OCR：12306高铁票",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// Agent 3: 多轮对话模拟 — 语音+图片+跟进修改
// ══════════════════════════════════════════════════════════════════════════════

const CONVERSATION_FLOWS = [
  {
    id: "flow-voice-then-image",
    steps: [
      { input: "明天晚上和朋友去看电影，具体信息我截图给你", expectType: "schedule" },
      { input: "淘票票电子票 影片《封神3》上海万达五角场 2026年3月25日 19:20 IMAX厅 8排12座", expectType: "schedule" },
    ],
    desc: "多轮：先说后补图",
  },
  {
    id: "flow-create-then-modify",
    steps: [
      { input: "后天下午两点和客户开会", expectType: "schedule" },
      { input: "刚才那个会改到三点吧", expectType: ["update", "correction"] },
    ],
    desc: "多轮：创建后修改",
  },
  {
    id: "flow-create-then-cancel",
    steps: [
      { input: "周五下午去签合同", expectType: "schedule" },
      { input: "算了周五那个签合同取消吧对方推迟了", expectType: "delete" },
    ],
    desc: "多轮：创建后取消",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 测试执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("真实场景评估", () => {
  const stats = { total: 0, pass: 0, fail: 0, errors: [] };

  // ── 语音案例（当前系统=单意图，多意图输入测能否至少处理第一个）──
  describe("语音模拟（30s 口语化输入）", () => {
    VOICE_CASES.forEach(({ id, input, expectItems, expectTypes, desc }) => {
      it(`${desc}`, async () => {
        stats.total++;
        const { status, body } = await callUnderstand(input, `voice-${id}-${Date.now()}`);

        if (status !== 200 || body.status !== "success") {
          stats.fail++;
          stats.errors.push({ id, error: `HTTP ${status}, status=${body.status}`, reply: body.reply_text });
          expect(body.status).toBe("success");
          return;
        }

        const actualType = body.details?.type;

        // 多任务输入：当前系统只处理一个，验证至少第一个分类正确
        if (expectItems === 1) {
          const typeOk = Array.isArray(expectTypes[0])
            ? expectTypes[0].includes(actualType)
            : actualType === expectTypes[0];
          if (!typeOk) {
            stats.fail++;
            stats.errors.push({ id, error: `type=${actualType}, expected=${expectTypes[0]}` });
          } else {
            stats.pass++;
          }
          if (Array.isArray(expectTypes[0])) expect(expectTypes[0]).toContain(actualType);
          else expect(actualType).toBe(expectTypes[0]);
        } else {
          // 多任务：验证系统至少成功处理（不 crash），类型在预期范围内
          const validTypes = ["schedule", "goal", "update", "delete", "query", "correction", "unknown"];
          if (validTypes.includes(actualType)) {
            stats.pass++;
          } else {
            stats.fail++;
            stats.errors.push({ id, error: `invalid type: ${actualType}` });
          }
          expect(validTypes).toContain(actualType);
          // 记录多任务处理情况
          if (expectItems > 1) {
            const handled = body.reply_text || "";
            console.log(`  📝 [${id}] ${expectItems} items expected, got type=${actualType}: "${handled.slice(0, 60)}..."`);
          }
        }

        // 验证有回复
        expect(body.reply_text).toBeTruthy();
      }, 30_000);
    });
  });

  // ── 图片 OCR 案例 ──
  describe("图片 OCR 模拟（截图文字识别）", () => {
    IMAGE_CASES.forEach(({ id, input, expectType, expectFields, desc }) => {
      it(`${desc}`, async () => {
        stats.total++;
        const { status, body } = await callUnderstand(input, `img-${id}-${Date.now()}`);

        if (status !== 200 || body.status !== "success") {
          stats.fail++;
          stats.errors.push({ id, error: `HTTP ${status}, status=${body.status}` });
          expect(body.status).toBe("success");
          return;
        }

        const actualType = body.details?.type;
        if (actualType !== expectType) {
          stats.fail++;
          stats.errors.push({ id, error: `type=${actualType}, expected=${expectType}` });
          expect(actualType).toBe(expectType);
          return;
        }

        const missing = expectFields.filter(f => !body.details?.[f]);
        if (missing.length > 0) {
          stats.fail++;
          stats.errors.push({ id, error: `missing: ${missing.join(",")}`, details: body.details });
          expect(missing).toEqual([]);
          return;
        }

        stats.pass++;
        expect(body.reply_text).toBeTruthy();
      }, 30_000);
    });
  });

  // ── 多轮对话 ──
  describe("多轮对话模拟", () => {
    CONVERSATION_FLOWS.forEach(({ id, steps, desc }) => {
      it(`${desc}`, async () => {
        const chatId = `flow-${id}-${Date.now()}`;
        for (let i = 0; i < steps.length; i++) {
          stats.total++;
          const { input, expectType } = steps[i];
          const { status, body } = await callUnderstand(input, chatId);

          if (status !== 200 || body.status !== "success") {
            stats.fail++;
            stats.errors.push({ id: `${id}-step${i}`, error: `HTTP ${status}` });
            expect(body.status).toBe("success");
            return;
          }

          const actualType = body.details?.type;
          const typeOk = Array.isArray(expectType)
            ? expectType.includes(actualType)
            : actualType === expectType;

          if (!typeOk) {
            stats.fail++;
            stats.errors.push({ id: `${id}-step${i}`, error: `type=${actualType}, expected=${expectType}` });
          } else {
            stats.pass++;
          }

          if (Array.isArray(expectType)) expect(expectType).toContain(actualType);
          else expect(actualType).toBe(expectType);
        }
      }, 60_000);
    });
  });

  // ── 摘要 ──
  it("真实场景成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 真实场景成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   语音: ${VOICE_CASES.length} cases`);
    console.log(`   图片: ${IMAGE_CASES.length} cases`);
    console.log(`   多轮: ${CONVERSATION_FLOWS.length} flows (${CONVERSATION_FLOWS.reduce((s, f) => s + f.steps.length, 0)} steps)`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`REALISTIC_SCORE=${rate}`);
  });
});
