'use client';
// components/health/ProtocolsView.jsx — Task 10 (plan §Task 10; design
// doc §5.3 · Protocols). Renders the seven canonical scenario protocols:
// 睡眠不足、雨天、代谢漂移、高压力、社交饮酒、错过训练、低能量.
// Copy is non-diagnostic — persistent abnormal trends prompt seeking
// professional evaluation rather than a self-diagnosis or dosage.

const CARD = {
  background: 'var(--bg-2)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  padding: '16px 18px',
  marginBottom: 14,
  color: 'var(--text)',
};

const CARD_TITLE = {
  margin: '0 0 4px',
  fontSize: 15,
  fontWeight: 700,
  color: 'var(--text)',
  fontFamily: 'var(--font-display)',
};

const CARD_META = {
  margin: '0 0 10px',
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

const SECTION_TITLE = {
  margin: '0 0 4px',
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-body)',
};

const LIST = {
  margin: '0 0 12px',
  paddingLeft: 18,
  color: 'var(--text)',
  fontSize: 13.5,
  lineHeight: 1.6,
};

const CALLOUT = {
  margin: '10px 0 0',
  padding: '10px 12px',
  fontSize: 12.5,
  color: 'var(--text)',
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-sm)',
  lineHeight: 1.5,
};

const PROTOCOLS = [
  {
    id: 'short-sleep',
    title: '睡眠不足',
    trigger: '过去 24 小时睡眠明显低于 Life Reason 窗口。',
    steps: [
      '维持既定起床锚点，避免用补觉打乱下一晚。',
      '将强度训练降为步行或 Zone 2，以恢复为主。',
      '午后限制咖啡因，晚间提前进入关机窗口。',
    ],
  },
  {
    id: 'rain-day',
    title: '雨天',
    trigger: '天气显示降雨或安全性影响户外训练。',
    steps: [
      '把户外步行/训练替换为室内活动或移动性练习。',
      '安排室内明亮光照窗口，维持昼夜节律。',
      '在通勤和购物中调整衣物与安全装备。',
    ],
  },
  {
    id: 'metabolic-drift',
    title: '代谢漂移',
    trigger: '经授权的代谢摘要出现连续偏移。',
    steps: [
      '优先执行 Life Reason 中的蔬菜与蛋白质规则，稳定餐食结构。',
      '把训练调整为中等负荷，避免连日高强度。',
      '记录趋势，如持续异常请寻求专业评估。',
    ],
  },
  {
    id: 'high-stress',
    title: '高压力',
    trigger: '主观压力升高或事件密集。',
    steps: [
      '在日程中保留一段不被打断的深度工作或恢复时段。',
      '每 90 分钟安排 5 分钟呼吸或站立恢复。',
      '晚间放弃额外任务，保持 Life Reason 的关机时间。',
    ],
  },
  {
    id: 'social-drinking',
    title: '社交饮酒',
    trigger: '预计或已经发生含酒精的社交场景。',
    steps: [
      '事前安排水与蛋白质，避免空腹饮酒。',
      '结束后延后起床锚点不超过 60 分钟，保持节律稳定。',
      '次日以恢复训练与蔬菜优先饮食为主。',
    ],
  },
  {
    id: 'missed-training',
    title: '错过训练',
    trigger: '当日或前一日错过原定训练。',
    steps: [
      '不补量，改用步行或轻量恢复维持节律。',
      '把下一次训练目标调整为 Zone 2 或稳定力量。',
      '在 Review 中记录原因，帮助后续调整训练基线。',
    ],
  },
  {
    id: 'low-energy',
    title: '低能量',
    trigger: '主观能量下降或活动量骤减。',
    steps: [
      '优先完成 Life Reason 中最重要的一件事，其余任务下移。',
      '把训练替换为室内散步或伸展，减少额外负荷。',
      '安排更早的关机时间，让下一日先恢复。',
    ],
  },
];

const FOOTNOTE = {
  margin: '18px 0 0',
  padding: '12px 14px',
  fontSize: 12.5,
  color: 'var(--text)',
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  lineHeight: 1.55,
};

export default function ProtocolsView() {
  return (
    <div aria-label="Life Horizon 情境协议">
      {PROTOCOLS.map((protocol) => (
        <article key={protocol.id} style={CARD} aria-label={`情境协议：${protocol.title}`}>
          <h2 style={CARD_TITLE}>{protocol.title}</h2>
          <p style={CARD_META}>触发条件：{protocol.trigger}</p>
          <h3 style={SECTION_TITLE}>执行步骤</h3>
          <ol style={LIST}>
            {protocol.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
          <p style={CALLOUT}>
            这些步骤是行动建议，不做医学判断。如果同一情境重复出现或严重影响生活，请寻求专业评估。
          </p>
        </article>
      ))}
      <p style={FOOTNOTE}>
        本页仅提供情境化的行动指引；持续观察到的异常趋势应寻求专业评估，不要自行下结论。
      </p>
    </div>
  );
}
