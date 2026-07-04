'use client';
import { I } from './icons';
import { S } from './styles';

// ── Digest Card (pre-reading overview) ──
export default function DigestCard({ digest }) {
  if (!digest) return null;
  const isZh = digest.lang === 'zh';
  const hasCn = !!digest.oneLinerCn; // bilingual English article
  return (
    <div style={S.digestCard}>
      <div style={S.digestHeader}>
        <I.Sparkle /> <span>AI 摘要</span>
        {digest.readMinutes && (
          <span style={S.digestMeta}>⏱ 约 {digest.readMinutes} 分钟 · {digest.charCount?.toLocaleString()} {isZh ? '字' : 'chars'}</span>
        )}
      </div>

      {/* One-liner: bilingual for English articles */}
      {hasCn && <p style={S.digestOneLiner}>{digest.oneLinerCn}</p>}
      <p style={{ ...S.digestOneLiner, ...(hasCn ? { fontSize: 12, fontWeight: 400, color: 'rgba(232,230,225,0.5)', marginTop: hasCn ? -8 : 0 } : {}) }}>{digest.oneLiner}</p>

      {/* Summary */}
      {(digest.summaryCn || digest.summary) && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>内容摘要</div>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.8, color: 'rgba(232,230,225,0.7)' }}>
            {hasCn ? digest.summaryCn : digest.summary}
          </p>
          {hasCn && digest.summary && (
            <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.7, color: 'rgba(232,230,225,0.4)' }}>
              {digest.summary}
            </p>
          )}
        </div>
      )}

      {/* Key Points */}
      {(digest.keyPointsCn || digest.keyPoints)?.length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>核心观点</div>
          <ul style={S.digestList}>
            {(hasCn ? digest.keyPointsCn : digest.keyPoints).map((p, i) => (
              <li key={i} style={S.digestListItem}>
                {p}
                {hasCn && digest.keyPoints?.[i] && (
                  <span style={{ display: 'block', fontSize: 10, color: 'rgba(232,230,225,0.35)', marginTop: 1 }}>{digest.keyPoints[i]}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Outline */}
      {(digest.outlineCn || digest.outline)?.length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>文章脉络</div>
          <div style={S.digestOutline}>
            {(hasCn ? digest.outlineCn : digest.outline).map((item, i) => (
              <span key={i} style={S.digestOutlineItem}>
                {i > 0 && <span style={S.digestOutlineArrow}>→</span>}
                {item}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Takeaway */}
      {(digest.takeawayCn || digest.takeaway) && (
        <div style={S.digestTakeaway}>
          💡 {hasCn ? digest.takeawayCn : digest.takeaway}
          {hasCn && digest.takeaway && (
            <span style={{ display: 'block', fontSize: 11, color: 'rgba(78,205,196,0.5)', marginTop: 2 }}>{digest.takeaway}</span>
          )}
        </div>
      )}
    </div>
  );
}
