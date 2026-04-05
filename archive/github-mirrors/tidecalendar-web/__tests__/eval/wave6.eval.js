// __tests__/eval/wave6.eval.js — Wave 6: 超长混合压力测试
// 1-2 分钟连续语音（噪音+计算+中英混合+情绪+多任务）
// 语音→图片插入→继续语音的断续对话链
// 目标：从长段输入中正确提取并分类到日程/目标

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
// A. 2 分钟级超长混合语音（最极端的真实场景）
// ══════════════════════════════════════════════════════════════════════════════

const ULTRA_MIX = [
  {
    id: "um-full-day-chaos",
    input: `好我跟你过一下今天一整天的安排哈首先早上的话因为今天是周二嘛所以是羽毛球日对吧九点半之前到万体馆那边先热一下身十点准时开始打然后大概打到十一点四十五吧因为今天那个教练说可能要多练一下反手球完了以后洗个澡换个衣服大概十二点十五出来然后直接drive to那个恒隆广场因为一点钟约了一个lunch meeting是和那个从深圳来的李总就是上次老王介绍的那个做cross border e-commerce的他带了两个人过来所以我得early一点到因为要选个好一点的位子嗯那个在六楼的意大利餐厅叫什么来着好像是Isola还是什么的算了到了再找然后这个lunch大概一个半小时到两点半吧差不多了以后呢三点钟要赶回公司因为有一个all hands meeting张经理说很重要是关于Q2 planning的不能缺席的这个大概开到五点嗯对了对了四点十五的时候我要提前出来五分钟打一个电话给我律师催一下那个合同的事情再回去继续开会嗯五点结束以后回家的路上顺便去一下那个盒马买点菜因为今天晚上我来做饭老婆加班回来晚六点到家以后先做饭然后七点吃饭七点半开始辅导正阳做作业大概辅导到八点半九点这样吧然后九点以后我自己看会儿书争取十点半上床睡觉对了今天的supplement不要忘了球后补蛋白和碳水然后第一顿饭的时候FANCL和鱼油睡前茶氨酸`,
    expectType: "schedule",
    expectFields: ["title", "timeStart"],
    desc: "超长2min：全天12件事+中英混合+补剂提醒+时间推算",
  },
  {
    id: "um-week-mixed",
    input: `嗯这周的事情有点多跟你捋一下哈周一已经过了就不说了主要说后面的今天周二打球已经安排了不多说了明天周三的话上午没什么特别的就在公司处理邮件和代码但是下午一点半有个普拉提课在那个静安的工作室三点半下课以后要赶去浦东因为四点有个meeting是跟那个fintech startup的CEO谈合作的事情在他们office就在陆家嘴那边嗯张江那边也有一个event但是时间冲突了就不去了周四的话是无氧日上午正常上班下午两点半练无氧练到三点十分然后三点半有一个conference call跟美国那边的team sync一下是关于那个AI project的进度嗯因为时差的关系他们那边是早上所以我们这边下午晚上的话六点跟老婆出去吃个饭因为是我们的anniversary哈哈在外滩那个Ultraviolet订了位子哈不是Ultraviolet太贵了是旁边那个什么Mr and Mrs Bund吧周五上午打球照常下午两点赛尔夫那边开会然后周末的话周六带正阳去科技馆因为他学校有个assignment要观察昆虫什么的周日rest day在家休息`,
    expectType: "schedule",
    expectFields: ["title"],
    desc: "超长90s：一周7天安排+中英混合+自我纠正+幽默",
  },
  {
    id: "um-project-dump",
    input: `最近手上的项目太多了我理一下第一个是最重要的就是那个投资方案四月十五号之前必须定稿这个是priority one不能再拖了第二个是iHacking点me的微信认证这个本来应该上周搞定的但是那个认证主体的问题一直没解决得找个时间跟刘律师聊一下第三个是idiving点me就是那个潜水的小程序刚刚启动现在在MVP阶段需要这周之内把产品需求文档写完第四个是Cloud Code的语音模块中文识别那块还有问题Mac mini的麦克风输入也需要debug第五个是正阳幼升小的材料五月份要交但是有些证件还没办需要去居委会和街道办跑一趟第六个是老家装修的事情设计师出了三套方案要挑一个但是我一直没时间看第七个是那个PMP考试的事情报了名但是一直没开始复习教材都还没翻几页第八个是每个月至少读两本书这个月才读了半本得加油了哎最后一个就是湖州水库那边的房子设计方案消防验收的问题要跟小杨再对一下`,
    expectType: "goal",
    expectFields: ["text"],
    desc: "超长90s：九个项目/目标一口气dump",
  },
  {
    id: "um-emotional-planning",
    input: `哎今天真的是破纪录的累从早上七点忙到现在晚上八点了都还有一堆事没做完算了先不想那么多了跟你说一下明天的安排吧明天的话嗯不对先说一下今天剩下还要做的事情第一个是给李总发一封follow up的email把今天meeting的key takeaways总结一下然后附上我们的proposal第二个是check一下正阳的作业有没有做完他今天好像有一个数学测验明天第三个是把那个FANCL和鱼油吃了今天忘了嗯好明天的安排首先九点到公司先处理urgent的邮件十点有个一对一跟张经理做quarterly review然后十一点到十二点空着可以写代码下午的话一点半开始有三个back to back的meetings一直开到四点半太恐怖了然后五点赶紧撤下班回家因为明天要早一点做饭正阳说想吃红烧排骨`,
    expectType: ["schedule", "goal", "update"],
    expectFields: [],
    desc: "超长90s：情绪化+今天剩余+明天规划+中英混合+家庭",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// B. 语音→图片→语音断续对话链（模拟真实 Telegram 交互节奏）
// ══════════════════════════════════════════════════════════════════════════════

const VOICE_IMAGE_FLOWS = [
  {
    id: "vif-dinner-plan",
    steps: [
      { input: "周五晚上想跟老胡他们吃个饭 你帮我找找之前那个餐厅的信息", expect: ["schedule", "goal", "query"] },
      { input: "大众点评 预订确认\n望湘园（恒隆广场店）\n静安区南京西路1266号恒隆广场6F\n2026年3月28日 周五 18:30\n包厢：兰亭轩 6-8人\n预订人：陈斌", expect: "schedule" },
      { input: "嗯对就是这个帮我存上 然后提醒我提前十五分钟出发", expect: ["schedule", "update", "unknown"] },
      { input: "对了把老张和小李也叫上 一共六个人", expect: ["update", "unknown"] },
    ],
    desc: "4轮：语音开头→大众点评截图→语音确认→追加人数",
  },
  {
    id: "vif-travel-booking",
    steps: [
      { input: "下周一要去北京出差 机票已经订好了 我截图给你", expect: ["schedule", "goal"] },
      { input: "东方航空 MU5101\n2026年3月31日 周一\n上海虹桥T2 07:00 → 北京首都T3 09:15\n经济舱 25A 靠窗\n旅客：陈斌", expect: "schedule" },
      { input: "到了北京以后十点半在国贸跟王总开会 帮我也加上", expect: "schedule" },
      { input: "酒店也订了 发你看看\nHilton Beijing Wangfujing\nCheck-in: 2026-03-31 14:00\nCheck-out: 2026-04-02 12:00\nDeluxe King Room\nConfirmation: HLT2026033199", expect: ["schedule", "update", "goal", "unknown"] },
      { input: "周二的安排还没确定 先空着吧 周三中午飞回来", expect: ["schedule", "unknown", "goal"] },
      { input: "回程的机票还没订 帮我记一下要订周三中午的航班", expect: ["goal", "schedule", "unknown"] },
    ],
    desc: "6轮：出差规划（语音→机票截图→语音→酒店截图→语音→待办）",
  },
  {
    id: "vif-kid-activity",
    steps: [
      { input: "正阳周六有个钢琴比赛 具体信息在他们老师发的那个通知里", expect: ["schedule", "goal", "unknown", "query"] },
      { input: "少年宫钢琴比赛通知\n时间：2026年3月29日（周六）上午9:00\n地点：上海少年宫音乐厅（3楼）\n地址：静安区南京西路325号\n选手签到：8:30前\n比赛顺序：第12号\n注意事项：请穿正装，自带乐谱", expect: "schedule" },
      { input: "那八点就得从家里出发 你帮我算一下从九哥上郡到少年宫开车多久", expect: ["schedule", "query"] },
      { input: "比赛完以后大概十一点吧 带他去万达吃个午饭 下午去科技馆 他有个昆虫观察的作业", expect: "schedule" },
    ],
    desc: "4轮：孩子比赛（语音→通知截图→时间计算→后续安排）",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// C. 混合噪音+逻辑推理+计算的单条长输入
// ══════════════════════════════════════════════════════════════════════════════

const MIXED_REASONING = [
  {
    id: "mr-time-calc",
    input: "嗯我现在在公司对吧然后五点半下班开车回家大概四十分钟那就六点十分到家然后要做饭大概要一个小时七点十分吃饭吃到七点半然后七点半到八点半辅导正阳做作业你帮我把晚上的安排从六点十分开始都给我排好",
    expectType: "schedule",
    expectFields: ["title"],
    desc: "时间推算链：连续4个时间段递推",
  },
  {
    id: "mr-conflict-resolve",
    input: "明天下午我有三个meeting两点李总三点张总三点半刘总你帮我看看有没有overlap的然后帮我调一下让他们不冲突最好每个之间留十五分钟buffer",
    expectType: ["schedule", "query"],
    expectFields: [],
    desc: "冲突检测+自动调整建议",
    ambiguous: true,
  },
  {
    id: "mr-distance-estimate",
    input: "我周三早上要从公司出发先去浦东机场送老婆然后从浦东再drive到松江的那个工厂开会你帮我估算一下时间飞机是十点半起飞也就是说我最晚八点半要到浦东机场那我几点从公司出发",
    expectType: ["schedule", "query"],
    expectFields: [],
    desc: "多段路程时间估算",
    ambiguous: true,
  },
  {
    id: "mr-budget-time",
    input: "这周还剩两个工作日就是今天和明天我手上还有五个task没做完分别是合同review大概要两小时PPT准备一小时数据分析三小时代码修bug两小时还有一个email follow up半小时你帮我看看来不来得及都做完还是得take一些到下周",
    expectType: ["query", "goal"],
    expectFields: [],
    desc: "工时预算计算+优先级排序",
    ambiguous: true,
  },
  {
    id: "mr-weather-conditional",
    input: "周末的安排得看天气如果不下雨的话周六上午去打球下午带正阳去公园如果下雨的话就改成室内游泳馆然后周日不管什么天气都在家休息但是如果周六打了球的话周日就做恢复如果没打球周日可以去健身房练一下",
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "条件分支安排（多层if-else）",
    ambiguous: true,
  },
  {
    id: "mr-priority-rank",
    input: "帮我排一下接下来三件最重要的事第一是那个投资方案因为四月十五号deadline第二是正阳幼升小的材料五月交但要提前准备第三是这周五的合同签署不能黄了这三个的优先级你帮我排一下然后分配到这周和下周的时间表里",
    expectType: ["goal", "query", "schedule", "unknown"],
    expectFields: [],
    desc: "优先级排序+时间分配（极复杂多意图）",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// D. 20 轮超级马拉松对话（模拟一整天的碎片交互）
// ══════════════════════════════════════════════════════════════════════════════

const SUPER_MARATHON = {
  id: "super-marathon",
  steps: [
    // 早上
    { input: "早", expect: "unknown" },
    { input: "今天什么日型来着 是不是打球", expect: "query" },
    { input: "好的那十点打球 先这样", expect: ["schedule", "unknown"] },
    { input: "帮我看看今天还有什么安排", expect: "query" },
    // 上午打球前
    { input: "教练说今天换到五号场地了 帮我note一下", expect: ["update", "unknown"] },
    { input: "球拍忘带了 要回家拿 晚十五分钟到", expect: ["update", "unknown"] },
    // 中午
    { input: "球打完了 现在十二点 要不要跟老张吃个饭", expect: ["schedule", "goal", "query"] },
    { input: "算了他在浦东太远了 自己吃吧", expect: ["unknown", "delete"] },
    // 下午
    { input: "下午两点的会是在哪来着", expect: "query" },
    { input: "好的 那一点半出发 帮我设个提醒", expect: ["schedule", "goal"] },
    { input: "刚收到邮件 三点半还有个紧急的电话会要加上", expect: "schedule" },
    { input: "两点的会能不能提前半小时 一点半开始 这样不耽误三点半的", expect: ["update", "correction"] },
    // 傍晚
    { input: "终于开完了 今天真累 先回家", expect: "unknown" },
    { input: "路上顺便买点水果 老婆让我买草莓和蓝莓", expect: ["goal", "schedule"] },
    { input: "六点到家 做饭吃饭 然后辅导正阳作业", expect: "schedule" },
    // 晚上
    { input: "作业辅导完了 现在九点 今晚补剂吃了没 茶氨酸和镁", expect: ["query", "unknown"] },
    { input: "明天有什么重要的事情", expect: "query" },
    { input: "帮我加一个明天上午十点的电话 跟刘律师聊合同", expect: "schedule" },
    { input: "好的差不多了 准备睡觉了 晚安Osborne", expect: "unknown" },
  ],
  desc: "19轮超级马拉松：完整一天从早到晚（打球/开会/买菜/辅导/补剂/规划明天）",
};

// ══════════════════════════════════════════════════════════════════════════════
// E. 极端STT错误+方言影响（Whisper中文识别常见问题）
// ══════════════════════════════════════════════════════════════════════════════

const EXTREME_STT = [
  { id: "estt-shanghainese", input: "明朝下午去恒隆广场额 帮我弄一下子好伐", expectType: ["schedule", "goal"], desc: "沪语影响：明朝=明天，额=的，好伐=好吧", ambiguous: true },
  { id: "estt-fast-speech", input: "明下三去星巴约老王聊项", expectType: ["schedule", "goal"], desc: "快语吞字：明天下午三点去星巴克约老王聊项目", ambiguous: true },
  { id: "estt-background-noise", input: "（地铁报站声）...下午...点...在...厅...会...", expectType: ["schedule", "unknown"], desc: "地铁噪音：大量丢失", ambiguous: true },
  { id: "estt-mixed-numbers", input: "三月twenty eight号也就是下周五afternoon两点thirty在five zero five会议室product review", expectType: "schedule", expectFields: ["title"], desc: "中英数字混杂" },
  { id: "estt-wrong-char", input: "明天去很龙广场三搂的一大利餐厅跟里总吃五餐", expectType: "schedule", expectFields: ["title", "date"], desc: "多处同音替换：恒隆/楼/意大利/李/午" },
];

// ══════════════════════════════════════════════════════════════════════════════
// 执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("Wave 6 超长混合压力测试", () => {

  describe("A. 2分钟级超长混合语音", () => {
    ULTRA_MIX.forEach(({ id, input, expectType, expectFields = [], desc }) => {
      it(desc, async () => {
        const { body } = await call(input, `w6-${id}-${Date.now()}`);
        const r = check(body, expectType, expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 60_000);
    });
  });

  describe("B. 语音→图片→语音断续链", () => {
    VOICE_IMAGE_FLOWS.forEach(({ id, steps, desc }) => {
      it(desc, async () => {
        const chatId = `w6-${id}-${Date.now()}`;
        for (let i = 0; i < steps.length; i++) {
          const { input, expect: expectType } = steps[i];
          const { body } = await call(input, chatId);
          const r = check(body, expectType);
          record(`${id}-s${i}`, r);
          if (!r.ok) {
            console.log(`  ❌ [${id} step ${i}] "${input.slice(0, 35)}..." → ${body.details?.type} (expected ${expectType})`);
            expect.fail(`step ${i}: ${r.error}`);
          }
        }
      }, 120_000);
    });
  });

  describe("C. 混合推理计算", () => {
    MIXED_REASONING.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w6-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("D. 19轮超级马拉松", () => {
    it(SUPER_MARATHON.desc, async () => {
      const chatId = `w6-${SUPER_MARATHON.id}-${Date.now()}`;
      for (let i = 0; i < SUPER_MARATHON.steps.length; i++) {
        const { input, expect: expectType } = SUPER_MARATHON.steps[i];
        const { body } = await call(input, chatId);
        const r = check(body, expectType);
        record(`marathon-s${i}`, r);
        if (!r.ok) {
          console.log(`  ❌ [marathon step ${i}] "${input.slice(0, 30)}..." → ${body.details?.type} (expected ${expectType})`);
          expect.fail(`step ${i}: ${r.error}`);
        }
      }
    }, 240_000);
  });

  describe("E. 极端STT错误", () => {
    EXTREME_STT.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w6-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  it("Wave 6 成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 Wave 6 成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   超长混合: ${ULTRA_MIX.length} | 语音图片链: ${VOICE_IMAGE_FLOWS.reduce((s, f) => s + f.steps.length, 0)} steps`);
    console.log(`   混合推理: ${MIXED_REASONING.length} | 超级马拉松: ${SUPER_MARATHON.steps.length} steps`);
    console.log(`   极端STT: ${EXTREME_STT.length}`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`WAVE6_SCORE=${rate}`);
  });
});
