---
name: life-horizon
description: Explainable, non-diagnostic daily health, training, nutrition, and sleep decisions built from the user's own goals, schedule, weather, and privacy-safe health summary. Use when the user asks for 今日建议 / Today brief, wants to review or update their Life Reason, wants a summary of health signals, wants to run a contextual protocol, or wants to record feedback on prior suggestions.
version: 0.1.0
domain: @osborn-pa/life-horizon@0.1.0
entrypoint: scripts/daily-brief.mjs
---

# Life Horizon Skill

Installable Codex Skill for OSBORN PA Life Horizon. It is a **thin stdin-JSON /
stdout-JSON adapter** over the shared `@osborn-pa/life-horizon` domain package.
All rules, protocols, and privacy projection live in the domain package. This
Skill duplicates none of them.

## When to trigger

Trigger this Skill when the user's request matches any of these intents,
regardless of language:

- Daily brief / decisions: `今日建议`, `今日一件事`, `今日 Today brief`,
  `daily brief`, `what should I focus on today`.
- Life Reason: `Life Reason`, `我的人生理由`, `更新我的 Life Reason`,
  `view / update life reason`, `what is my current life reason`.
- Health signals: `健康信号`, `恢复状况`, `sleep summary`, `hrv trend`,
  `signal summary`, `check my recovery`.
- Protocols: `情境协议`, `雨天训练`, `短睡协议`, `evening wind down`,
  `metabolic protocol`, `run protocol`.
- Feedback: `反馈`, `这条建议有用`, `已执行`, `跳过`, `record feedback`,
  `log outcome`.

Do **not** trigger for:

- Medical diagnosis, disease evaluation, drug dosing, prescriptions, or
  treatment plans. The Skill refuses those requests with guidance to seek a
  qualified clinician.

## Actions

The entrypoint reads a single JSON object from stdin and writes a single JSON
object to stdout. The top-level shape is always:

```json
{ "action": "<name>", "status": "ok" | "refused" | "error", "data": {}, "refusal": {}, "error": {} }
```

Supported actions:

| action        | Purpose                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| `daily_brief` | Return the privacy-safe cloud summary of today's four decisions.        |
| `life_reason` | Return today's top focus and the user-provided Life Reason fields.      |
| `signals`     | Return the cloud-safe health summary + completeness level.              |
| `protocol`    | Return the ordered rule/protocol evidence that shaped today's brief.    |
| `feedback`    | Record a `{ decisionCategory, sentiment, note }` feedback envelope.     |

The script imports `buildDailyDecision` and `toCloudSummary` from
`@osborn-pa/life-horizon`. It never re-implements any rule.

## Input contract

```json
{
  "action": "daily_brief",
  "context": {
    "now": "2026-07-12T15:00:00.000Z",
    "date": "2026-07-12",
    "timezone": "Asia/Shanghai",
    "goals": [{ "id": "g-1", "title": "..." }],
    "schedule": { "blocks": [...], "focusMinutes": 120, "conflicts": 0 },
    "knowledge": [{ "title": "...", "sourceId": "...", "sourceKind": "note" }],
    "weather": { "city": "上海", "condition": "clear", "precipitationProbability": 0.1 },
    "lifeReason": { "workFocusPriority": "...", "nutritionRules": "...", "sleepWindow": {} },
    "health": { "sleepMinutes": 420, "hrvMs": 48, "readinessScore": 78 },
    "feedbackHistory": []
  },
  "feedback": { "decisionCategory": "work_focus", "sentiment": "helpful", "note": "..." },
  "userMessage": "optional free-text user question"
}
```

Raw health arrays (`rawSamples`, `*Samples`, `raw*`) are stripped by the domain
package before any rule runs.

## Diagnosis refusal

If `userMessage` contains diagnosis, prescription, or dosing intents (English
or Chinese), the Skill returns:

```json
{ "action": "...", "status": "refused",
  "refusal": {
    "reason": "This Skill does not provide medical diagnosis or dosing. Please seek evaluation from a qualified clinician / professional.",
    "guidance": "如需诊断、用药剂量或疾病治疗建议，请咨询专业医生 ..."
  }
}
```

## Privacy

See [`references/privacy.md`](references/privacy.md) for the local-first
boundary and the exact cloud-summary allow-list. The Skill never emits raw
HealthKit samples, fasting glucose, HbA1c, LDL-C, or precise location.

## Evals

See [`evals/evals.json`](evals/evals.json) for synthetic input/expected-shape
cases used to regression-test the adapter.
