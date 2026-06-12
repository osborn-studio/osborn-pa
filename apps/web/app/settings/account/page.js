'use client';
// app/settings/account/page.js — user account settings (design doc 37).
// Change email, change password, sign out. Requires an active session
// (middleware enforces it).

import { useState, useEffect } from 'react';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;

function Section({ title, children }) {
  return (
    <div
      style={{
        background: 'var(--glass)',
        border: '1px solid var(--border-glow)',
        borderRadius: 'var(--radius-lg)',
        padding: '20px 22px',
        marginBottom: 16,
      }}
    >
      <h2 style={{ margin: '0 0 14px', fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{title}</h2>
      {children}
    </div>
  );
}

export default function AccountSettingsPage() {
  const [currentEmail, setCurrentEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [emailMsg, setEmailMsg] = useState({ type: '', text: '' });
  const [pwMsg, setPwMsg] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data } = await supabase.auth.getUser();
        if (data?.user?.email) setCurrentEmail(data.user.email);
      } catch {
        /* middleware will have redirected if unauthenticated */
      }
    })();
  }, []);

  const changeEmail = async (e) => {
    e.preventDefault();
    setEmailMsg({ type: '', text: '' });
    if (!newEmail.includes('@')) { setEmailMsg({ type: 'err', text: '请输入有效的邮箱' }); return; }
    if (newEmail.trim() === currentEmail) { setEmailMsg({ type: 'err', text: '新邮箱与当前邮箱相同' }); return; }
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { error } = await supabase.auth.updateUser(
        { email: newEmail.trim() },
        { emailRedirectTo: `${origin}/auth/callback` },
      );
      if (error) { setEmailMsg({ type: 'err', text: error.message || '修改失败' }); return; }
      setEmailMsg({
        type: 'ok',
        text: `确认邮件已发送到 ${newEmail.trim()}，点击确认后生效`,
      });
      setNewEmail('');
    } catch (e2) {
      setEmailMsg({ type: 'err', text: e2?.message || '连接失败' });
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg({ type: '', text: '' });
    if (pw.length < MIN_PW) { setPwMsg({ type: 'err', text: `密码至少 ${MIN_PW} 位` }); return; }
    if (pw !== pw2) { setPwMsg({ type: 'err', text: '两次输入的密码不一致' }); return; }
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) { setPwMsg({ type: 'err', text: error.message || '修改失败' }); return; }
      setPwMsg({ type: 'ok', text: '密码已更新' });
      setPw('');
      setPw2('');
    } catch (e2) {
      setPwMsg({ type: 'err', text: e2?.message || '连接失败' });
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      const supabase = getBrowserSupabase();
      await supabase.auth.signOut();
    } catch {
      /* ignore */
    }
    window.location.href = '/login';
  };

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)', padding: '24px 16px' }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <a href="/" style={{ ...AUTH_S.link, fontSize: 13 }}>← 返回</a>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>账号设置</h1>
        </div>

        <Section title="当前账号">
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)' }}>
            邮箱：<b style={{ color: 'var(--text)' }}>{currentEmail || '…'}</b>
          </p>
        </Section>

        <Section title="修改邮箱">
          <form onSubmit={changeEmail}>
            <label style={AUTH_S.label}>新邮箱</label>
            <input
              type="email"
              placeholder="new@example.com"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              autoComplete="email"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {emailMsg.text && (
              <p style={emailMsg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{emailMsg.text}</p>
            )}
            <button type="submit" disabled={busy || !newEmail} style={AUTH_S.primaryBtn(busy || !newEmail)}>
              发送确认邮件
            </button>
          </form>
        </Section>

        <Section title="修改密码">
          <form onSubmit={changePassword}>
            <label style={AUTH_S.label}>新密码（至少 {MIN_PW} 位）</label>
            <input
              type="password"
              placeholder="新密码"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            <label style={AUTH_S.label}>确认新密码</label>
            <input
              type="password"
              placeholder="再次输入"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {pwMsg.text && (
              <p style={pwMsg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{pwMsg.text}</p>
            )}
            <button type="submit" disabled={busy || !pw || !pw2} style={AUTH_S.primaryBtn(busy || !pw || !pw2)}>
              更新密码
            </button>
          </form>
        </Section>

        <button
          type="button"
          onClick={signOut}
          style={{
            width: '100%',
            padding: '11px',
            background: 'rgba(232,93,93,0.08)',
            border: '1px solid rgba(232,93,93,0.25)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--red)',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            fontFamily: 'var(--font-body)',
          }}
        >
          退出登录
        </button>
      </div>
    </div>
  );
}
