'use client';
// app/auth/reset/page.js — password reset, two stages (design doc 37).
//
//   Stage "request": user enters email → resetPasswordForEmail() →
//     Supabase emails a recovery link pointing at
//     /auth/callback?next=/auth/reset%3Fstage=set
//   Stage "set": user arrived via the recovery link (now holds a
//     recovery session) → updateUser({ password }).

import { useState, useEffect } from 'react';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;

export default function ResetPage() {
  const [stage, setStage] = useState('request'); // 'request' | 'set'
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  // Decide initial stage: explicit ?stage=set, or an active recovery
  // session that Supabase established from the email link.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('stage') === 'set') {
      setStage('set');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data } = await supabase.auth.getSession();
        if (!cancelled && data?.session) setStage('set');
      } catch {
        /* stay on request */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const sendReset = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!email.includes('@')) { setErr('请输入有效的邮箱'); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/auth/reset?stage=set')}`,
      });
      if (error) { setErr(error.message || '发送失败'); return; }
      setMsg('重置链接已发送，请查收邮箱');
    } catch (e2) {
      setErr(e2?.message || '连接失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  const setNewPassword = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (pw.length < MIN_PW) { setErr(`密码至少 ${MIN_PW} 位`); return; }
    if (pw !== pw2) { setErr('两次输入的密码不一致'); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) { setErr(error.message || '重置失败'); return; }
      setMsg('密码已重置，正在跳转登录…');
      setTimeout(() => { window.location.href = '/login'; }, 1500);
    } catch (e2) {
      setErr(e2?.message || '连接失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>{stage === 'set' ? '设置新密码' : '重置密码'}</h1>
        <p style={AUTH_S.subtitle}>{stage === 'set' ? 'SET NEW PASSWORD' : 'RESET PASSWORD'}</p>

        {stage === 'request' ? (
          <form onSubmit={sendReset}>
            <label style={AUTH_S.label}>邮箱</label>
            <input
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
              autoComplete="email"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {err && <p style={AUTH_S.err}>{err}</p>}
            {msg && <p style={AUTH_S.ok}>{msg}</p>}
            <button type="submit" disabled={loading || !email} style={AUTH_S.primaryBtn(loading || !email)}>
              {loading ? '发送中…' : '发送重置链接'}
            </button>
          </form>
        ) : (
          <form onSubmit={setNewPassword}>
            <label style={AUTH_S.label}>新密码（至少 {MIN_PW} 位）</label>
            <input
              type="password"
              placeholder="新密码"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoFocus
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
            {err && <p style={AUTH_S.err}>{err}</p>}
            {msg && <p style={AUTH_S.ok}>{msg}</p>}
            <button type="submit" disabled={loading || !pw || !pw2} style={AUTH_S.primaryBtn(loading || !pw || !pw2)}>
              {loading ? '提交中…' : '重置密码'}
            </button>
          </form>
        )}

        <p style={AUTH_S.footer}>
          <a href="/login" style={AUTH_S.link}>返回登录</a>
        </p>
      </div>
    </div>
  );
}
