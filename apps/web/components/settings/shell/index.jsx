// components/settings/shell — the shared shell every /settings/* page uses (design 2026-10-18 §4).
// No client directive and no import from a client module: Server Components (the hub, the
// clipper/sources/llm pages) and client pages (account, channels, LlmSettings) render the same
// markup. Colours, radii and borders come from the existing CSS variables; responsive rules live
// in app/globals.css under the pa-settings-* classes. Link colour mirrors AUTH_S.link (teal) as a
// local constant, because a server module must not read a client module's exports (#131 P1).
import { SETTINGS_ICONS, ChevronLeft, ChevronRight } from './icons.jsx';

export const SETTINGS_LINK = { color: 'var(--primary)', textDecoration: 'none', fontWeight: 600 };

export function SettingsShell({ children, maxWidth = 480 }) {
  return (
    <div className="pa-settings-shell" style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)', color: 'var(--text)', padding: '20px 16px 96px', boxSizing: 'border-box' }}>
      <div className="pa-settings-shell-inner" style={{ maxWidth, margin: '0 auto', minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function SettingsPageHeader({ title, group, hubLabel, backLabel, backHref = '/settings', right }) {
  return (
    <header className="pa-settings-head" style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18, minWidth: 0 }}>
      <a
        href={backHref}
        aria-label={backLabel}
        className="pa-settings-back"
        style={{ ...SETTINGS_LINK, flex: '0 0 36px', width: 36, height: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--glass)', border: '1px solid var(--border-glow)', borderRadius: 10, boxSizing: 'border-box' }}
      >
        <ChevronLeft />
      </a>
      <div style={{ flex: '1 1 auto', minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 11, color: 'var(--text-muted)', letterSpacing: '0.04em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hubLabel} › {group}</p>
        <h1 style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 700, color: 'var(--text)', lineHeight: 1.3 }}>{title}</h1>
      </div>
      {right != null && <div className="pa-settings-head-right" style={{ flex: '0 1 auto', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, fontSize: 12, color: 'var(--text-muted)' }}>{right}</div>}
    </header>
  );
}

export function SettingsGroup({ id, title, hint, accent = false, children }) {
  return (
    <section id={id} className={`pa-settings-group${accent ? ' pa-settings-group--accent' : ''}`} style={{ marginBottom: 22, scrollMarginTop: 16 }}>
      <h2 style={{ margin: '0 0 8px 2px', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        {title}
        {hint && <span style={{ marginLeft: 8, fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: 'var(--text-dim)' }}>{hint}</span>}
      </h2>
      <div className="pa-settings-list">{children}</div>
    </section>
  );
}

export function SettingsRow({ href, icon, title, hint, badge, accent = false }) {
  const Icon = SETTINGS_ICONS[icon];
  return (
    <a href={href} className={`pa-settings-row${accent ? ' pa-settings-row--accent' : ''}`}>
      <span className="pa-settings-row-icon" style={{ flex: '0 0 20px', display: 'inline-flex', color: accent ? 'var(--accent)' : 'var(--text-muted)' }}>{Icon ? <Icon /> : null}</span>
      <span style={{ flex: '1 1 auto', minWidth: 0 }}>
        <span className="pa-settings-row-title" style={{ display: 'block', fontSize: 15, fontWeight: 600, color: 'var(--text)', lineHeight: 1.3 }}>{title}</span>
        {hint && <span className="pa-settings-row-hint" style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.4 }}>{hint}</span>}
      </span>
      {badge && <span className="pa-settings-row-badge" style={{ flex: '0 0 auto', fontSize: 11, color: accent ? 'var(--accent)' : 'var(--text-muted)', border: `1px solid ${accent ? 'rgba(232,168,124,0.35)' : 'var(--border-glow)'}`, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>{badge}</span>}
      <span className="pa-settings-row-chevron" style={{ flex: '0 0 18px', display: 'inline-flex', color: 'var(--text-dim)' }}><ChevronRight /></span>
    </a>
  );
}
