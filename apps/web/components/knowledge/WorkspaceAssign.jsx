'use client';
import { useState, useEffect } from 'react';
import { hdrs } from './helpers';
import { S } from './styles';
import { loadWorkspaces, assignArticleToWorkspace, canShareInto } from './workspaces';

// ── Assign-to-workspace control (M4 enterprise-view) ──
// Shown in the reading panel. Lets the user share the current article into a
// workspace they can write to (personal or org). The API resolves-or-creates
// the article's content_item, so this works for any saved article.
export default function WorkspaceAssign({ article }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [target, setTarget] = useState('');
  const [status, setStatus] = useState(null);   // 'saving' | 'done'
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    loadWorkspaces(hdrs)
      .then((list) => { if (alive) setWorkspaces(list.filter(canShareInto)); })
      .catch(() => { /* switcher surfaces load errors; stay quiet here */ });
    return () => { alive = false; };
  }, []);

  // reset transient state when the article changes
  useEffect(() => { setStatus(null); setError(null); setTarget(''); }, [article?.id, article?.url]);

  const share = async () => {
    if (!target) return;
    setStatus('saving');
    setError(null);
    try {
      await assignArticleToWorkspace({ article, workspaceId: target }, hdrs);
      setStatus('done');
    } catch (e) {
      setStatus(null);
      setError(e.message);
    }
  };

  if (workspaces.length === 0) return null; // nothing the user can share into

  return (
    <div style={S.wsAssignRow}>
      <span style={S.wsAssignLabel}>归属：</span>
      <select style={S.wsAssignSelect} value={target} onChange={(e) => { setTarget(e.target.value); setStatus(null); }}>
        <option value="">选择工作空间…</option>
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>{w.name}{w.kind === 'org' ? '（企业）' : ''}</option>
        ))}
      </select>
      <button
        style={{ ...S.wsAssignBtn, ...(!target || status === 'saving' ? S.wsAssignBtnDisabled : null) }}
        onClick={share}
        disabled={!target || status === 'saving'}
      >
        {status === 'saving' ? '共享中…' : '共享'}
      </button>
      {status === 'done' && <span style={S.wsAssignStatus}>✓ 已共享</span>}
      {error && <span style={S.wsAssignError}>{error}</span>}
    </div>
  );
}
