// __tests__/eval/wave4.eval.js — Wave 4: 用户真实说话风格模拟
// 基于用户与 Telegram bot 的真实对话记录，模拟其口语习惯
// 特点：长句、多任务、带推理、真实人名地点、情绪化、截止时间倒推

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
// A. 真实口语长段（模拟 30-60s 语音转写，基于用户说话习惯）
// 特点：嗯/那个/就是说、自我纠正、多任务、涉及推理
// ══════════════════════════════════════════════════════════════════════════════

const REAL_VOICE = [
  {
    id: "rv-pickup-kid",
    input: "我需要今天下午在四点四十五分之前到达那个上海市域铁路的那个培训基地去接正阳 然后你需要帮我算一下从我家九哥上郡到那边大概多远 我计划四点十分出门四点十五分到车库上车 留够半小时开过去因为可能堵车",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实语音：接孩子+截止时间倒推+距离计算",
  },
  {
    id: "rv-morning-plan",
    input: "嗯今天的安排跟你说一下啊 首先上午十点要打羽毛球打到十二点 然后打完球回家洗个澡吃个饭 下午的话一点四十五出发去恒隆广场见老胡 见完老胡以后去楼上大道环球见合伙人 晚上八点开车去湖州长潮水库找陈佳尔",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实语音：一天五件事口语化",
  },
  {
    id: "rv-contract-urgent",
    input: "那个租赁合同的事情比较急 这周五之前必须签掉 你帮我安排一下 还有就是term sheet和标准合同的材料都要准备好 跟律师确认一下有没有什么问题",
    expectType: ["goal", "schedule"],
    expectFields: ["text"],
    desc: "真实语音：紧急合同+截止日期",
    ambiguous: true,
  },
  {
    id: "rv-weekend-trip",
    input: "这周末的安排是这样的 周六上午带正阳去少年宫上课 上完课以后去万达吃个饭 下午没什么事在家休息 周日的话早上六点半起来 八点半和小杨去陶牛岭水库看房子设计 重点看消防那块 中午回长潮水库吃午饭 下午两点约了徐镇长见面",
    expectType: "schedule",
    expectFields: ["title"],
    desc: "真实语音：周末两天完整安排",
  },
  {
    id: "rv-dinner-movie",
    input: "周三晚上跟朱约了吃饭加看电影 大概六点开始吧 先吃饭再看电影 估计搞到十点多 到时候看看几点结束的",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实语音：晚饭+电影连轴",
  },
  {
    id: "rv-work-meeting",
    input: "明天上午的话金沙江路远洲国际那边有个会 关于丁萌的事情 参会的有林新兰杨继勇小朱还有周杰 大概十一点到一点 你帮我安排一下",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实语音：多人工作会议+地点",
  },
  {
    id: "rv-ihacking-task",
    input: "嗯对了还有一个事情 就是那个iHacking点me这个APP的微信认证要搞一下 跟踪一下认证主体类型是什么情况 这个本周之内搞定吧",
    expectType: "goal",
    expectFields: ["text"],
    desc: "真实语音：技术任务+英文产品名",
  },
  {
    id: "rv-health-query",
    input: "帮我看看今天是什么日型 我该做什么训练 还有补剂方面有什么需要注意的",
    expectType: "query",
    expectFields: [],
    desc: "真实语音：健康作息查询",
  },
  {
    id: "rv-voice-module",
    input: "那个Cloud Code上面要加一个中文识别的语音模块 还有Mac mini的麦克风输入好像有问题得修一下 这两个都是本周的事情",
    expectType: ["goal", "unknown"],
    expectFields: [],
    desc: "真实语音：技术开发任务（多任务可能被识别为unknown）",
    ambiguous: true,
  },
  {
    id: "rv-diving-project",
    input: "还有一个新项目要启动就是那个iDriving点me的潜水项目 先调研一下市场 不急但是今天先开个头",
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "真实语音：新项目启动",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// B. 真实图片 OCR 场景（基于用户提到的截图类型）
// ══════════════════════════════════════════════════════════════════════════════

const REAL_OCR = [
  {
    id: "rocr-train-station",
    input: "今天中午12点54分去上海市域铁路调度运营和技能培训基地，距离65米。",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实OCR：地图导航截图（到达时间+地点）",
  },
  {
    id: "rocr-dianping-dinner",
    input: `大众点评 聚餐邀请
店名：望湘园（恒隆广场店）
地址：上海市静安区南京西路1266号恒隆广场6F
时间：2026年3月28日（周五）18:30
包厢：兰亭轩（6-8人）
预订人：老胡
人数：4人
电话：021-6288****`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "真实OCR：大众点评聚餐邀请",
  },
  {
    id: "rocr-court-booking",
    input: `万体馆羽毛球场预约
场地：3号场
日期：2026年3月28日（周五）
时间：09:30-11:30
费用：120元/2小时
预约人：陈斌
电话：138****5678`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    desc: "真实OCR：羽毛球场预约确认",
  },
  {
    id: "rocr-wechat-location",
    input: "陈佳尔 发送了位置\n湖州长潮水库\n浙江省湖州市安吉县\n距你约180km",
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "真实OCR：微信位置分享",
    ambiguous: true,
  },
  {
    id: "rocr-calendar-export",
    input: `周五 3月28日
09:30-11:30 万体馆打羽毛球
12:00-13:00 午饭
14:00-15:30 赛尔夫网络科技开会
18:30-20:00 望湘园聚餐（恒隆广场）`,
    expectType: ["query", "schedule"],
    expectFields: [],
    desc: "真实OCR：日历导出截图（多条日程）",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// C. 多轮真实对话（模拟一天中的碎片式交互）
// ══════════════════════════════════════════════════════════════════════════════

const REAL_FLOWS = [
  {
    id: "rflow-day-planning",
    steps: [
      { input: "今天有什么安排来着 帮我看看", expect: "query" },
      { input: "嗯好的 那上午十点的羽毛球不变 帮我加一下", expect: ["schedule", "update"] },
      { input: "打完球回来以后一点四十五出发去恒隆广场", expect: "schedule" },
      { input: "对了晚上八点要开车去湖州 帮我也记上", expect: "schedule" },
      { input: "等一下 去湖州那个改成七点半出发吧 路上要两个多小时怕来不及", expect: ["update", "correction"] },
    ],
    desc: "真实5轮：早上规划一天行程",
  },
  {
    id: "rflow-task-breakdown",
    steps: [
      { input: "这周有几个重要的事情要跟进", expect: ["goal", "query", "unknown"] },
      { input: "第一个是租赁合同周五之前要签", expect: "goal" },
      { input: "第二个是iHacking的微信认证", expect: "goal" },
      { input: "第三个是周三跟朱的晚饭加电影", expect: "schedule" },
      { input: "还有就是周五的羽毛球和下午开会 这两个帮我都加上", expect: ["schedule", "update", "unknown"] },
      { input: "好差不多了 帮我看看这周的安排全不全", expect: "query" },
    ],
    desc: "真实6轮：拆解本周任务",
  },
  {
    id: "rflow-travel-prep",
    steps: [
      { input: "我周六周日要去湖州出差 帮我安排一下行程", expect: ["schedule", "goal"] },
      { input: "周六早上八点半和小杨去陶牛岭水库看房子", expect: "schedule" },
      { input: "那个是看那个房屋设计的 重点关注消防这块", expect: ["update", "schedule", "unknown"] },
      { input: "中午回长潮水库吃午饭 下午两点见徐镇长", expect: "schedule" },
      { input: "晚上的话没什么安排 早点休息吧 第二天还要开车回来", expect: ["schedule", "goal", "unknown"] },
    ],
    desc: "真实5轮：出差行程逐步安排",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// D. 复杂推理/计算需求（用户真实痛点：需要计算时间/距离）
// ══════════════════════════════════════════════════════════════════════════════

const REASONING_CASES = [
  {
    id: "reason-deadline-back",
    input: "我四点四十五之前必须到那个培训基地 从我家开车大概要半小时 加上可能堵车 你说我几点出门比较好",
    expectType: ["schedule", "query"],
    expectFields: [],
    desc: "推理：截止时间倒推出发时间",
    ambiguous: true,
  },
  {
    id: "reason-conflict-detect",
    input: "我下午两点有个会但是三点又约了人 你看看来不来得及 两个地方一个在浦东一个在静安",
    expectType: ["query", "schedule"],
    expectFields: [],
    desc: "推理：时间冲突检测+地点距离",
    ambiguous: true,
  },
  {
    id: "reason-sleep-warning",
    input: "帮我安排明天晚上十一点跟美国那边开个电话会",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "推理：应提醒触碰睡眠底线（23:00后）",
  },
  {
    id: "reason-meal-conflict",
    input: "明天中午十一点半有个客户来访的会 大概开到一点",
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart", "timeEnd"],
    desc: "推理：覆盖第一顿饭时间（应提醒吃饭）",
  },
  {
    id: "reason-training-aware",
    input: "今天下午两点到四点能不能安排一个会",
    expectType: ["schedule", "query"],
    expectFields: [],
    desc: "推理：今天是普拉提日，下午有训练（应提醒冲突）",
    ambiguous: true,
  },
  {
    id: "reason-multi-stop",
    input: "明天的路线是这样的 先从家到公司开会 然后从公司去浦东见客户 见完客户回家 你帮我把这三段都安排好",
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "推理：多段路线规划",
  },
  {
    id: "reason-week-balance",
    input: "帮我看看这周运动够不够 有没有达到每周两次羽毛球两次无氧的目标",
    expectType: "query",
    expectFields: [],
    desc: "推理：健康目标完成情况查询",
  },
  {
    id: "reason-supplement-time",
    input: "现在该吃什么补剂了 我刚吃完第一顿饭",
    expectType: ["query", "unknown"],
    expectFields: [],
    desc: "推理：补剂时间查询",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// E. 情绪化/随意/超短输入（真实用户碎片化沟通）
// ══════════════════════════════════════════════════════════════════════════════

const CASUAL_CASES = [
  { id: "cas-tired", input: "今天好累啊 明天的安排能不能少一点", expectType: ["query", "unknown"], desc: "情绪+查询", ambiguous: true },
  { id: "cas-cancel-all", input: "算了明天下午的事情都取消吧 我要休息", expectType: "delete", desc: "批量取消" },
  { id: "cas-rush", input: "快帮我查一下三点那个会在哪里开", expectType: "query", desc: "紧急查询" },
  { id: "cas-confirm", input: "周五打球的事情确认了对吧", expectType: "query", desc: "确认某条安排" },
  { id: "cas-vague", input: "那个那个就是之前说的那个事情 帮我跟进一下", expectType: ["goal", "update", "unknown"], desc: "极模糊指代", ambiguous: true },
  { id: "cas-thankyou", input: "好的知道了辛苦了Osborne", expectType: "unknown", desc: "纯致谢" },
  { id: "cas-correction-chain", input: "不是不是 我说的是后天不是明天 你搞错了", expectType: ["correction", "update"], desc: "连续否定纠正", ambiguous: true },
  { id: "cas-add-person", input: "对了刚才那个会议把小王也加上", expectType: ["update", "unknown"], desc: "追加参会人", ambiguous: true },
  { id: "cas-reminder", input: "六点半提醒我吃药", expectType: ["schedule", "goal"], desc: "定时提醒", ambiguous: true },
  { id: "cas-weather-check", input: "看看周末天气怎么样 影响不影响出行", expectType: ["query", "unknown"], desc: "天气查询（超出能力范围）", ambiguous: true },
];

// ══════════════════════════════════════════════════════════════════════════════
// 执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("Wave 4 用户真实风格评估", () => {

  describe("A. 真实口语长段", () => {
    REAL_VOICE.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w4-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("B. 真实图片OCR", () => {
    REAL_OCR.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w4-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("C. 多轮真实对话", () => {
    REAL_FLOWS.forEach(({ id, steps, desc }) => {
      it(desc, async () => {
        const chatId = `w4-${id}-${Date.now()}`;
        for (let i = 0; i < steps.length; i++) {
          const { input, expect: expectType } = steps[i];
          const { body } = await call(input, chatId);
          const r = check(body, expectType);
          record(`${id}-s${i}`, r);
          if (!r.ok) {
            console.log(`  ❌ [${id} step ${i}] "${input.slice(0, 30)}..." → ${body.details?.type} (expected ${expectType})`);
            expect.fail(`step ${i}: ${r.error}`);
          }
        }
      }, 120_000);
    });
  });

  describe("D. 复杂推理/计算", () => {
    REASONING_CASES.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w4-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("E. 情绪化/随意/超短", () => {
    CASUAL_CASES.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w4-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  it("Wave 4 成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 Wave 4 成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   真实语音: ${REAL_VOICE.length} | 真实OCR: ${REAL_OCR.length}`);
    console.log(`   多轮对话: ${REAL_FLOWS.reduce((s, f) => s + f.steps.length, 0)} steps`);
    console.log(`   推理计算: ${REASONING_CASES.length} | 情绪随意: ${CASUAL_CASES.length}`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`WAVE4_SCORE=${rate}`);
  });
});
