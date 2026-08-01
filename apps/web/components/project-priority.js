import PROJ_DATA from "../data/projects.json";
import { DEFAULT_TIMEZONE, localDateISO, shiftedDateISO } from "../lib/i18n/timezone.js";

export const PROJECT_PRIORITY_STORAGE_KEY = "tidecal:project-priority-v2";

export const QUADRANTS = {
  important_urgent: {
    label: "立即处理",
    action: "保护时间 / 亲自推进",
    color: "#e07c6f",
  },
  important_not_urgent: {
    label: "战略推进",
    action: "安排复盘 / 稳定投入",
    color: "#5dafb8",
  },
  not_important_urgent: {
    label: "控制噪音",
    action: "委托 / 批处理",
    color: "#e8a93e",
  },
  not_important_not_urgent: {
    label: "暂缓观察",
    action: "停放 / 低频复盘",
    color: "#8b95a1",
  },
};

export function clampPriorityValue(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function daysUntil(dateIso, now = new Date()) {
  if (!dateIso) return null;
  // 日历日差值（DEFAULT_TIMEZONE 的"今天"到目标日）：正午 UTC 锚点做纯
  // 日期算术，与旧版"到下一个 +08:00 午夜的 ceil"语义完全一致。
  const target = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date(`${localDateISO(DEFAULT_TIMEZONE, now)}T12:00:00Z`);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

export function calculateDeadlinePressure(dueAt, now = new Date()) {
  const days = daysUntil(dueAt, now);
  if (days === null) return 0;
  if (days < 0) return 34;
  if (days === 0) return 30;
  if (days <= 3) return 24;
  if (days <= 7) return 16;
  if (days <= 14) return 9;
  if (days <= 30) return 4;
  return 0;
}

export function calculateStaleReviewPressure(item, now = new Date()) {
  const nextReviewDays = daysUntil(item.nextReviewAt, now);
  if (nextReviewDays === null || nextReviewDays >= 0) return 0;
  return Math.min(18, Math.abs(nextReviewDays) * 3);
}

export function calculateStakeholderHeat(stakeholders = [], now = new Date()) {
  return stakeholders.reduce((sum, stakeholder) => {
    const influence = clampPriorityValue(stakeholder.influence ?? 40);
    const sentimentHeat = stakeholder.sentiment === "blocked" ? 16 : stakeholder.sentiment === "neutral" ? 6 : 0;
    const touchpointDays = daysUntil(stakeholder.nextTouchpointAt, now);
    const touchpointHeat = touchpointDays === null ? 0 : touchpointDays < 0 ? 12 : touchpointDays <= 2 ? 8 : 0;
    return sum + Math.round((influence / 100) * 10) + sentimentHeat + touchpointHeat;
  }, 0);
}

export function deriveQuadrant(importance, urgency) {
  const important = clampPriorityValue(importance) >= 50;
  const urgent = clampPriorityValue(urgency) >= 50;
  if (important && urgent) return "important_urgent";
  if (important) return "important_not_urgent";
  if (urgent) return "not_important_urgent";
  return "not_important_not_urgent";
}

export function derivePriorityTier(score, quadrant) {
  if (quadrant === "important_urgent" || score >= 82) return "P0";
  if (score >= 64) return "P1";
  if (score >= 42) return "P2";
  return "P3";
}

export function enrichProjectPriorityItem(item, now = new Date()) {
  const importanceManual = clampPriorityValue(item.importanceManual);
  const urgencyManual = clampPriorityValue(item.urgencyManual);
  const deadlinePressure = calculateDeadlinePressure(item.dueAt, now);
  const staleReviewPressure = calculateStaleReviewPressure(item, now);
  const stakeholderHeat = Math.min(28, calculateStakeholderHeat(item.stakeholders, now));
  const cooldown = item.status === "parked" ? 10 : item.status === "archived" ? 25 : 0;
  const dynamicUrgency = clampPriorityValue(urgencyManual + deadlinePressure + staleReviewPressure + stakeholderHeat - cooldown);
  const priorityScore = clampPriorityValue(0.62 * importanceManual + 0.28 * dynamicUrgency + 0.1 * stakeholderHeat);
  const quadrant = item.pinnedQuadrant || deriveQuadrant(importanceManual, dynamicUrgency);
  const priorityTier = item.pinnedPriorityTier || derivePriorityTier(priorityScore, quadrant);

  return {
    ...item,
    importanceManual,
    urgencyManual,
    dynamicUrgency,
    deadlinePressure,
    staleReviewPressure,
    stakeholderHeat,
    priorityScore,
    priorityTier,
    quadrant,
  };
}

export function sortProjectPriorityItems(items, now = new Date()) {
  return items
    .map(item => enrichProjectPriorityItem(item, now))
    .sort((a, b) => b.priorityScore - a.priorityScore || b.importanceManual - a.importanceManual || a.title.localeCompare(b.title, "zh-Hans-CN"));
}

function offsetDate(days) {
  return shiftedDateISO(DEFAULT_TIMEZONE, days);
}

export function buildDefaultProjectPriorityItems() {
  return [
    {
      id: "proj-qinglvjian",
      title: PROJ_DATA.name,
      status: "active",
      importanceManual: 88,
      urgencyManual: 78,
      dueAt: PROJ_DATA.end,
      nextReviewAt: offsetDate(2),
      reviewCadenceDays: 7,
      importanceRationale: "现金投入、开业节点和多方协同都较重。",
      urgencyRationale: "已有明确试营业/正式营业窗口。",
      stakeholders: [
        { name: "陈总", role: "合作方", influence: 82, sentiment: "neutral", nextTouchpointAt: offsetDate(2) },
        { name: "朱总", role: "施工/合规", influence: 76, sentiment: "neutral", nextTouchpointAt: offsetDate(4) },
      ],
    },
    {
      id: "proj-osborn-pa",
      title: "OSBORN PA / osbornpa.com",
      status: "active",
      importanceManual: 94,
      urgencyManual: 48,
      nextReviewAt: offsetDate(3),
      reviewCadenceDays: 5,
      importanceRationale: "个人操作系统主线，连接知识、目标、日程和 Agent。",
      urgencyRationale: "重要性高，但应避免被短期紧急感牵着走。",
      stakeholders: [
        { name: "Gil", role: "Owner", influence: 100, sentiment: "supportive", nextTouchpointAt: offsetDate(3) },
      ],
    },
    {
      id: "proj-family-school",
      title: "正阳教育与家庭安排",
      status: "watch",
      importanceManual: 86,
      urgencyManual: 42,
      nextReviewAt: offsetDate(5),
      reviewCadenceDays: 7,
      importanceRationale: "家庭长期收益高，不能被工作流挤压。",
      urgencyRationale: "多数事项可提前安排，避免临期变 P0。",
      stakeholders: [
        { name: "正阳", role: "核心利益相关人", influence: 95, sentiment: "supportive", nextTouchpointAt: offsetDate(5) },
      ],
    },
    {
      id: "proj-low-noise",
      title: "低杠杆临时协调事项",
      status: "watch",
      importanceManual: 34,
      urgencyManual: 66,
      nextReviewAt: offsetDate(7),
      reviewCadenceDays: 14,
      importanceRationale: "多为响应式事务，不应吞掉核心工作块。",
      urgencyRationale: "容易被消息、群聊和他人节奏推高。",
      stakeholders: [
        { name: "外部请求", role: "临时", influence: 45, sentiment: "neutral" },
      ],
    },
  ];
}
