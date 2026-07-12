'use client';
// components/today/TodayEvidencePanel.jsx — Task 9 (design context §6.2).
// Summarises the signals that went into today's decisions: contributing
// signals, missing signals (rendered in --yellow), knowledge match count,
// weather one-liner, and last successful generation timestamp.
//
// Never renders raw sample keys. Only cloud-safe summary shapes from
// toCloudSummary reach this component, but we still filter with an allow
// list so a future adapter regression cannot leak raw values via evidence
// props.

const CARD = {
  background: 'var(--glass, rgba(13,20,32,0.85))',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '16px 18px',
  marginBottom: 14,
};

const CARD_TITLE = {
  margin: '0 0 12px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-body)',
};

const ROW = {
  fontSize: 13,
  color: 'var(--text)',
  margin: '0 0 6px',
  lineHeight: 1.55,
};

const META = {
  fontSize: 11,
  fontFamily: 'var(--font-mono, monospace)',
  color: 'var(--text-dim)',
  margin: '8px 0 0',
};

const MISSING = {
  fontSize: 12.5,
  color: 'var(--yellow, #fbbf24)',
  margin: '0 0 4px',
};

const HEALTH_LABELS = {
  sleepMinutes: '睡眠时长',
  hrvTrend: 'HRV 趋势',
  restingHeartRateTrend: '静息心率趋势',
  activitySummary: '活动摘要',
  stressTrend: '压力趋势',
  dataCompleteness: '健康数据完整度',
};

function bucketSleepMinutes(min) {
  if (typeof min !== 'number' || !Number.isFinite(min)) return null;
  if (min < 360) return '短';
  if (min < 450) return '一般';
  return '充足';
}

function describeHealth(healthSummary) {
  if (!healthSummary || typeof healthSummary !== 'object') return [];
  const rows = [];
  for (const key of Object.keys(HEALTH_LABELS)) {
    if (!(key in healthSummary)) continue;
    const value = healthSummary[key];
    if (key === 'sleepMinutes') {
      const bucket = bucketSleepMinutes(value);
      if (bucket) rows.push(`${HEALTH_LABELS[key]}：${bucket}`);
      continue;
    }
    if (typeof value === 'string' && value.length > 0) {
      rows.push(`${HEALTH_LABELS[key]}：${value}`);
    } else if (value && typeof value === 'object') {
      // activitySummary is an allow-listed sub-object; render step count only.
      if (typeof value.steps === 'number') {
        rows.push(`${HEALTH_LABELS[key]}：${value.steps.toLocaleString('zh-CN')} 步`);
      }
    }
  }
  return rows;
}

function describeWeather(weatherSummary) {
  if (!weatherSummary || typeof weatherSummary !== 'object') return null;
  const parts = [];
  if (weatherSummary.city) parts.push(weatherSummary.city);
  if (weatherSummary.conditions) parts.push(weatherSummary.conditions);
  if (weatherSummary.temperatureBand) parts.push(weatherSummary.temperatureBand);
  if (typeof weatherSummary.precipitationRisk === 'number') {
    const pct = Math.round(Math.max(0, Math.min(1, weatherSummary.precipitationRisk)) * 100);
    parts.push(`降水概率 ${pct}%`);
  } else if (typeof weatherSummary.precipitationRisk === 'string' && weatherSummary.precipitationRisk.length > 0) {
    parts.push(`降水 ${weatherSummary.precipitationRisk}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function detectMissing(healthSummary) {
  if (!healthSummary || typeof healthSummary !== 'object') {
    return ['睡眠', 'HRV', '活动', '静息心率'];
  }
  const missing = [];
  if (!('sleepMinutes' in healthSummary)) missing.push('睡眠');
  if (!('hrvTrend' in healthSummary)) missing.push('HRV');
  if (!('activitySummary' in healthSummary)) missing.push('活动');
  if (!('restingHeartRateTrend' in healthSummary)) missing.push('静息心率');
  return missing;
}

function formatTimestamp(iso) {
  if (!iso) return null;
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return null;
  }
}

export default function TodayEvidencePanel({ decision, lastSuccessfulAt, knowledgeMatchCount, isLastSuccessful }) {
  const health = decision && typeof decision === 'object' ? decision.healthSummary : null;
  const weather = decision && typeof decision === 'object' ? decision.weatherSummary : null;
  const completeness = decision && typeof decision === 'object' ? decision.completeness : null;
  const generatedAt = decision && typeof decision === 'object' ? decision.generatedAt : null;

  const healthRows = describeHealth(health);
  const missing = detectMissing(health);
  const weatherLine = describeWeather(weather);
  const generatedLabel = formatTimestamp(generatedAt);
  const lastSuccessLabel = formatTimestamp(lastSuccessfulAt);
  const isLimited = completeness && completeness.level === 'limited';

  return (
    <section style={CARD} aria-label="建议依据">
      <h2 style={CARD_TITLE}>建议依据</h2>
      {isLimited ? (
        <p style={{ ...ROW, color: 'var(--yellow, #fbbf24)' }}>
          依据有限：健康数据缺失，建议来自目标与日程。
        </p>
      ) : null}
      {healthRows.length > 0
        ? healthRows.map((row) => (
            <p key={row} style={ROW}>{row}</p>
          ))
        : (
          <p style={ROW}>今日暂无健康信号，建议以目标和日程为主。</p>
        )}
      {weatherLine ? <p style={ROW}>天气：{weatherLine}</p> : null}
      {typeof knowledgeMatchCount === 'number' && knowledgeMatchCount > 0 ? (
        <p style={ROW}>已匹配 {knowledgeMatchCount} 条今日候选阅读。</p>
      ) : null}
      {missing.length > 0 ? (
        <p style={MISSING} aria-label="缺失信号">
          缺失信号：{missing.join('、')}
        </p>
      ) : null}
      {completeness && typeof completeness === 'object' ? (
        <p style={META}>数据完整度：{completeness.label || completeness.level || '未知'}</p>
      ) : null}
      {isLastSuccessful && lastSuccessLabel ? (
        <p style={META}>上次成功生成时间：{lastSuccessLabel}</p>
      ) : generatedLabel ? (
        <p style={META}>生成时间：{generatedLabel}</p>
      ) : null}
    </section>
  );
}
