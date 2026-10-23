'use client';
// /settings/users (second-user design §4.1): the owner invites a second user by email. Lists invitations
// with their status, sends a new one (email + grant checkboxes, the §9 Phase-1 set preselected) and
// resends or revokes. Talks only to /api/admin/invite; the server re-checks the admin role on every call.
import React, { useEffect, useState } from 'react';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS } from '../../app/api/lib/invite/grants.js';
import { SettingsShell, SettingsPageHeader } from './shell/index.jsx';

const STATUS_TEXT = { pending: '待接受', created: '已建账号，待设密码', accepted: '已接受', expired: '已过期', revoked: '已撤销' };
const MESSAGE = {
  INVITE_EXISTS: '该邮箱已有有效邀请；可在列表中重发或撤销',
  INVITE_EMAIL_EXISTS: '该邮箱已注册账号，不能再邀请',
  INVITE_ACCEPTED: '邀请已被接受，不能再重发或撤销',
  INVITE_REVOKED: '邀请已撤销',
  ACCOUNT_ACTIVE: '对方已设好密码、账号已在使用，邀请已记为已接受；不能再重发或撤销（移除账号请走账号删除流程）',
  INVITE_EMAIL_FAILED: '邀请已记录，但邀请邮件发送失败；请检查 Supabase 邮件设置后点“重发”',
  ACCOUNT_DELETION_PENDING: '该账号正在删除中',
  INVALID_INPUT: '邮箱或权限不合法',
  NOT_FOUND: '邀请不存在',
  SESSION_REQUIRED: '登录已失效，请重新登录',
  ADMIN_REQUIRED: '仅管理员可以管理邀请',
  INVITE_NO_ACCOUNT: '对方还没有账号（邀请邮件尚未创建账号），无法设临时密码；请先重发邀请',
  SELF_TARGET: '不能给自己设临时密码',
  TEMP_PASSWORD_FAILED: '临时密码没有设置成功，请重试',
  TEMP_PASSWORD_SUPERSEDED: '临时密码被另一次操作覆盖，请重试',
};
const explain = code => MESSAGE[code] || '操作失败，请稍后重试';
const when = iso => (iso ? new Date(iso).toLocaleString() : '—');
const muted = { color: 'var(--text-muted)', fontSize: 12 };
const card = { background: 'var(--glass)', border: '1px solid var(--border-glow)', borderRadius: 12, padding: 14, marginBottom: 16 };

async function call(init) {
  try {
    const res = await fetch('/api/admin/invite', { credentials: 'same-origin', ...init });
    return await res.json();
  } catch {
    return { ok: false, code: 'NETWORK_ERROR' };
  }
}

