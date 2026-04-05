// __tests__/eval/wave2.eval.js — Wave 2: 高难度真实场景
// 60 秒级长语音 + 复杂 OCR + 多轮修改链 + 口语化极端用例
// 目标：暴露系统在真实使用中的极限

import { describe, it, expect } from "vitest";

const SKIP = !process.env.OPENAI_API_KEY || process.env.SKIP_EVAL === "1";
const API_URL = process.env.E2E_API_URL || "https://tidecalendar-web.vercel.app";
const TOKEN = process.env.E2E_TOKEN || process.env.INBOX_TOKEN;
if (!SKIP && !TOKEN) throw new Error("Set E2E_TOKEN or INBOX_TOKEN before running the evaluation.");

async function call(input, chatId) {
  const res = await fetch(`${API_URL}/api/understand`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ input, input_type: "text", context: { chat_id: chatId }, dry_run: true }),
  });
  return { status: res.status, body: await res.json() };
}

function check(body, expectType, expectFields = []) {
  if (body.status !== "success") return { ok: false, error: `status=${body.status}` };
  const t = body.details?.type;
  const typeOk = Array.isArray(expectType) ? expectType.includes(t) : t === expectType;
  if (!typeOk) return { ok: false, error: `type=${t}, expected=${expectType}` };
  const missing = expectFields.filter(f => !body.details?.[f]);
  if (missing.length > 0) return { ok: false, error: `missing: ${missing}` };
  if (!body.reply_text) return { ok: false, error: "no reply" };
  return { ok: true };
}

const stats = { total: 0, pass: 0, fail: 0, errors: [] };
function record(id, result) {
  stats.total++;
  if (result.ok) { stats.pass++; } else { stats.fail++; stats.errors.push({ id, ...result }); }
}

// ══════════════════════════════════════════════════════════════════════════════
// 60 秒级长语音（Whisper 转写模拟 — 含语气词、重复、自我纠正）
// ══════════════════════════════════════════════════════════════════════════════

