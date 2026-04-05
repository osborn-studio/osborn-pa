// __tests__/eval/wave5.eval.js — Wave 5: 极限压力测试
// 90s+ 意识流语音 / 多人群聊转发 / 连环纠正 / 跨天跨周安排 / 方言口音STT噪音
// 真实中文互联网内容OCR / 15轮马拉松对话 / 隐含意图+反问+省略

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
// A. 90s+ 意识流语音（完全无结构、思维跳跃、自言自语）
// ══════════════════════════════════════════════════════════════════════════════

const STREAM_OF_CONSCIOUSNESS = [
  {
    id: "soc-day-chaos",
    input: `嗯让我想想今天还有些什么事情没做完的首先那个合同的事情律师那边还没回我得催一下然后正阳今天放学好像是四点还是四点半来着要去接他然后接完他以后带他去游泳课五点到六点在那个浦东游泳馆然后回来以后晚饭我来做老婆加班今天回来晚那个菜我中午已经买好了就在冰箱里面然后晚上的话嗯对了八点还有个电话会跟深圳的团队同步一下项目进度大概半小时就行了然后九点以后就可以休息了争取十点半上床不然明天又起不来了`,
    expectType: "schedule",
    expectFields: ["title"],
    desc: "意识流90s：一天剩余安排无标点+思维跳跃",
  },
  {
    id: "soc-week-review",
    input: `这周回顾一下吧周一我记得是去了客户那边谈了一下午结果也没谈出什么结果来周二打了球下午开了两个会周三本来想去体检结果没约上周四在公司写了一天代码还算有产出周五就是今天了上午打球下午还有个会下周的话需要重新约体检然后那个投资方案也要推进了拖了快两周了还有就是正阳的幼升小材料下个月就要交了得抓紧准备`,
    expectType: ["query", "goal", "schedule", "unknown"],
    expectFields: [],
    desc: "意识流60s：周回顾+下周规划混合（极难分类）",
    ambiguous: true,
  },
  {
    id: "soc-emotional-rant",
    input: `哎真的是受不了了今天又被那个客户放鸽子了说好的两点来结果到了三点半人还没到然后来了以后说什么方案要大改我都想骂人了算了不说了明天还得再见一次这次我跟他说好了十点准时不来我就走人然后下午约了老张帮我介绍一个新客户在静安嘉里中心三楼的咖啡厅两点见`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "意识流60s：情绪发泄后安排明天",
  },
  {
    id: "soc-health-mixed",
    input: `嗯我觉得最近的训练节奏有点乱上周只打了一次球无氧也只做了一次这周得补回来你帮我看看这周还有哪天可以加一次无氧最好是下午两点以后的时间段然后补剂的话我这两天好像忘记吃鱼油了得补上今晚睡前记得提醒我吃茶氨酸和镁`,
    expectType: ["query", "goal", "schedule"],
    expectFields: [],
    desc: "意识流45s：健康+训练+补剂混合需求",
    ambiguous: true,
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// B. 多人群聊/转发消息 OCR（不是用户自己说的，是别人的消息截图）
// ══════════════════════════════════════════════════════════════════════════════

const GROUP_CHAT_OCR = [
  {
    id: "gc-work-group",
    input: `项目组群消息（5条未读）

张经理 09:15
今天下午的评审会推迟到明天同一时间，大家注意调整

李工 09:17
收到，明天下午两点对吧

张经理 09:18
对，还是在3楼大会议室

小王 09:20
@陈斌 你明天能来吧？PPT准备好了吗

刘助理 09:25
已重新预订会议室，投影仪和白板都有`,
    expectType: ["schedule", "update"],
    expectFields: [],
    desc: "群聊OCR：多人讨论会议变更（需提取关键信息）",
    ambiguous: true,
  },
  {
    id: "gc-family-group",
    input: `家庭群

妈妈 18:30
周末回来吃饭吗？爸爸想你了

姐姐 18:32
我周六带孩子来，中午到

妈妈 18:33
好的那我准备多一点菜 @陈斌 你呢？

爸爸 18:40
你妈做了你最爱吃的红烧肉，不来算了`,
    expectType: ["schedule", "goal", "unknown"],
    expectFields: [],
    desc: "群聊OCR：家庭群周末聚餐邀请",
    ambiguous: true,
  },
  {
    id: "gc-client-forward",
    input: `------转发自：王总------
时间：昨天 16:42

陈总，关于合作的事情，我们这边讨论了一下，
基本没问题。下周二上午10点，我带团队去你们
公司详谈，请安排一下会议室。

另外合同模板我已经让律师起草了，争取这周
发给你过目。

期待合作顺利 🤝`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "群聊OCR：转发客户消息提取会议安排",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// C. 15 轮马拉松对话（完整半天交互，含情绪变化/计划变更/紧急插入）
// ══════════════════════════════════════════════════════════════════════════════

const MARATHON_FLOW = {
  id: "marathon-halfday",
  steps: [
    { input: "早上好 今天有什么安排", expect: "query" },
    { input: "嗯十点打球对吧 那先这样", expect: ["query", "schedule", "unknown"] },
    { input: "帮我加一个 下午两点赛尔夫那边开会", expect: "schedule" },
    { input: "在哪里来着 好像是杨浦那个办公楼", expect: ["update", "unknown"] },
    { input: "对了中午要不要跟老张吃个饭 十二点吧就在公司附近", expect: "schedule" },
    { input: "算了老张说他有事 午饭取消吧", expect: "delete" },
    { input: "那中午我自己随便吃点 不用安排了", expect: ["unknown", "delete", "goal"] },
    { input: "等一下 刚收到消息 三点有个紧急的电话会", expect: "schedule" },
    { input: "跟下午两点那个会冲突了 你看看怎么调", expect: ["query", "update"] },
    { input: "要不两点的会提前到一点半开 这样三点能赶上电话会", expect: ["update", "correction", "unknown"] },
    { input: "行就这样吧 晚上有什么安排吗", expect: ["query", "update", "unknown"] },
    { input: "没有是吧 那晚上七点去健身房练一下", expect: "schedule" },
    { input: "对了 今天是无氧日还是什么 我不记得了", expect: "query" },
    { input: "好的那就按照无氧日来 练背和肩", expect: ["schedule", "goal", "unknown"] },
    { input: "行了差不多了 帮我整理一下今天的完整安排发我", expect: "query" },
  ],
  desc: "15轮马拉松：完整半天交互（创建/取消/冲突/插入/查询/健康）",
};

// ══════════════════════════════════════════════════════════════════════════════
// D. 跨天跨周复杂日期引用
// ══════════════════════════════════════════════════════════════════════════════

const CROSS_DATE = [
  { id: "cd-next-next", input: "下下周三有个投资人的会 地点待定 先占个位", expectType: "schedule", expectFields: ["title"], desc: "下下周引用" },
  { id: "cd-month-day", input: "四月八号科目三考试 提前一天去考场踩个点", expectType: "schedule", expectFields: ["title", "date"], desc: "绝对日期+提前一天" },
  { id: "cd-every-week", input: "以后每周二和周五上午十点固定打球 帮我排上", expectType: ["schedule", "goal"], expectFields: [], desc: "重复日程设定", ambiguous: true },
  { id: "cd-from-to", input: "四月十八到二十二号陪汪冬冬去福建浙江游 五天", expectType: "schedule", expectFields: ["title", "date"], desc: "跨多天行程+人名" },
  { id: "cd-relative-chain", input: "后天晚上的航班 然后大后天一早到了直接去客户那", expectType: "schedule", expectFields: ["title"], desc: "连续相对日期" },
  { id: "cd-lunar", input: "清明节那天要回老家扫墓 应该是四月四号", expectType: "schedule", expectFields: ["title", "date"], desc: "节假日+阳历推算" },
];

// ══════════════════════════════════════════════════════════════════════════════
// E. Whisper STT 噪音模拟（口音/吞字/同音错字/英文夹杂）
// ══════════════════════════════════════════════════════════════════════════════

const STT_NOISE = [
  { id: "stt-swallow", input: "明天下...三点...那个会...改到...后天", expectType: ["update", "correction"], desc: "STT噪音：吞字断句", ambiguous: true },
  { id: "stt-homophone", input: "我要在明天下午去恒龙广场见老虎", expectType: "schedule", expectFields: ["title", "date"], desc: "STT噪音：恒隆→恒龙，老胡→老虎（同音错字）" },
  { id: "stt-code-switch", input: "帮我book一个明天下午的conference room然后invite老张和小李", expectType: "schedule", expectFields: ["title", "date"], desc: "STT噪音：中英code-switching" },
  { id: "stt-repeat", input: "明天明天就是明天下午两点两点开会开会在三楼三楼的大会议室", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "STT噪音：重复词（语音识别特征）" },
  { id: "stt-filler-extreme", input: "呃就是说那个嗯呃明天那个嗯下午的话呃大概呃三点吧嗯和呃那个嗯老张呃见面呃聊一下那个嗯项目的事情", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "STT噪音：极端语气词密度" },
  { id: "stt-number-mix", input: "27号下午2点到4点在505会议室开产品roadmap的review会议", expectType: "schedule", expectFields: ["title", "date", "timeStart"], desc: "STT：数字+英文混合" },
];

// ══════════════════════════════════════════════════════════════════════════════
// F. 隐含意图/反问/省略/双重否定（最难的语义理解）
// ══════════════════════════════════════════════════════════════════════════════

const IMPLICIT_INTENT = [
  { id: "impl-rhetorical", input: "明天不是要去见客户吗 几点来着", expectType: "query", desc: "反问式查询" },
  { id: "impl-indirect-cancel", input: "明天那个会我觉得没必要开了 浪费时间", expectType: "delete", desc: "间接取消（没说取消但表达不想开）" },
  { id: "impl-reminder-self", input: "千万不能忘了周五之前把合同签了", expectType: ["goal", "schedule"], desc: "自我提醒→目标", ambiguous: true },
  { id: "impl-priority", input: "明天最重要的事情是什么 帮我排个优先级", expectType: "query", desc: "优先级查询" },
  { id: "impl-double-neg", input: "后天的聚餐不是说不去了吗 怎么又要去了", expectType: ["query", "update", "unknown", "schedule", "correction", "delete"], desc: "双重否定+困惑（任何分类均合理）", ambiguous: true },
  { id: "impl-delegate", input: "让小王帮我订一下周五中午的餐厅 四个人 要有包厢", expectType: ["goal", "schedule"], desc: "委托他人办事", ambiguous: true },
  { id: "impl-conditional-chain", input: "如果明天不下雨就去跑步 下雨的话在家做瑜伽 顺便约一下周末的球场", expectType: ["schedule", "goal"], desc: "条件链+附加任务", ambiguous: true },
  { id: "impl-past-tense", input: "昨天跟老王说好了下周三一起去看那个地 帮我记上", expectType: "schedule", expectFields: ["title"], desc: "过去约定→未来日程" },
];

// ══════════════════════════════════════════════════════════════════════════════
// G. 超长结构化输入（邮件/会议纪要/项目brief）
// ══════════════════════════════════════════════════════════════════════════════

const LONG_STRUCTURED = [
  {
    id: "ls-meeting-minutes",
    input: `会议纪要
时间：2026年3月25日 14:00-16:00
地点：公司3楼大会议室
参会人：陈斌、张经理、李工、小王、刘助理
议题：Q1产品复盘
决议：
1. 4月1日前完成Q1复盘报告
2. 4月5日前提交Q2产品规划
3. 下周三14:00再开一次进度同步会
待办：
- 陈斌：整理用户反馈数据
- 张经理：准备预算方案
- 小王：更新产品路线图`,
    expectType: ["schedule", "goal"],
    expectFields: [],
    desc: "会议纪要OCR：多个待办+下次会议",
    ambiguous: true,
  },
  {
    id: "ls-travel-itinerary",
    input: `出差行程单
目的地：北京
日期：2026年4月7日-9日

4/7 周一
07:00 虹桥T2出发 MU5101
09:15 到达首都T3
10:30 国贸大厦A座18楼 与王总团队会议
12:00 午餐（王总安排）
14:00 参观产品展厅
17:00 入住亚朵国贸店

4/8 周二
09:00-17:00 客户公司驻场
18:30 团队晚餐

4/9 周三
09:00-12:00 最终方案讨论
12:30 午餐后出发去机场
15:00 首都T3出发 MU5102
17:15 到达虹桥T2`,
    expectType: "schedule",
    expectFields: ["title", "date"],
    desc: "出差行程单OCR：3天完整行程",
  },
];

// ══════════════════════════════════════════════════════════════════════════════
// 执行
// ══════════════════════════════════════════════════════════════════════════════

describe.skipIf(SKIP)("Wave 5 极限压力测试", () => {

  describe("A. 意识流语音", () => {
    STREAM_OF_CONSCIOUSNESS.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 45_000);
    });
  });

  describe("B. 群聊/转发OCR", () => {
    GROUP_CHAT_OCR.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("C. 15轮马拉松", () => {
    it(MARATHON_FLOW.desc, async () => {
      const chatId = `w5-${MARATHON_FLOW.id}-${Date.now()}`;
      for (let i = 0; i < MARATHON_FLOW.steps.length; i++) {
        const { input, expect: expectType } = MARATHON_FLOW.steps[i];
        const { body } = await call(input, chatId);
        const r = check(body, expectType);
        record(`${MARATHON_FLOW.id}-s${i}`, r);
        if (!r.ok) {
          console.log(`  ❌ [marathon step ${i}] "${input.slice(0, 30)}..." → ${body.details?.type} (expected ${expectType})`);
          expect.fail(`step ${i}: ${r.error}`);
        }
      }
    }, 180_000);
  });

  describe("D. 跨天跨周日期", () => {
    CROSS_DATE.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("E. STT噪音模拟", () => {
    STT_NOISE.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("F. 隐含意图/反问/省略", () => {
    IMPLICIT_INTENT.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 30_000);
    });
  });

  describe("G. 超长结构化输入", () => {
    LONG_STRUCTURED.forEach(({ id, input, expectType, expectFields = [], desc, ambiguous }) => {
      it(desc, async () => {
        const { body } = await call(input, `w5-${id}-${Date.now()}`);
        const r = check(body, expectType, ambiguous ? [] : expectFields);
        record(id, r);
        if (!r.ok) expect.fail(r.error);
      }, 45_000);
    });
  });

  it("Wave 5 成功率摘要", () => {
    if (stats.total === 0) return;
    const rate = (stats.pass / stats.total * 100).toFixed(1);
    console.log(`\n${"=".repeat(60)}`);
    console.log(`📊 Wave 5 成功率: ${stats.pass}/${stats.total} = ${rate}%`);
    console.log(`   意识流: ${STREAM_OF_CONSCIOUSNESS.length} | 群聊OCR: ${GROUP_CHAT_OCR.length}`);
    console.log(`   马拉松: ${MARATHON_FLOW.steps.length} steps | 跨天日期: ${CROSS_DATE.length}`);
    console.log(`   STT噪音: ${STT_NOISE.length} | 隐含意图: ${IMPLICIT_INTENT.length}`);
    console.log(`   超长结构: ${LONG_STRUCTURED.length}`);
    if (stats.errors.length > 0) {
      console.log(`\n❌ 失败详情:`);
      stats.errors.forEach(e => console.log(`   [${e.id}] ${e.error}`));
    }
    console.log(`${"=".repeat(60)}`);
    console.log(`WAVE5_SCORE=${rate}`);
  });
});
