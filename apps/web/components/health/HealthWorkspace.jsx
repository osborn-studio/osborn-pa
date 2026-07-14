'use client';
// components/health/HealthWorkspace.jsx — Task 10 (plan §Task 10; design
// doc §5). The Life Horizon health workspace shell. Six stable views
// switched by ?section=overview|reason|signals|nutrition|protocols|review
// with a persistent 返回 Today link and a keyboard-accessible WAI-ARIA
// tablist (ArrowLeft/ArrowRight/Home/End + roving tabindex).
//
// Sensitive fields never leave the device: LifeReasonView, SignalsView,
// and NutritionView read/write through life-horizon-store only. Anything
// sent to PA Cloud passes through toCloudSummary in HealthOverview (see
// design doc §7.2, §9).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import HealthOverview from './HealthOverview';
import LifeReasonView from './LifeReasonView';
import SignalsView from './SignalsView';
import NutritionView from './NutritionView';
import ProtocolsView from './ProtocolsView';
import ReviewView from './ReviewView';

const SECTIONS = [
  { id: 'overview', label: '总览' },
  { id: 'reason', label: 'Life Reason' },
  { id: 'signals', label: 'Signals' },
  { id: 'nutrition', label: 'Nutrition' },
  { id: 'protocols', label: 'Protocols' },
  { id: 'review', label: 'Review' },
];

const DEFAULT_SECTION = 'overview';

function resolveSection(candidate) {
  if (typeof candidate !== 'string') return DEFAULT_SECTION;
  const match = SECTIONS.find((s) => s.id === candidate);
  return match ? match.id : DEFAULT_SECTION;
}

const PAGE = {
  minHeight: '100dvh',
  padding: '24px clamp(14px, 3vw, 32px) calc(96px + env(safe-area-inset-bottom, 0px))',
  color: 'var(--text)',
  background: 'var(--bg-0)',
};

const CONTAINER = {
  maxWidth: 1200,
  margin: '0 auto',
};

const HEADER = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 16,
  flexWrap: 'wrap',
  marginBottom: 18,
};

const H1 = {
  margin: 0,
  fontSize: 22,
  fontWeight: 700,
  color: 'var(--text)',
  fontFamily: 'var(--font-display)',
  letterSpacing: '0.02em',
};

const META = {
  margin: '4px 0 0',
  fontSize: 12,
  color: 'var(--text-dim)',
  fontFamily: 'var(--font-mono, monospace)',
};

const BACK_LINK = {
  fontSize: 13,
  color: 'var(--primary)',
  textDecoration: 'none',
  padding: '6px 12px',
  border: '1px solid var(--primary)',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  fontFamily: 'var(--font-body)',
};

const TABLIST = {
  display: 'flex',
  gap: 6,
  padding: 6,
  marginBottom: 20,
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-md)',
  overflowX: 'auto',
};

const TAB = {
  padding: '8px 14px',
  fontSize: 13,
  fontWeight: 600,
  border: '1px solid transparent',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--text-dim)',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  fontFamily: 'var(--font-body)',
};

const TAB_ACTIVE = {
  ...TAB,
  color: 'var(--text)',
  background: 'var(--bg-2)',
  border: '1px solid var(--border-glow)',
};

const PANEL = {
  background: 'var(--bg-1)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: 'clamp(16px, 2.5vw, 24px)',
  color: 'var(--text)',
};

function tabId(section) {
  return `health-workspace-tab-${section}`;
}
function panelId(section) {
  return `health-workspace-panel-${section}`;
}

export default function HealthWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const urlSection = resolveSection(searchParams ? searchParams.get('section') : null);
  const [section, setSection] = useState(urlSection);

  useEffect(() => {
    setSection(urlSection);
  }, [urlSection]);

  const selectSection = useCallback(
    (next) => {
      const resolved = resolveSection(next);
      setSection(resolved);
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      params.set('section', resolved);
      const query = params.toString();
      router.replace(`/today/health${query ? `?${query}` : ''}`, { scroll: false });
    },
    [router],
  );

  const tabRefs = useRef({});

  const focusTab = useCallback((id) => {
    const node = tabRefs.current[id];
    if (node && typeof node.focus === 'function') node.focus();
  }, []);

  const handleKeyDown = useCallback(
    (event) => {
      const index = SECTIONS.findIndex((s) => s.id === section);
      if (index < 0) return;
      let nextIndex = null;
      switch (event.key) {
        case 'ArrowRight':
          nextIndex = (index + 1) % SECTIONS.length;
          break;
        case 'ArrowLeft':
          nextIndex = (index - 1 + SECTIONS.length) % SECTIONS.length;
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = SECTIONS.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      const nextId = SECTIONS[nextIndex].id;
      selectSection(nextId);
      focusTab(nextId);
    },
    [section, selectSection, focusTab],
  );

  const activePanel = useMemo(() => {
    switch (section) {
      case 'reason':
        return <LifeReasonView />;
      case 'signals':
        return <SignalsView />;
      case 'nutrition':
        return <NutritionView />;
      case 'protocols':
        return <ProtocolsView />;
      case 'review':
        return <ReviewView />;
      case 'overview':
      default:
        return <HealthOverview onNavigate={selectSection} />;
    }
  }, [section, selectSection]);

  const currentLabel = SECTIONS.find((s) => s.id === section)?.label ?? '总览';

  return (
    <div style={PAGE}>
      <div style={CONTAINER}>
        <header style={HEADER}>
          <div>
            <h1 style={H1}>健康工作区</h1>
            <p style={META}>Life Horizon · {currentLabel}</p>
          </div>
          <a href="/today" style={BACK_LINK} aria-label="返回 Today 今日简报">
            ← 返回 Today
          </a>
        </header>

        <div
          role="tablist"
          aria-label="Life Horizon 工作区分区导航"
          style={TABLIST}
          onKeyDown={handleKeyDown}
        >
          {SECTIONS.map((s) => {
            const isActive = s.id === section;
            return (
              <button
                key={s.id}
                ref={(node) => {
                  tabRefs.current[s.id] = node;
                }}
                id={tabId(s.id)}
                type="button"
                role="tab"
                aria-selected={isActive ? 'true' : 'false'}
                aria-controls={panelId(s.id)}
                aria-label={`切换到 Life Horizon ${s.label} 分区（section=${s.id}）`}
                tabIndex={isActive ? 0 : -1}
                style={isActive ? TAB_ACTIVE : TAB}
                title={s.label}
                onClick={() => selectSection(s.id)}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        <section
          id={panelId(section)}
          role="tabpanel"
          aria-labelledby={tabId(section)}
          style={PANEL}
        >
          {activePanel}
        </section>
      </div>
    </div>
  );
}
