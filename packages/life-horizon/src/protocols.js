export const PROTOCOLS = Object.freeze({
  RAIN_INDOOR_SUBSTITUTION: 'rain-indoor-substitution',
  SHORT_SLEEP_RECOVERY: 'short-sleep-recovery',
  METABOLIC_DRIFT_STABILIZE: 'metabolic-drift-stabilize',
  EVENING_WIND_DOWN: 'evening-wind-down',
  LIMITED_DATA_FALLBACK: 'limited-data-fallback',
});

const DESCRIPTIONS = {
  [PROTOCOLS.RAIN_INDOOR_SUBSTITUTION]: '雨天户外训练改到室内替代动作',
  [PROTOCOLS.SHORT_SLEEP_RECOVERY]: '睡眠不足或恢复不佳时降低训练强度',
  [PROTOCOLS.METABOLIC_DRIFT_STABILIZE]: '按 Life Reason 营养规则稳定当日代谢',
  [PROTOCOLS.EVENING_WIND_DOWN]: '晚间关机与咖啡因截止时间',
  [PROTOCOLS.LIMITED_DATA_FALLBACK]: '信号不足时给出保守建议并标记依据有限',
};

export function describeProtocol(id) {
  return DESCRIPTIONS[id] || '';
}
