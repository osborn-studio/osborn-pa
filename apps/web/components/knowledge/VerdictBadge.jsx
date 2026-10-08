'use client';
// Reading-verdict badge from the latest live cloud analysis (Reader redesign 2026-09-28).
// Hidden everywhere (list, plan) while blind labelling mode is on (knowledge loop item 9).
import { useEffect } from 'react';
import { markVerdictSeen, useLabellingMode } from './useLabellingMode.js';
const VERDICTS = new Set(['read', 'skim', 'skip', 'verify']);
const VERDICT_TONES = {
  read: { bg: 'rgba(78,205,196,0.16)', fg: '#7eeee5' },
  skim: { bg: 'rgba(232,168,124,0.16)', fg: '#f0c29f' },
  skip: { bg: 'rgba(122,136,153,0.18)', fg: '#a9b4c2' },
  verify: { bg: 'rgba(96,165,250,0.14)', fg: '#9cc4fb' },
  pending: { bg: 'rgba(96,165,250,0.14)', fg: '#9cc4fb' },
  stopped: { bg: 'rgba(122,136,153,0.18)', fg: '#a9b4c2' },
};
export function VerdictBadge({ machine, savedId }) {
  const [labelling, , ready] = useLabellingMode();
  const tone = VERDICT_TONES[machine?.verdict];
  const visible = ready && !labelling && !!tone && !!machine?.label;
  // A shown verdict means a later before-reading label for this article is no longer blind.
  useEffect(() => { if (visible && VERDICTS.has(machine.verdict)) markVerdictSeen(savedId); }, [visible, machine?.verdict, savedId]);
  if (!visible) return null;
  const scored = Number.isInteger(machine.score);
  return (
    <span data-verdict={machine.verdict} aria-label={scored ? `总分 ${machine.score}，${machine.label}` : machine.label}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '1px 7px', borderRadius: 4, background: tone.bg, color: tone.fg, fontSize: 11.5, fontWeight: 600 }}>
      {scored && <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>{machine.score}</span>}
      <span>{machine.label}</span>
    </span>
  );
}
