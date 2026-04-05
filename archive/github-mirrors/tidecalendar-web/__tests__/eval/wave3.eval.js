// __tests__/eval/wave3.eval.js — Wave 3: 极限真实场景
// 60s+ 连续语音流 + 噪音OCR + 10轮对话链 + 方言/typo/emoji混合
// 目标：逼近真实用户行为的极限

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
// 60s+ 超长语音（模拟真实 Whisper 转写，含识别错误、断句问题）
// ══════════════════════════════════════════════════════════════════════════════

const ULTRA_LONG_VOICE = [
  {
    id: "ulv-full-day-messy",
    input: `嗯我想一下啊今天得干些什么呢首先九点钟到公司先把昨天没写完的那个周报给整完了估计要搞到十点然后十点到十一点要跟产品经理还有前端后端一起开一个需求评审会议在三楼那个大会议室中午的话大概十二点跟技术主管老周一起去楼下吃个面然后聊一下这个季度的绩效考核的事情下午一点半的话要线上参加一个跨部门的项目同步会议腾讯会议号我待会找一下然后三点钟的话要去HR那边交一下上个月的报销单据还有请假条四点回来继续写代码争取今天把那个登录模块的bug修完下班之前提交六点半下班然后七点左右到家晚上八点帮正阳辅导一下数学作业大概辅导到九点然后九点到十点自己锻炼一下做做俯卧撑和平板支撑十点半洗澡准备睡觉`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "超长语音90s：全天12件事无标点（模拟Whisper无标点输出）",
  },
  {
    id: "ulv-week-rambling",
    input: `这周比较忙跟你大致说一下安排啊周一就正常上班没什么特别的但是要记得上午给房东转房租三千八就是那个招行卡转过去周二上午十点要和一个新客户见面就是上次老王介绍的那个做跨境电商的在他们公司静安寺那边下午没什么事回公司写代码周三全天出差去苏州坐早上八点的高铁去晚上六点多的高铁回来在苏州要去两个地方一个是工业园区的合作方另一个是相城区那个工厂周四的话上午去体检预约了华东医院的那个套餐早上要空腹下午正常上班周五的话下午请了半天假要去学校开家长会正阳的班主任说有些事情要聊一下`,
    expectType: "schedule",
    expectFields: ["title"],
    desc: "超长语音75s：一周安排碎碎念无标点",
  },
  {
    id: "ulv-goals-stream",
    input: `最近想了很多事情要做的跟你说一下吧第一个最重要的就是投资方案要在四月十五号之前搞定这个是跟合伙人一起的不能拖第二个是四月初要带老婆去做一次全面体检我们俩都拖了一年多了第三个就是正阳的幼升小材料要开始准备了五月就要交各种证件复印件什么的第四个是驾照科目三约了四月八号考试但我就练了两次得赶紧找教练约时间第五个是老家那个装修的事情要跟设计师定方案了一直在拖第六个是那个投资移民的材料也要开始准备了律师说越早越好第七个就是今年想考个PMP证书提升一下自己第八个是每个月至少读两本书这个月才读了一本得加油了`,
    expectType: "goal",
    expectFields: ["text", "column"],
    desc: "超长语音60s：八个目标一口气说完",
  },
  {
    id: "ulv-whisper-errors",
    input: `明天的话呃下午那个呃两点半吧就是跟那个呃张总不是张总是王总啊对王总就是那个呃深圳来的那个客户然后在我们公司那个呃三楼的大会议室见面然后要准备一下PPT什么的嗯对了还有就是那个晚上的话嗯大概七点吧和和老婆一起去那个嗯叫什么来着就是那个日料店在万象城三楼的那家上次去过的觉得还不错`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "语音45s：大量嗯呃语气词+自我纠正",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 噪音 OCR（识别错误、格式混乱、多语言、部分遮挡）
// ══════════════════════════════════════════════════════════════════════════════

const NOISY_OCR = [
  {
    id: "ocr-partial-ticket",
    input: `...票票 电子
影片：封神第三部
影城：万达 角场
日期：2026/3/29 19:2O
厅号：IMAX
座位：8排12
...码：8827 6654`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "OCR：部分遮挡的电影票（缺字、O/0混淆）",
  },
  {
    id: "ocr-mixed-lang-receipt",
    input: `BOOKING CONFIRMATION
Hilton Shanghai Hongqiao
入住 Check-in: 2026-04-01 14:00
退房 Check-out: 2026-04-03 12:00
房型 Room: Deluxe King 豪华大床房
Guest: CHEN BIN
Confirmation#: HLT892736451
Total: CNY 2,688.00 (含早)`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "OCR：酒店预订确认（中英混排）",
  },
  {
    id: "ocr-handwritten-messy",
    input: `3/28 周五
上午 - 银行 工商银行南京西路支行
下午2:00 - 签约 重要
晚上 - 和老张吃饭
备注：带身份证、公章、营业执照副本`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "OCR：手写便签（多条日程，取第一条）",
  },
  {
    id: "ocr-wechat-forwarded",
    input: `------转发消息------
来自：张助理
时间：14:32

@陈斌 提醒您：
明天（周三）上午10:00
地点：B栋5楼 总裁办公室
事项：年度预算讨论
参会：CEO、CFO、各部门负责人
请准备去年Q4和今年Q1的数据对比

——————
以上消息由张助理转发`,
    expectType: "schedule",
    expectFields: ["title", "date", "timeStart"],
    desc: "OCR：微信转发消息截图（多层格式）",
  },
  {
    id: "ocr-screenshot-calendar-conflict",
    input: `Google Calendar
周四 3月27日

09:00-10:00  团队站会 📍3F
10:00-11:30  产品评审 📍大会议室  ⚠️与下条冲突
10:30-12:00  客户拜访 📍来访者登记
13:00-14:00  午休
14:00-16:00  技术架构讨论 📍线上
18:00-20:00  公司团建 📍外滩某餐厅`,
    expectType: ["query", "schedule"],
    expectFields: [],
    desc: "OCR：日历截图有时间冲突标记",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 10轮极限对话链（模拟一整个上午的断续交流）
// ══════════════════════════════════════════════════════════════════════════════

const MARATHON_FLOWS = [
  {
    id: "flow-morning-marathon",
    steps: [
      { input: "早上好，今天有什么安排来着", expect: "query" },
      { input: "哦对了先帮我加一个，上午十点和小李开会", expect: "schedule" },
      { input: "在三楼会议室", expect: ["update", "schedule", "unknown"] },
      { input: "然后下午两点要去银行办事", expect: "schedule" },
      { input: "等一下，上午那个会改到十点半吧", expect: ["update", "correction"] },
      { input: "帮我看看下午还有没有别的安排", expect: "query" },
      { input: "那三点以后去健身房", expect: "schedule" },
      { input: "算了健身房不去了太累了", expect: "delete" },
      { input: "这周还有什么目标没完成的", expect: "query" },
      { input: "好的我知道了，没别的事了谢谢", expect: "unknown" },
    ],
    desc: "10轮对话：完整一上午的交互（创建/修改/查询/取消/目标查询）",
  },
  {
    id: "flow-travel-plan",
    steps: [
      { input: "下周一到周三要出差去北京帮我安排一下", expect: ["schedule", "goal"] },
      { input: "周一早上七点虹桥飞首都的航班", expect: "schedule" },
      { input: "到了以后十点半在国贸和王总开会", expect: "schedule" },
      { input: "对了我把机票截图发你：东方航空MU5101 上海虹桥T2 07:00-09:15 北京首都T3 经济舱25A", expect: "schedule" },
      { input: "周二全天在客户公司不用安排了", expect: ["schedule", "goal", "unknown", "update", "delete"] },
      { input: "周三中午十二点的飞机回来", expect: "schedule" },
      { input: "等等周三那个航班改成下午两点的吧，中午来不及", expect: ["update", "correction"] },
    ],
    desc: "7轮对话：出差行程规划（语音+图片+修改）",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 极端语言用例（方言味、网络用语、情绪化、超短/超长）
// ══════════════════════════════════════════════════════════════════════════════

const EXTREME_LANG = [
  { id: "xl-emoji-heavy", input: "明天下午3点🕐 跟老王👨‍💼在星巴克☕️聊项目📊 大概1小时⏰", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "emoji密集输入" },
  { id: "xl-typo-pinyin", input: "mingtian xiawu san dian kaihui", expectType: ["schedule", "unknown"], desc: "拼音输入（拼音未转中文）", ambiguous: true },
  { id: "xl-super-short", input: "约", expectType: ["goal", "schedule", "unknown"], desc: "单字输入", ambiguous: true },
  { id: "xl-angry", input: "操他妈的明天那个破会能不能取消了我真的不想去烦死了", expectType: "delete", desc: "情绪化脏话+取消" },
  { id: "xl-formal-email", input: "尊敬的陈总：兹定于2026年4月2日（星期三）下午14:00-16:00在公司15楼第一会议室召开2026年第一季度经营分析会议，届时请您拨冗出席。如有变动，另行通知。此致敬礼 行政部 张明 2026年3月24日", expectType: "schedule", expectFields: ["title", "date", "timeStart", "timeEnd"], desc: "正式邮件/通知格式" },
  { id: "xl-voice-to-text-noise", input: "那个 嗯 就是 那个 明天 嗯 对 明天下午 那个 就是 三点吧 三点 嗯 开会 对 开会", expectType: "schedule", expectFields: ["title", "timeStart"], desc: "极端语气词噪音（每隔两字一个嗯那个）" },
  { id: "xl-time-ambiguous", input: "下午三四点的样子来公司找我聊聊", expectType: "schedule", expectFields: ["title"], desc: "模糊时间（三四点）" },
  { id: "xl-conditional", input: "如果明天不下雨的话早上去跑步，下雨就在家做瑜伽", expectType: ["schedule", "goal"], desc: "条件句安排", ambiguous: true },
  { id: "xl-reference-person", input: "和上次一样的时间地点，还是跟老张", expectType: ["schedule", "update", "unknown"], desc: "纯指代（无具体信息）", ambiguous: true },
  { id: "xl-multi-lang", input: "明天的standup改到10:30，after lunch有个design review，然后EOD前把PR merge一下", expectType: ["schedule", "update"], expectFields: [], desc: "中英职场混合语", ambiguous: true },
  { id: "xl-date-formats", input: "26年4月1号 下午14点 世博展览馆 H3馆 人工智能博览会", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "非标准日期格式（26年）" },
  { id: "xl-sarcasm", input: "哦太好了明天又要加班到十点真是开心死了", expectType: "schedule", expectFields: ["title"], desc: "反讽语气（但有实际信息）" },
];

// ══════════════════════════════════════════════════════════════════════════════
// 执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("Wave 3 极限评估", () => {

  describe("超长语音（60s+无标点）", () => {
    ULTRA_LONG_VOICE.forEach(({ id, input, expectType, expectFields = [], desc }) => {
      it(desc, async () => {
        const { body } = await call(input, `w3-${id}-${Date.now()}`);
        const r = check(body, expectType, expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 45_000);
    });
  });

  describe("噪音OCR（识别错误/遮挡/混排）", () => {
    NOISY_OCR.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w3-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("10轮极限对话链", () => {
    MARATHON_FLOWS.forEach(({ id, steps, desc }) => {
      it(desc, async () => {
        const chatId = `w3-${id}-${Date.now()}`;
        for (let i = 0; i < steps.length; i++) {
          const { input, expect: expectType } = steps[i];
          const { body } = await call(input, chatId);
          const r = check(body, expectType);
          record(`${id}-s${i}`, r);
          if (!r.ok) {
            console.log(`  ❌ [${id} step ${i}] "${input.slice(0,25)}..." → ${body.details?.type} (expected ${expectType})`);
            expect.fail(`step ${i}: ${r.error}`);
          }
        }
      }, 120_000);
    });
  });

  describe("极端语言用例", () => {
    EXTREME_LANG.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w3-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  it("Wave 3 成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 Wave 3 成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   超长语音: ${ULTRA_LONG_VOICE.length} | 噪音OCR: ${NOISY_OCR.length}`);
    console.log(`   对话链: ${MARATHON_FLOWS.reduce((s,f)=>s+f.steps.length,0)} steps | 极端语言: ${EXTREME_LANG.length}`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`WAVE3_SCORE=${rate}`);
  });
});
