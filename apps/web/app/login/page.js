'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      if (res.ok) {
        router.push('/');
        router.refresh();
      } else {
        const data = await res.json();
        setErr(data.error || 'Access denied');
      }
    } catch {
      setErr('Connection failed. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--bg-0)', fontFamily: 'var(--font-body)',
    }}>
      {/* Subtle radial glow behind the card */}
      <div style={{
        position: 'fixed', top: '40%', left: '50%', transform: 'translate(-50%,-50%)',
        width: 400, height: 400, borderRadius: '50%',
        background: 'radial-gradient(circle, rgba(78,205,196,0.06) 0%, transparent 70%)',
        pointerEvents: 'none',
      }} />

      <div style={{
        width: 'min(360px, 90vw)', position: 'relative',
        background: 'var(--glass)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)',
        border: '1px solid var(--border-glow)', borderRadius: 'var(--radius-lg)',
        padding: '36px 28px',
        boxShadow: '0 0 40px rgba(78,205,196,0.05), 0 24px 48px rgba(0,0,0,0.4)',
      }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <img
            src="/avatars/osborn.png"
            alt="OSBORN"
            style={{
              width: 56, height: 56, borderRadius: 14, objectFit: 'cover',
              margin: '0 auto 14px', display: 'block',
              border: '2px solid rgba(78,205,196,0.4)',
              boxShadow: '0 0 20px rgba(78,205,196,0.15)',
            }}
          />
          <h1 style={{
            margin: 0, fontSize: 20, fontWeight: 700,
            fontFamily: 'var(--font-display)', color: 'var(--text)',
          }}>OSBORN PA</h1>
          <p style={{
            margin: '6px 0 0', fontSize: 11, color: 'var(--text-dim)',
            fontFamily: 'var(--font-mono)', letterSpacing: '1px',
          }}>PRIVATE ACCESS · ENTER PASSWORD</p>
        </div>

        <form onSubmit={submit}>
          <input
            type="password"
            placeholder="Password"
            value={pw}
            onChange={e => setPw(e.target.value)}
            autoFocus
            style={{
              width: '100%', padding: '10px 12px',
              background: 'rgba(13,20,32,0.6)', border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 14,
              outline: 'none', boxSizing: 'border-box', marginBottom: 12,
              fontFamily: 'var(--font-body)', transition: 'border-color .15s',
            }}
            onFocus={e => e.target.style.borderColor = 'rgba(78,205,196,0.4)'}
            onBlur={e => e.target.style.borderColor = 'rgba(100,210,255,0.08)'}
          />
          {err && (
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--red)', textAlign: 'center' }}>
              {err}
            </p>
          )}
          <button
            type="submit"
            disabled={loading || !pw}
            style={{
              width: '100%', padding: '10px',
              background: loading || !pw ? 'var(--bg-4)' : 'var(--primary)',
              border: 'none', borderRadius: 'var(--radius-md)',
              color: loading || !pw ? 'var(--text-dim)' : '#0a1628',
              fontSize: 14, fontWeight: 600, fontFamily: 'var(--font-body)',
              cursor: loading || !pw ? 'not-allowed' : 'pointer',
              transition: 'all .2s',
              boxShadow: loading || !pw ? 'none' : '0 0 16px rgba(78,205,196,0.25)',
            }}
          >
            {loading ? 'Verifying...' : 'Enter'}
          </button>
        </form>
      </div>
    </div>
  );
}
