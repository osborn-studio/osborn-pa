'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import { hdrs } from './helpers';
import { S } from './styles';
import { ensureScope } from '../../lib/local/session-scope';
import {
  loadWorkspaces,
  createOrgWorkspace,
  getActiveWorkspaceId,
  setActiveWorkspaceId,
  resolveActiveWorkspace,
  roleLabel,
} from './workspaces';

// ── Workspace switcher (M4 enterprise-view) ──
// Header control on the knowledge page: shows the active workspace, lists all
// workspaces (personal + org) with the caller's role, switches between them,
// and creates an org workspace. Emits the active workspace up via onChange so
// the page can show "current ownership" context.
export default function WorkspaceSwitcher({ onChange }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [active, setActive] = useState(null);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState(null);
  const boxRef = useRef(null);

  const applyActive = useCallback((ws) => {
    setActive(ws);
    setActiveWorkspaceId(ws?.id || null);
    onChange?.(ws);
  }, [onChange]);

  const refresh = useCallback(async () => {
    try {
      const list = await loadWorkspaces(hdrs);
      setWorkspaces(list);
      await ensureScope(); // the saved selection is per user (design §3.7)
      const resolved = resolveActiveWorkspace(list, getActiveWorkspaceId());
      applyActive(resolved);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [applyActive]);

  useEffect(() => { refresh(); }, [refresh]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const pick = (ws) => { applyActive(ws); setOpen(false); };

  const submitCreate = async (e) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    try {
      const ws = await createOrgWorkspace(name, hdrs);
      setNewName('');
      setCreating(false);
      await refresh();
      if (ws?.id) applyActive({ ...ws, role: 'admin' });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div style={S.wsWrap} ref={boxRef}>
      <button style={S.wsButton} onClick={() => setOpen((o) => !o)} title="切换工作空间" aria-haspopup="listbox" aria-expanded={open}>
        <span style={S.wsDot(active?.kind)} />
        <span style={S.wsButtonLabel}>{active ? active.name : (error ? '工作空间不可用' : '加载中…')}</span>
        {active && <span style={S.wsRole}>{roleLabel(active.role)}</span>}
        <span style={S.wsCaret}>▾</span>
      </button>

      {open && (
        <div style={S.wsMenu} role="listbox">
          {workspaces.length === 0 && <div style={S.wsEmpty}>暂无工作空间</div>}
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              style={{ ...S.wsItem, ...(ws.id === active?.id ? S.wsItemActive : null) }}
              onClick={() => pick(ws)}
              role="option"
              aria-selected={ws.id === active?.id}
            >
              <span style={S.wsDot(ws.kind)} />
              <span style={S.wsItemName}>{ws.name}</span>
              <span style={S.wsItemKind}>{ws.kind === 'personal' ? '个人' : '企业'}</span>
              <span style={S.wsRole}>{roleLabel(ws.role)}</span>
            </button>
          ))}

          <div style={S.wsDivider} />
          {creating ? (
            <form onSubmit={submitCreate} style={S.wsCreateForm}>
              <input
                autoFocus
                style={S.wsCreateInput}
                placeholder="企业工作空间名称"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button type="submit" style={S.wsCreateBtn}>创建</button>
            </form>
          ) : (
            <button style={S.wsAddBtn} onClick={() => setCreating(true)}>＋ 新建企业工作空间</button>
          )}
          {error && <div style={S.wsError}>{error}</div>}
        </div>
      )}
    </div>
  );
}
