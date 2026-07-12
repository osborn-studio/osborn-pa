import { assessRain, assessRecovery, completenessLevel } from './rules.js';
import { PROTOCOLS, describeProtocol } from './protocols.js';

const SCHEMA_VERSION = 1;

const COMPLETENESS_LABELS = {
  complete: '依据充分',
  partial: '依据较充分',
  limited: '依据有限',
};

function toIsoTimestamp(now) {
  if (now instanceof Date) return now.toISOString();
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString();
  if (typeof now === 'string' && now.length > 0) return new Date(now).toISOString();
  throw new Error('buildDailyDecision requires context.now (Date, number, or ISO string)');
}

function dataEvidence(key, value) {
  return { kind: 'data', key, value };
}

function ruleEvidence(rule, protocol, detail) {
  return { kind: 'rule', rule, protocol, detail: detail || describeProtocol(protocol) };
}

function contextEvidence(source, detail) {
  return { kind: 'context', source, detail };
}

function fallbackEvidence(reason) {
  return { kind: 'fallback', reason };
}

function focusMinutesFromSchedule(scheduleSummary) {
  if (!scheduleSummary || typeof scheduleSummary !== 'object') return null;
  if (typeof scheduleSummary.focusMinutes === 'number') return scheduleSummary.focusMinutes;
  const blocks = Array.isArray(scheduleSummary.blocks) ? scheduleSummary.blocks : [];
  if (blocks.length === 0) return null;
  return blocks.length * 60;
}

function buildTopFocus(context) {
  const goal = Array.isArray(context.goals) && context.goals[0];
  if (goal && typeof goal.title === 'string' && goal.title.length > 0) {
    return `今日聚焦：${goal.title}`;
  }
  const priority = context.lifeReason && context.lifeReason.workFocusPriority;
  if (typeof priority === 'string' && priority.length > 0) {
    return `今日聚焦：${priority}`;
  }
  return '今日聚焦：为最重要的一件事留出连续专注时段。';
}

function buildKnowledgeBrief(context) {
  const candidates = Array.isArray(context.knowledgeCandidates) ? context.knowledgeCandidates : [];
  if (candidates.length === 0) {
    return '今日知识简报暂无候选，先专注执行手头的一件事。';
  }
  const top = candidates.slice(0, 3).map((k) => k.title).filter(Boolean);
  if (top.length === 0) return '今日知识简报暂无标题化候选。';
  return `今日阅读候选：${top.join('、')}。`;
}

function buildScheduleSummary(context) {
  const schedule = context.scheduleSummary || {};
  const blocks = Array.isArray(schedule.blocks) ? schedule.blocks : [];
  return {
    eventCount: blocks.length,
    focusMinutes: focusMinutesFromSchedule(schedule),
    conflicts: typeof schedule.conflicts === 'number' ? schedule.conflicts : 0,
  };
}

function buildWorkFocusDecision(context, completeness) {
  const evidence = [];
  const scheduleSummary = buildScheduleSummary(context);
  if (scheduleSummary.eventCount > 0) {
    evidence.push(dataEvidence('scheduleEvents', scheduleSummary.eventCount));
  }
  if (scheduleSummary.focusMinutes != null) {
    evidence.push(dataEvidence('focusMinutes', scheduleSummary.focusMinutes));
  }
  const goal = Array.isArray(context.goals) && context.goals[0];
  if (goal) {
    evidence.push(contextEvidence('goal', goal.title || goal.id || 'top goal'));
  }
  if (completeness === 'limited') {
    evidence.push(fallbackEvidence('missing_schedule_or_goals'));
  }
  const confidence = completeness === 'complete' ? 0.75 : completeness === 'partial' ? 0.6 : 0.4;
  const action =
    goal && goal.title
      ? `为「${goal.title}」预留一段不被打断的深度工作时段。`
      : '为最重要的一件事预留一段不被打断的深度工作时段。';
  return {
    category: 'work_focus',
    title: '工作与专注',
    action,
    why: '把最重要的目标放在专注时段，避免被日程碎片消耗。',
    evidence,
    confidence,
    suggestedTarget: {
      kind: 'schedule_block',
      durationMinutes: 90,
      goalId: goal ? goal.id || null : null,
    },
  };
}

function buildTrainingDecision(context, completeness) {
  const recovery = assessRecovery(context.healthSummary);
  const rain = assessRain(context.weatherSummary);
  const evidence = [];

  if (recovery.signals.sleep.known) {
    evidence.push(dataEvidence('sleepMinutes', recovery.signals.sleep.sleepMinutes));
  }
  if (recovery.signals.hrv.known) {
    evidence.push(dataEvidence('hrvMs', recovery.signals.hrv.hrvMs));
  }

  let intensity = 'moderate';
  let location = 'outdoor';
  let action = '按训练基线完成一次中等强度训练。';
  let why = '恢复稳定，可维持既定训练节奏。';

  if (recovery.state === 'strained') {
    intensity = 'recovery';
    action = '把今天调整为恢复日：轻量移动、拉伸或散步。';
    why = '睡眠或 HRV 提示恢复紧张，降低训练强度以保护后续训练质量。';
    evidence.push(
      ruleEvidence('short_sleep_or_low_hrv_recovery', PROTOCOLS.SHORT_SLEEP_RECOVERY),
    );
  } else if (recovery.state === 'strong') {
    intensity = 'hard';
    action = '按计划进行较高强度训练，注意热身与技术。';
    why = '恢复信号良好，可承担较高训练负荷。';
    evidence.push(ruleEvidence('recovery_strong', PROTOCOLS.SHORT_SLEEP_RECOVERY));
  } else if (recovery.state === 'steady') {
    evidence.push(ruleEvidence('recovery_steady', PROTOCOLS.SHORT_SLEEP_RECOVERY));
  }

  if (rain.raining) {
    location = 'indoor';
    action = `${action.replace(/。$/, '')}，并改到室内完成替代动作。`;
    evidence.push(
      ruleEvidence('rain_day_indoor_substitution', PROTOCOLS.RAIN_INDOOR_SUBSTITUTION),
    );
    if (rain.probability != null) {
      evidence.push(dataEvidence('precipitationProbability', rain.probability));
    }
  }

  if (recovery.state === 'unknown') {
    evidence.push(fallbackEvidence('missing_recovery_signals'));
    action = '保持基础活动，等待更完整的恢复信号再安排强度训练。';
    why = '今日恢复信号不足，先采用保守训练安排。';
  }

  if (completeness === 'limited') {
    evidence.push(fallbackEvidence('overall_limited_signals'));
  }

  const confidence =
    recovery.state === 'unknown'
      ? 0.35
      : completeness === 'complete'
        ? 0.75
        : completeness === 'partial'
          ? 0.6
          : 0.45;

  return {
    category: 'training_recovery',
    title: '训练与恢复',
    action,
    why,
    evidence,
    confidence,
    suggestedTarget: {
      kind: 'training_block',
      intensity,
      location,
      durationMinutes: intensity === 'recovery' ? 30 : 60,
    },
  };
}

