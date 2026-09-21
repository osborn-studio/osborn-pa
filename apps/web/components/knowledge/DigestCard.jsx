'use client';
import { I } from './icons';
import { S } from './styles';

// ── Digest Card (pre-reading overview) ──
export default function DigestCard({ digest: rawDigest, versioned = false }) {
  if (!rawDigest || typeof rawDigest !== 'object' || Array.isArray(rawDigest)) return null;
  // Historical/model-generated JSON can be partial. Keep malformed fields out
  // of React children and fall back to the available language independently.
  const digest = { ...rawDigest };
  for (const key of ['oneLiner', 'oneLinerCn', 'summary', 'summaryCn', 'takeaway', 'takeawayCn']) {
    digest[key] = typeof rawDigest[key] === 'string' ? rawDigest[key] : '';
  }
  for (const key of ['keyPoints', 'keyPointsCn', 'outline', 'outlineCn']) {
    digest[key] = Array.isArray(rawDigest[key]) ? rawDigest[key].filter(value => typeof value === 'string') : [];
  }
  for (const key of ['readMinutes', 'charCount']) {
    digest[key] = Number.isFinite(rawDigest[key]) && rawDigest[key] >= 0 ? rawDigest[key] : null;
  }
  const isZh = digest.lang === 'zh';
  const hasCn = !!digest.oneLinerCn; // bilingual English article
  const pointsCn = hasCn && digest.keyPointsCn.length > 0;
  const outlineCn = hasCn && digest.outlineCn.length > 0;
  const summaryCn = hasCn && !!digest.summaryCn;
  const takeawayCn = hasCn && !!digest.takeawayCn;
  return (
    <div style={S.digestCard}>
      <div style={S.digestHeader}>
        <span>{versioned ? '当前版本摘要' : '旧版摘要 · 未版本化'}</span>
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
            {summaryCn ? digest.summaryCn : digest.summary}
          </p>
          {summaryCn && digest.summary && (
            <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.7, color: 'rgba(232,230,225,0.4)' }}>
              {digest.summary}
            </p>
          )}
        </div>
      )}

      {/* Key Points */}
      {(pointsCn ? digest.keyPointsCn : digest.keyPoints).length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>核心观点</div>
          <ul style={S.digestList}>
            {(pointsCn ? digest.keyPointsCn : digest.keyPoints).map((p, i) => (
              <li key={i} style={S.digestListItem}>
                {p}
                {pointsCn && digest.keyPoints?.[i] && (
                  <span style={{ display: 'block', fontSize: 10, color: 'rgba(232,230,225,0.35)', marginTop: 1 }}>{digest.keyPoints[i]}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Outline */}
      {(outlineCn ? digest.outlineCn : digest.outline).length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>文章脉络</div>
          <div style={S.digestOutline}>
            {(outlineCn ? digest.outlineCn : digest.outline).map((item, i) => (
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
          💡 {takeawayCn ? digest.takeawayCn : digest.takeaway}
          {takeawayCn && digest.takeaway && (
            <span style={{ display: 'block', fontSize: 11, color: 'rgba(78,205,196,0.5)', marginTop: 2 }}>{digest.takeaway}</span>
          )}
        </div>
      )}
    </div>
  );
}