const LONG_VOICE = [
  {
    id: "lv-full-day",
    input: `嗯我跟你说一下今天的安排哈，首先呢早上九点半到公司以后先开个周会，大概开到十一点吧，然后十一点半的时候和市场部的小张碰一下那个Q2的推广方案，这个不用太久大概半小时就行，中午十二点出去吃饭，下午的话两点钟有个客户要来拜访，是那个深圳过来的李总，我们在大会议室见，准备一下PPT什么的，这个会大概要开到四点，四点到五点我自己整理一下会议纪要，然后五点半下班，对了晚上七点和老婆约了去吃日料，在那个万象城三楼的一家居酒屋`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "长语音60s：完整一天8个安排（当前系统提取第一个）",
  },
  {
    id: "lv-week-plan",
    input: `这周的计划跟你说一下，周一主要就是处理一下上周遗留的那些邮件还有文档，周二上午十点要去浦东那边和新客户聊一下合作的事情，地点在陆家嘴那个国金中心的咖啡厅，周二下午没什么事就在公司写代码，周三的话全天都在杭州出差，早上坐七点半的高铁过去，晚上的高铁回来，周四上午要去体检，下午去人力交一下材料，周五嘛就是正常上班然后晚上六点健身房练一下背和肩`,
    expectType: "schedule",
    expectFields: ["title"],
    desc: "长语音60s：一周五天安排",
  },
  {
    id: "lv-self-correct",
    input: `嗯明天下午的安排是这样的，两点半和呃不对是三点和张总开会，地点在他们公司就是那个中山公园附近的那栋楼叫什么来着嗯算了我到时候查一下导航，对然后这个会大概一个小时吧，开完以后我直接去接孩子，幼儿园四点半放学，然后接完孩子回家做饭，晚上八点以后看看有没有时间把那个方案改一下`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "长语音45s：自我纠正+模糊地点+时间推算",
  },
  {
    id: "lv-goals-dump",
    input: `最近有几件大事要处理一下，第一个就是下个月的那个投资方案要在4月15号之前定稿，这个是最重要的，第二个是驾照的事情，科目三约了4月8号考试但是还没怎么练车得赶紧练起来，第三个就是正阳的幼升小要开始准备材料了5月份要交，第四个是老家房子装修的事情要和设计师确认一下方案，第五个就是那个年度体检要约一下了拖了好久了`,
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "长语音45s：五个长期目标一口气说完",
  },
  {
    id: "lv-mixed-with-emotions",
    input: `哎今天真的好累啊但是明天还有好多事情，上午九点那个周报会肯定又要开一上午，烦死了，然后中午要赶紧去银行办个事情把那个信用卡的额度调一下，下午呢答应了老王去帮他搬家，他新房子在嘉定那边好远啊，估计得搞一下午，晚上的话没什么安排终于可以回家躺着了，对了老婆说让我顺路买点水果回来`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "长语音45s：情绪化+多任务混合",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 复杂 OCR（多页、多信息源、格式混乱）
// ══════════════════════════════════════════════════════════════════════════════

const COMPLEX_OCR = [
  {
    id: "ocr-wechat-group",
    input: `群消息 - 项目组
张经理 14:32
@所有人 通知：本周四（3月27日）下午2点，在B栋3楼大会议室开Q1总结会，请各位准备好各自的汇报材料，PPT不少于10页。出差的同事可以线上参加，腾讯会议号 886-234-567

李助理 14:35
收到，已预定会议室，投影仪和白板已准备好

王总 14:38
@张经理 会后安排个15分钟和我单独聊下预算的事`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "OCR：微信群截图（多人对话提取关键会议信息）",
  },
  {
    id: "ocr-receipt-dinner",
    input: `美团订单确认
订单号：MT20260325001234
门店：外婆家（来福士店）
地址：黄浦区西藏中路268号来福士广场7F
用餐时间：2026-03-26 18:30
用餐人数：4位
包间：无（大厅）
预订人：陈斌 138****5678
备注：需要儿童座椅一个
订单金额：已支付 ¥388.00`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "OCR：美团外婆家订餐确认",
  },
  {
    id: "ocr-calendar-screenshot",
    input: `日历视图 2026年3月27日 周四
08:00-09:00 晨跑 🏃
09:30-11:30 Q1总结会 @B栋大会议室
12:00-13:00 午餐
14:00-15:30 和深圳团队视频会
16:00-17:00 代码review
19:00-21:00 和小王看话剧 @上海大剧院`,
    expectType: "query",
    expectFields: [],
    desc: "OCR：日历截图（应识别为查询/导入，不是创建）",
    ambiguous: true,
    altTypes: ["schedule", "query", "unknown"],
  },
  {
    id: "ocr-handwritten-note",
    input: `（手写便签识别结果）
周末to do
- 洗衣服
- 交电费
- 寄快递给妈妈（地址问一下）
- 超市买东西：鸡蛋、牛奶、面包、水果
- 预约下周理发`,
    expectType: ["goal", "unknown"],
    expectFields: [],
    desc: "OCR：手写便签（多条 todo）",
    ambiguous: true,
  },
  {
    id: "ocr-expo-ticket",
    input: `2026上海国际汽车展
展馆：国家会展中心（虹桥）
日期：2026年4月5日（周六）
场次：09:00-17:00
入场码：[二维码]
票种：普通日票
票价：¥100.00
持票人：陈斌
注意事项：凭电子票扫码入场，每人限一张`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "OCR：车展门票",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 多轮复杂对话链（5+ 轮连续对话）
// ══════════════════════════════════════════════════════════════════════════════

const COMPLEX_FLOWS = [
  {
    id: "flow-plan-modify-query",
    steps: [
      { input: "明天下午两点和客户在公司会议室开会", expect: "schedule" },
      { input: "对了人数大概五个人，帮我备注一下", expect: ["update", "schedule", "unknown"] },
      { input: "把时间改到两点半吧，客户说晚一点到", expect: ["update", "correction"] },
      { input: "帮我看看明天下午还有没有其他安排，别冲突了", expect: "query" },
      { input: "没别的了对吧，那就这样", expect: ["unknown", "query"] },
    ],
    desc: "5轮对话：创建→补充→修改→查询→确认",
  },
  {
    id: "flow-voice-image-correct",
    steps: [
      { input: "这周六晚上要去看演出，具体信息等我找找截图", expect: ["schedule", "goal"] },
      { input: "找到了：上海大剧院 2026年3月29日 19:30 音乐剧《歌剧魅影》A区3排15座", expect: "schedule" },
      { input: "等等搞错了，不是周六是周日，29号是周日对吧", expect: ["update", "correction"] },
    ],
    desc: "3轮对话：语音预告→图片信息→纠正日期",
  },
  {
    id: "flow-goal-to-schedule",
    steps: [
      { input: "这周要把车保养一下", expect: "goal" },
      { input: "想了一下就约周四下午吧，三点去4S店", expect: "schedule" },
      { input: "算了周四下午有会，改周五上午十点吧", expect: ["update", "schedule"] },
    ],
    desc: "3轮对话：目标→具体化为日程→改期",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 口语化极端用例
// ══════════════════════════════════════════════════════════════════════════════

const EXTREME_CASES = [
  { id: "ex-dialect-ish", input: "明天那个事情搞快点弄完哦，别拖到后天", expectType: "goal", desc: "口语催促" },
  { id: "ex-numbers", input: "3.28下午2:30 505会议室 产品需求评审", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "纯数字日期+时间" },
  { id: "ex-incomplete", input: "和老王", expectType: ["goal", "schedule", "unknown"], desc: "极不完整输入", ambiguous: true },
  { id: "ex-voice-filler", input: "那个那个那个就是说明天嘛就是下午的话就是有个事情就是要开个会嘛就这样", expectType: "schedule", desc: "大量语气词填充" },
  { id: "ex-negation", input: "明天不用去公司了，在家办公", expectType: ["schedule", "goal", "unknown"], desc: "否定句+新安排", ambiguous: true },
  { id: "ex-relative-complex", input: "下下周三上午请半天假带孩子打预防针", expectType: "schedule", expectFields: ["title"], desc: "下下周相对日期" },
  { id: "ex-duration-calc", input: "明天早上八点到下午五点要去客户那边驻场", expectType: "schedule", expectFields: ["title", "date", "timeStart", "timeEnd"], desc: "时长跨全天" },
  { id: "ex-multi-person", input: "周末约了老张、老李、小王一起去钓鱼，从早上六点开始", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "多人+早起活动" },
];

// ══════════════════════════════════════════════════════════════════════════════
// 执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("Wave 2 高难度评估", () => {

  describe("60秒级长语音", () => {
    LONG_VOICE.forEach(({ id, input, expectType, expectFields = [], desc }) => {
      it(desc, async () => {
        const { body } = await call(input, `w2-${id}-${Date.now()}`);
        const r = check(body, expectType, expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("复杂OCR", () => {
    COMPLEX_OCR.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous, altTypes }) => {
      it(desc, async () => {
        const { body } = await call(input, `w2-${id}-${Date.now()}`);
        const types = ambiguous ? (altTypes || expectType) : expectType;
        const r = check(body, types, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("多轮复杂对话链", () => {
    COMPLEX_FLOWS.forEach(({ id, steps, desc }) => {
      it(desc, async () => {
        const chatId = `w2-${id}-${Date.now()}`;
        for (let i = 0; i < steps.length; i++) {
          const { input, expect: expectType } = steps[i];
          const { body } = await call(input, chatId);
          const r = check(body, expectType);
          record(`${id}-s${i}`, r);
          if (!r.ok) expect.fail(`step ${i}: ${r.error}`);
        }
      }, 90_000);
    });
  });

  describe("口语化极端用例", () => {
    EXTREME_CASES.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w2-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  it("Wave 2 成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 Wave 2 成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   长语音: ${LONG_VOICE.length} | 复杂OCR: ${COMPLEX_OCR.length} | 多轮对话: ${COMPLEX_FLOWS.reduce((s,f)=>s+f.steps.length,0)} steps | 极端: ${EXTREME_CASES.length}`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`WAVE2_SCORE=${rate}`);
  });
});