function buildNutritionDecision(context, completeness) {
  const evidence = [];
  const rules = context.lifeReason && context.lifeReason.nutritionRules;
  if (typeof rules === 'string' && rules.length > 0) {
    evidence.push(contextEvidence('lifeReason.nutritionRules', rules));
  }
  evidence.push(
    ruleEvidence('metabolic_stabilization', PROTOCOLS.METABOLIC_DRIFT_STABILIZE),
  );
  const recovery = assessRecovery(context.healthSummary);
  if (recovery.state === 'strained') {
    evidence.push(
      ruleEvidence('post_short_sleep_nutrition', PROTOCOLS.METABOLIC_DRIFT_STABILIZE, '恢复紧张时优先蛋白质与蔬菜'),
    );
  }
  if (completeness === 'limited') {
    evidence.push(fallbackEvidence('missing_nutrition_signals'));
  }
  const action =
    recovery.state === 'strained'
      ? '午餐先蔬菜与蛋白质，减少精制碳水，全天保持饮水与盐分。'
      : '按 Life Reason 的营养规则安排三餐：蔬菜、蛋白质、水、适量盐。';
  const confidence = completeness === 'limited' ? 0.4 : 0.65;
  return {
    category: 'nutrition_metabolic',
    title: '饮食与代谢营养',
    action,
    why: '稳定血糖与体感能量，让下午的专注时段有更好的基础。',
    evidence,
    confidence,
    suggestedTarget: {
      kind: 'nutrition_plan',
      emphasize: ['vegetables', 'protein', 'water', 'salt'],
    },
  };
}

function buildSleepDecision(context, completeness) {
  const evidence = [];
  const window = context.lifeReason && context.lifeReason.sleepWindow;
  if (window && typeof window === 'object') {
    evidence.push(contextEvidence('lifeReason.sleepWindow', window));
  }
  const recovery = assessRecovery(context.healthSummary);
  evidence.push(ruleEvidence('evening_wind_down', PROTOCOLS.EVENING_WIND_DOWN));

  let action = '按 Life Reason 的睡眠窗口在计划时间关屏关灯。';
  if (recovery.state === 'strained') {
    action = '今晚把关机时间提前 30 分钟，早上按锚点起床。';
    evidence.push(
      ruleEvidence('short_sleep_earlier_bedtime', PROTOCOLS.SHORT_SLEEP_RECOVERY),
    );
  }

  if (completeness === 'limited') {
    evidence.push(fallbackEvidence('missing_sleep_signals'));
  }

  const confidence = completeness === 'limited' ? 0.4 : recovery.state === 'strained' ? 0.7 : 0.65;

  return {
    category: 'sleep_evening',
    title: '睡眠、咖啡因与晚间关机',
    action,
    why: '保持起床锚点稳定，晚上留出关机缓冲，是明天状态的基础。',
    evidence,
    confidence,
    suggestedTarget: {
      kind: 'evening_routine',
      caffeineCutoffHoursBeforeSleep: 8,
      screenCutoffMinutesBeforeSleep: 60,
    },
  };
}

function collectEvidence(decisions) {
  const rules = new Map();
  for (const decision of decisions) {
    for (const item of decision.evidence) {
      if (item.kind === 'rule' && item.protocol && !rules.has(item.protocol)) {
        rules.set(item.protocol, {
          protocol: item.protocol,
          rule: item.rule,
          detail: item.detail,
        });
      }
    }
  }
  return Array.from(rules.values());
}

export function buildDailyDecision(context) {
  if (!context || typeof context !== 'object') {
    throw new Error('buildDailyDecision requires a context object');
  }
  const generatedAt = toIsoTimestamp(context.now);
  const level = completenessLevel(context);
  const decisions = [
    buildWorkFocusDecision(context, level),
    buildTrainingDecision(context, level),
    buildNutritionDecision(context, level),
    buildSleepDecision(context, level),
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    date: typeof context.date === 'string' ? context.date : null,
    topFocus: buildTopFocus(context),
    decisions,
    evidence: collectEvidence(decisions),
    completeness: {
      level,
      label: COMPLETENESS_LABELS[level],
    },
    scheduleSummary: buildScheduleSummary(context),
    knowledgeBrief: buildKnowledgeBrief(context),
    feedbackPrompt: '这条建议今天对你有帮助吗？可以选择“有帮助/无帮助/已执行/跳过”。',
  };
}