export default function UserInvites() {
  const [invites, setInvites] = useState([]);
  const [catalogue, setCatalogue] = useState(FEATURE_CATALOGUE);
  const [email, setEmail] = useState('');
  const [grants, setGrants] = useState(() => new Set(PHASE1_INVITE_GRANTS));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null); // { ok, text }
  // W1: the one-time temporary password, shown once. Held only in this state: closing the dialog drops it.
  const [reveal, setReveal] = useState(null); // { email, password }
  const [copied, setCopied] = useState(false);

  const load = async () => {
    const body = await call({ method: 'GET' });
    if (body.ok) {
      setInvites(Array.isArray(body.invites) ? body.invites : []);
      if (Array.isArray(body.catalogue)) setCatalogue(body.catalogue);
    } else setNotice({ ok: false, text: explain(body.code) });
  };
  useEffect(() => { load(); }, []);

  const post = async (payload, success) => {
    setBusy(true); setNotice(null);
    const body = await call({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    setNotice(body.ok ? { ok: true, text: success } : { ok: false, text: explain(body.code) });
    await load();
    setBusy(false);
    return body.ok;
  };

  const submit = async e => {
    e.preventDefault();
    if (!email.trim() || busy) return;
    if (await post({ email: email.trim(), grants: catalogue.filter(g => grants.has(g)) }, '邀请已发送')) setEmail('');
  };
  const issuePassword = async inv => {
    if (busy) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(`为 ${inv.email} 设置临时密码？对方当前的密码会立即失效，对方登录后必须先改密码。`)) return;
    setBusy(true); setNotice(null); setReveal(null); setCopied(false);
    const body = await call({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'temporary_password', id: inv.id }) });
    if (body.ok && typeof body.temporary_password === 'string') setReveal({ email: inv.email, password: body.temporary_password });
    else setNotice({ ok: false, text: explain(body.code) });
    await load();
    setBusy(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(reveal.password); setCopied(true); } catch { setCopied(false); }
  };
  const closeReveal = () => { setReveal(null); setCopied(false); };
  const toggle = g => setGrants(prev => { const next = new Set(prev); if (next.has(g)) next.delete(g); else next.add(g); return next; });
  const revoke = inv => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(`撤销发给 ${inv.email} 的邀请？`)) return;
    post({ action: 'revoke', id: inv.id }, '邀请已撤销');
  };

  return (
    <SettingsShell maxWidth={720}>
      <SettingsPageHeader title="邀请与账号" group="账号与安全" hubLabel="设置" backLabel="返回设置" />
      <p style={{ ...muted, fontSize: 13 }}>公开注册保持关闭。被邀请人会收到一封邮件，点击链接后设置密码即可登录；链接 24 小时内有效，过期后可重发。</p>

      <form onSubmit={submit} style={card} aria-label="发出邀请">
        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }} htmlFor="invite-email">被邀请人邮箱</label>
        <input id="invite-email" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" autoComplete="off"
          style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-glow)', background: 'var(--bg-0)', color: 'var(--text)' }} />
        <fieldset style={{ border: 0, padding: 0, margin: '12px 0 0' }}>
          <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>开通的功能</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }}>
            {catalogue.map(g => (
              <label key={g} style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" name="grant" value={g} checked={grants.has(g)} onChange={() => toggle(g)} />
                <code>{g}</code>{PHASE1_INVITE_GRANTS.includes(g) ? <span style={muted}>（第 1 阶段默认）</span> : null}
              </label>
            ))}
          </div>
        </fieldset>
        <p style={muted}>同时为新账号写入额度：文本模型每日 2 元、嵌入每日 1 元、Brain 分析累计 50 元。</p>
        <button type="submit" disabled={busy || !email.trim()} style={{ marginTop: 6 }}>{busy ? '处理中…' : '发送邀请'}</button>
      </form>

      {reveal && (
        <div role="dialog" aria-label="临时密码" data-temp-password style={{ ...card, borderColor: 'var(--primary)' }}>
          <p style={{ margin: '0 0 6px', fontSize: 13 }}>已为 <strong style={{ wordBreak: 'break-all' }}>{reveal.email}</strong> 设置临时密码（只显示这一次，关闭后无法再次查看）：</p>
          <p style={{ margin: '0 0 8px' }}><code data-temp-password-value style={{ fontSize: 18, letterSpacing: 1, userSelect: 'all' }}>{reveal.password}</code></p>
          <p style={muted}>请通过安全渠道单独交给对方。对方用它登录后会被要求立刻设置自己的新密码；设好之前其他功能不可用。</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" data-action="copy-temp-password" onClick={copy}>{copied ? '已复制' : '复制'}</button>
            <button type="button" data-action="close-temp-password" onClick={closeReveal}>关闭</button>
          </div>
        </div>
      )}

      {notice && <p role="status" style={{ fontSize: 13, color: notice.ok ? 'var(--primary)' : 'var(--danger, #e57373)' }}>{notice.text}</p>}

      <section style={card} aria-label="邀请列表">
        <h2 style={{ margin: '0 0 8px', fontSize: 14 }}>邀请记录</h2>
        {invites.length === 0 ? <p style={muted}>还没有邀请。</p> : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {invites.map(inv => (
              <li key={inv.id} data-invite-row={inv.email} style={{ padding: '10px 0', borderTop: '1px solid var(--border-glow)', minWidth: 0 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 14, wordBreak: 'break-all' }}>{inv.email}</strong>
                  <span style={{ fontSize: 12 }}>{STATUS_TEXT[inv.status] || inv.status}</span>
                </div>
                <div style={muted}>
                  邀请于 {when(inv.invited_at)} · {inv.status === 'accepted' ? `接受于 ${when(inv.accepted_at)}` : `有效至 ${when(inv.expires_at)}`}
                </div>
                <div style={{ ...muted, wordBreak: 'break-word' }}>{(inv.grants || []).join(', ') || '无功能'}</div>
                {['created', 'expired', 'accepted'].includes(inv.status) && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <button type="button" data-action="temp-password" disabled={busy} onClick={() => issuePassword(inv)}>设临时密码</button>
                  </div>
                )}
                {['pending', 'created', 'expired'].includes(inv.status) && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <button type="button" data-action="resend" disabled={busy} onClick={() => post({ action: 'resend', id: inv.id }, '邀请已重发')}>重发</button>
                    <button type="button" data-action="revoke" disabled={busy} onClick={() => revoke(inv)}>撤销</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </SettingsShell>
  );
}
