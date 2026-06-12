'use client';
// app/auth-ui.js — shared visual language for the auth pages
// (login / register / reset / settings). Mirrors the original
// shared-password login card aesthetic (design doc 37, Phase 1).

export const AUTH_S = {
  wrap: {
    minHeight: '100dvh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'var(--bg-0)',
    fontFamily: 'var(--font-body)',
    padding: 16,
    boxSizing: 'border-box',
  },
  glow: {
    position: 'fixed',
    top: '40%',
    left: '50%',
    transform: 'translate(-50%,-50%)',
    width: 400,
    height: 400,
    borderRadius: '50%',
    background: 'radial-gradient(circle, rgba(78,205,196,0.06) 0%, transparent 70%)',
    pointerEvents: 'none',
  },
  card: {
    width: 'min(380px, 92vw)',
    position: 'relative',
    background: 'var(--glass)',
    backdropFilter: 'blur(16px)',
    WebkitBackdropFilter: 'blur(16px)',
    border: '1px solid var(--border-glow)',
    borderRadius: 'var(--radius-lg)',
    padding: '36px 28px',
    boxShadow: '0 0 40px rgba(78,205,196,0.05), 0 24px 48px rgba(0,0,0,0.4)',
  },
  logo: {
    width: 56,
    height: 56,
    borderRadius: 14,
    objectFit: 'cover',
    margin: '0 auto 14px',
    display: 'block',
    border: '2px solid rgba(78,205,196,0.4)',
    boxShadow: '0 0 20px rgba(78,205,196,0.15)',
  },
  title: {
    margin: 0,
    fontSize: 20,
    fontWeight: 700,
    fontFamily: 'var(--font-display)',
    color: 'var(--text)',
    textAlign: 'center',
  },
  subtitle: {
    margin: '6px 0 0',
    fontSize: 11,
    color: 'var(--text-dim)',
    fontFamily: 'var(--font-mono)',
    letterSpacing: '1px',
    textAlign: 'center',
  },
  label: {
    display: 'block',
    fontSize: 11,
    color: 'var(--text-dim)',
    marginBottom: 5,
    marginTop: 12,
    fontFamily: 'var(--font-body)',
  },
  input: {
    width: '100%',
    padding: '10px 12px',
    background: 'rgba(13,20,32,0.6)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--text)',
    fontSize: 14,
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: 'var(--font-body)',
    transition: 'border-color .15s',
  },
  primaryBtn: (disabled) => ({
    width: '100%',
    padding: '10px',
    marginTop: 18,
    background: disabled ? 'var(--bg-4)' : 'var(--primary)',
    border: 'none',
    borderRadius: 'var(--radius-md)',
    color: disabled ? 'var(--text-dim)' : '#0a1628',
    fontSize: 14,
    fontWeight: 600,
    fontFamily: 'var(--font-body)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    transition: 'all .2s',
    boxShadow: disabled ? 'none' : '0 0 16px rgba(78,205,196,0.25)',
  }),
  err: {
    margin: '12px 0 0',
    fontSize: 12,
    color: 'var(--red)',
    textAlign: 'center',
  },
  ok: {
    margin: '12px 0 0',
    fontSize: 12,
    color: 'var(--primary)',
    textAlign: 'center',
  },
  link: {
    color: 'var(--primary)',
    cursor: 'pointer',
    textDecoration: 'none',
    fontWeight: 600,
  },
  footer: {
    marginTop: 18,
    fontSize: 12,
    color: 'var(--text-dim)',
    textAlign: 'center',
  },
};

export function onInputFocus(e) {
  e.target.style.borderColor = 'rgba(78,205,196,0.4)';
}
export function onInputBlur(e) {
  e.target.style.borderColor = 'rgba(100,210,255,0.08)';
}
