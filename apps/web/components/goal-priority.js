import { derivePriorityTier, deriveQuadrant, clampPriorityValue } from "./project-priority";

export const GOAL_PRIORITY_NOTE_MARKER = "osborn:goal-priority";
export const DEFAULT_GOAL_PRIORITY = {
  importanceManual: 50,
  urgencyManual: 35,
};

export const GOAL_PRIORITY_RANK = { P0: 4, P1: 3, P2: 2, P3: 1 };
export const GOAL_TIME_RANK = {
  inbox: 0,
  today: 1,
  tomorrow: 2,
  this_week: 3,
  next_week: 4,
  this_month: 5,
  next_month: 6,
  this_year: 7,
  lifetime: 8,
};

function markerRegex() {
  return new RegExp(`\\n?<!--\\s*${GOAL_PRIORITY_NOTE_MARKER}\\s+({[\\s\\S]*?})\\s*-->\\n?`, "m");
}

export function parseGoalPriorityNote(note = "") {
  const match = String(note || "").match(markerRegex());
  if (!match) return null;
  try {
    const raw = JSON.parse(match[1]);
    return {
      importanceManual: clampPriorityValue(raw.importanceManual ?? raw.importance),
      urgencyManual: clampPriorityValue(raw.urgencyManual ?? raw.urgency),
    };
  } catch {
    return null;
  }
}

export function stripGoalPriorityNote(note = "") {
  return String(note || "").replace(markerRegex(), "").trim();
}

export function upsertGoalPriorityNote(note = "", priority = {}) {
  const body = stripGoalPriorityNote(note);
  const data = {
    importanceManual: clampPriorityValue(priority.importanceManual ?? priority.importance ?? DEFAULT_GOAL_PRIORITY.importanceManual),
    urgencyManual: clampPriorityValue(priority.urgencyManual ?? priority.urgency ?? DEFAULT_GOAL_PRIORITY.urgencyManual),
  };
  const marker = `<!-- ${GOAL_PRIORITY_NOTE_MARKER} ${JSON.stringify(data)} -->`;
  return body ? `${body}\n\n${marker}` : marker;
}

export function enrichGoalPriority(goal) {
  const parsed = parseGoalPriorityNote(goal?.note);
  const importanceManual = clampPriorityValue(parsed?.importanceManual ?? DEFAULT_GOAL_PRIORITY.importanceManual);
  const urgencyManual = clampPriorityValue(parsed?.urgencyManual ?? DEFAULT_GOAL_PRIORITY.urgencyManual);
  const priorityScore = clampPriorityValue(0.62 * importanceManual + 0.38 * urgencyManual);
  const quadrant = deriveQuadrant(importanceManual, urgencyManual);
  const priorityTier = derivePriorityTier(priorityScore, quadrant);
  return {
    ...goal,
    importanceManual,
    urgencyManual,
    dynamicUrgency: urgencyManual,
    priorityScore,
    priorityTier,
    quadrant,
    timeBucket: goal?.column || "inbox",
  };
}

export function compareGoalPriority(a, b) {
  const tierDelta = (GOAL_PRIORITY_RANK[b.priorityTier] || 0) - (GOAL_PRIORITY_RANK[a.priorityTier] || 0);
  if (tierDelta) return tierDelta;
  if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
  if (b.importanceManual !== a.importanceManual) return b.importanceManual - a.importanceManual;
  return String(a.text || "").localeCompare(String(b.text || ""), "zh-Hans-CN");
}

export function sortGoalsForBoard(goals = []) {
  return [...goals].map(enrichGoalPriority).sort(compareGoalPriority);
}

export function sortGoalsForPriorityList(goals = [], sortMode = "priority") {
  const enriched = [...goals].map(enrichGoalPriority);
  return enriched.sort((a, b) => {
    if (sortMode === "importance") return b.importanceManual - a.importanceManual || compareGoalPriority(a, b);
    if (sortMode === "urgency") return b.dynamicUrgency - a.dynamicUrgency || compareGoalPriority(a, b);
    if (sortMode === "time") return (GOAL_TIME_RANK[a.timeBucket] ?? 99) - (GOAL_TIME_RANK[b.timeBucket] ?? 99) || compareGoalPriority(a, b);
    return compareGoalPriority(a, b);
  });
}
