'use client';
// app/register/page.js — email + password registration via Supabase Auth
// (design doc 37, Phase 1). On submit, Supabase sends a confirmation
// email; the user clicks it → /auth/callback → session → /.

import { useState } from 'react';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../auth-ui';

const MIN_PW = 8;

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const validate = () => {
    if (!email.includes('@')) return '请输入有效的邮箱';
    if (pw.length < MIN_PW) return `密码至少 ${MIN_PW} 位`;
    if (pw !== pw2) return '两次输入的密码不一致';
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const v = validate();
    if (v) { setErr(v); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password: pw,
        options: { emailRedirectTo: `${origin}/auth/callback` },
      });
      if (error) {
        setErr(error.message || '注册失败');
        return;
      }
      // If email confirmation is required, data.session is null and the
      // user must click the email link. If confirmation is disabled in
      // the Supabase project, a session is returned immediately.
      if (data?.session) {
        window.location.href = '/';
        return;
      }
      setDone(true);
    } catch (e2) {
      setErr(e2?.message || '连接失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <div style={AUTH_S.wrap}>
        <div style={AUTH_S.glow} />
        <div style={AUTH_S.card}>
          <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
          <h1 style={AUTH_S.title}>确认邮箱</h1>
          <p style={AUTH_S.subtitle}>CHECK YOUR INBOX</p>
          <p style={{ ...AUTH_S.footer, marginTop: 20, lineHeight: 1.6 }}>
            我们已向 <b style={{ color: 'var(--text)' }}>{email}</b> 发送了一封确认邮件。
            点击邮件中的链接即可完成注册并自动登录。
          </p>
          <p style={AUTH_S.footer}>
            <a href="/login" style={AUTH_S.link}>返回登录</a>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>注册 OSBORN PA</h1>
        <p style={AUTH_S.subtitle}>创建账号 · SIGN UP</p>

        <form onSubmit={submit}>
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
          <label style={AUTH_S.label}>密码（至少 {MIN_PW} 位）</label>
          <input
            type="password"
            placeholder="设置密码"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="new-password"
            style={AUTH_S.input}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
          />
          <label style={AUTH_S.label}>确认密码</label>
          <input
            type="password"
            placeholder="再次输入密码"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            autoComplete="new-password"
            style={AUTH_S.input}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
          />
          {err && <p style={AUTH_S.err}>{err}</p>}
          <button type="submit" disabled={loading || !email || !pw || !pw2} style={AUTH_S.primaryBtn(loading || !email || !pw || !pw2)}>
            {loading ? '注册中…' : '注册'}
          </button>
        </form>

        <p style={AUTH_S.footer}>
          已有账号？<a href="/login" style={AUTH_S.link}>登录</a>
        </p>
      </div>
    </div>
  );
}
