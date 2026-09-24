'use client';

import { useEffect, useMemo, useRef } from "react";
import { I, ld, sv } from "./lib";
import { loadSyncedList, saveSyncedList } from "../lib/app-state-sync";
import AppStateAccountBoundary, { useAppStateAccount, useAccountState as useState } from "./AppStateAccountBoundary";
import { useAppStateSyncStatus } from "../lib/use-app-state-sync-status";
import { useDurableAppState } from '../lib/use-durable-app-state';
import { useAppStateDraft } from '../lib/use-app-state-draft';
import { draftObservation } from '../lib/app-state-draft-memory';
import AppStateDurableStatus from './AppStateDurableStatus';
import AppStateUpgradeGuidance from './AppStateUpgradeGuidance';
import durableStyles from './AppStateDurable.module.css';
import GanttView from "./GanttView";
import MilestoneView from "./MilestoneView";
import {
  PROJECT_PRIORITY_STORAGE_KEY,
  QUADRANTS,
  buildDefaultProjectPriorityItems,
  clampPriorityValue,
  sortProjectPriorityItems,
} from "./project-priority";

const AXIS_PAD = 34;
const QINGLVJIAN_ID = "proj-qinglvjian";
// Cloud-backed: items now live in Supabase app_state (key below), with the
// legacy localStorage key as a write-through cache + migration source.
const PROJECT_PRIORITY_CLOUD_KEY = "project-priority-v2";
const SPLIT_STORAGE_KEY = "tidecal:project-priority-split-v1";
const PRIORITY_RANK = { P0: 4, P1: 3, P2: 2, P3: 1 };

function clampSplitRatio(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 45;
  return Math.max(36, Math.min(64, Math.round(n)));
}

function tierColor(tier) {
  if (tier === "P0") return "#e07c6f";
  if (tier === "P1") return "#5dafb8";
  if (tier === "P2") return "#e8a93e";
  return "#8b95a1";
}

function coordinateFromPointer(event, rect) {
  const usableW = Math.max(1, rect.width - AXIS_PAD * 2);
  const usableH = Math.max(1, rect.height - AXIS_PAD * 2);
  return {
    urgencyManual: clampPriorityValue(((event.clientX - rect.left - AXIS_PAD) / usableW) * 100),
    importanceManual: clampPriorityValue(100 - ((event.clientY - rect.top - AXIS_PAD) / usableH) * 100),
  };
}

function axisPosition(percent) {
  const p = clampPriorityValue(percent);
  const offset = AXIS_PAD - ((AXIS_PAD * 2 * p) / 100);
  return `calc(${p}% + ${offset.toFixed(2)}px)`;
}

function positionFor(item) {
  return {
    left: axisPosition(item.urgencyManual),
    top: axisPosition(100 - item.importanceManual),
  };
}

// Durable editors retain data, never the onSave closure from an old epoch.
function DurableProjectEditor({ value, ariaLabel, itemId, field = 'title', surface = 'table', type = 'text', style, compact }) {
  const account = useAppStateAccount();
  const durable = useDurableAppState(account, PROJECT_PRIORITY_CLOUD_KEY);
  const draftKey = `project/edit/${surface}/${itemId}/${field}`;
  const draft = useAppStateDraft(draftKey);
  const data = draft.value;
  const input = useRef(null), hadDraft = useRef(!!data);
  useEffect(() => {
    if (field === 'title' && data && !hadDraft.current && account.isCurrent() && document.visibilityState !== 'hidden') {
      input.current?.focus(); input.current?.select();
    }
    hadDraft.current = !!data;
  }, [!!data]);
  const busy = useRef(false), windowBlurred = useRef(false);
  useEffect(() => {
    const blur = () => { windowBlurred.current = true; };
    const focus = () => { windowBlurred.current = false; };
    window.addEventListener('blur', blur); window.addEventListener('focus', focus);
    return () => { window.removeEventListener('blur', blur); window.removeEventListener('focus', focus); };
  }, []);
  useEffect(() => {
    if (data?.operationId && durable.state.lastCommittedOperationId === data.operationId) draft.clear();
  }, [durable.state.lastCommittedOperationId, data?.operationId]);
  const begin = text => {
    if (!account.isCurrent() || durable.locked) return;
    draft.set({ ...(data || { draftId: crypto.randomUUID(), itemId, field, observed: draftObservation(durable.state) }), text });
  };
  const commit = async () => {
    if (!data || !account.isCurrent() || durable.locked || busy.current) return;
    const currentDraft = draft.memory.get(draftKey), currentState = durable.controller.getSnapshot();
    if (!currentDraft || currentDraft.draftId !== data.draftId || currentDraft.text !== data.text ||
      currentState.busy || currentState.recovery || currentState.decisionInput || !currentState.ready) return;
    const next = field === 'title' ? data.text.trim() : type === 'number' ? clampPriorityValue(data.text) : data.text;
    if (field === 'title' && !next) return;
    const original = data.observed.value.find(item => item.id === itemId);
    if (next === (original?.[field] ?? '')) { draft.clear(); return; }
    busy.current = true;
    const saving = durable.submit(data.observed.value.map(item => item.id === itemId ? { ...item, [field]: next } : item), data.observed);
    const operationId = durable.controller.getSnapshot().recovery?.operationId;
    draft.set({ ...data, operationId });
    try { if (await saving && account.isCurrent()) draft.clear(); }
    finally { busy.current = false; }
  };
  if (field === 'title' && !data) return <button type="button" aria-label={ariaLabel} title="点击改名"
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); begin(value || ''); }}
    style={compact ? styles.chipNameButton : styles.nameButton}>{value}</button>;
  const props = { ref: input, value: data?.text ?? String(value ?? ''), 'aria-label': ariaLabel,
    disabled: durable.locked, onChange: e => begin(e.target.value),
    onPointerDown: e => e.stopPropagation(), onClick: e => e.stopPropagation(),
    // Defer blur until native window/visibility revocation has run. The old
    // epoch and draft identity are checked again before any submission.
    onBlur: e => {
      const element = e.currentTarget;
      setTimeout(() => {
        if (account.isCurrent() && element.isConnected && !windowBlurred.current &&
          document.visibilityState !== 'hidden' && document.activeElement !== element) void commit();
      }, 0);
    },
    onKeyDown: e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); draft.clear(); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void commit(); } },
    style: style || (compact ? styles.chipNameInput : styles.nameInput),
  };
  return field === 'title' ? <textarea {...props} rows={1} /> : <input {...props} type={type} min={type === 'number' ? 0 : undefined} max={type === 'number' ? 100 : undefined} />;
}

function InlineNameEditor(props) {
  const account = useAppStateAccount();
  return account?.durable ? <DurableProjectEditor {...props} /> : <LegacyInlineNameEditor {...props} />;
}

function LegacyInlineNameEditor({ value, ariaLabel, onSave, compact = false }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const ref = useRef(null);
  const [localPending, setLocalPending] = useState(false);
  const commitRef = useRef(null), committing = useRef(false);
  const durable = useAppStateAccount()?.durable;
  useEffect(() => { if (durable ? !editing : editing) setDraft(value || ""); }, [editing, value, durable]);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  const commit = async () => {
    if (committing.current) return;
    const clean = draft.trim();
    if (durable && clean && clean !== value) {
      committing.current = true;
      setLocalPending(true);
      try { if (await commitRef.current?.(clean)) setEditing(false); }
      finally { committing.current = false; setLocalPending(false); }
      return;
    }
    setEditing(false);
    if (clean && clean !== value && typeof onSave === "function") onSave(clean);
  };
  const cancel = () => {
    setDraft(value || "");
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        type="button"
        aria-label={ariaLabel}
        title="点击改名"
        onPointerDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); commitRef.current = onSave; setDraft(value || ""); setEditing(true); }}
        style={compact ? styles.chipNameButton : styles.nameButton}
      >
        {value}
      </button>
    );
  }
  return (
    <textarea
      ref={ref}
      disabled={durable && localPending}
      value={draft}
      rows={1}
      aria-label={ariaLabel}
      onChange={e => setDraft(e.target.value)}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
        if (e.key === "Escape") { e.preventDefault(); cancel(); }
      }}
      style={compact ? styles.chipNameInput : styles.nameInput}
    />
  );
}

function ProjectChip({ item, selected, onSelect, onPointerDown, onRename }) {
  const pos = positionFor(item);
  return (
    <div
      role="button"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onClick={onSelect}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{
        position: "absolute",
        ...pos,
        transform: "translate(-50%, -50%)",
        minWidth: 108,
        maxWidth: 172,
        padding: "7px 9px",
        borderRadius: 7,
        border: selected ? "1px solid var(--primary)" : "1px solid rgba(255,255,255,.12)",
        background: selected ? "rgba(93,175,184,.23)" : "rgba(18,28,42,.94)",
        color: "var(--text)",
        cursor: "grab",
        boxShadow: "0 10px 24px rgba(0,0,0,.24)",
        textAlign: "left",
        touchAction: "none",
        zIndex: selected ? 4 : 3,
      }}
      aria-label={`移动项目 ${item.title}`}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: tierColor(item.priorityTier), flexShrink: 0 }} />
        <InlineNameEditor
          compact itemId={item.id} surface="canvas"
          value={item.title}
          ariaLabel={`改名项目 ${item.title}`}
          onSave={title => onRename(item.id, title)}
        />
      </span>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4, fontSize: 9.5, color: "rgba(232,230,225,.48)" }}>
        <span>{item.priorityTier}</span>
        <span>{item.importanceManual}/{item.dynamicUrgency}</span>
      </span>
    </div>
  );
}

function DurableValueEditor(props) { return <DurableProjectEditor {...props} />; }

function EditableNumber({ value, onChange, ariaLabel, itemId, field }) {
  const account = useAppStateAccount();
  if (account?.durable) return <DurableValueEditor itemId={itemId} field={field} value={value} onChange={onChange} ariaLabel={ariaLabel} type="number" style={styles.numberInput} />;
  return (
    <input
      type="number"
      min="0"
      max="100"
      value={value}
      aria-label={ariaLabel}
      onChange={e => onChange(clampPriorityValue(e.target.value))}
      style={styles.numberInput}
    />
  );
}

function compareProjectItems(a, b, sortMode) {
  if (sortMode === "importance") return b.importanceManual - a.importanceManual || b.priorityScore - a.priorityScore;
  if (sortMode === "urgency") return b.dynamicUrgency - a.dynamicUrgency || b.priorityScore - a.priorityScore;
  return (PRIORITY_RANK[b.priorityTier] || 0) - (PRIORITY_RANK[a.priorityTier] || 0) || b.priorityScore - a.priorityScore;
}

function SortHeader({ id, label, active, onSort }) {
  return (
    <button
      type="button"
      onClick={() => onSort(id)}
      style={{ ...styles.sortButton, ...(active ? styles.sortButtonActive : {}) }}
      aria-pressed={active}
      aria-label={`按${label}从高到低排序`}
    >
      {label}<span style={styles.sortArrow}>↓</span>
    </button>
  );
}

function ProjectPriorityTable({ items, selectedId, sortMode, quadrantFilter, onSort, onFilter, onSelect, onUpdate, onArchive, onOpenLandscape }) {
  const account = useAppStateAccount();
  return (
    <>
      <div style={styles.filterBar} aria-label="象限过滤">
        <button type="button" onClick={() => onFilter("all")} style={{ ...styles.filterChip, ...(quadrantFilter === "all" ? styles.filterChipActive : {}) }}>全部</button>
        {Object.entries(QUADRANTS).map(([id, quadrant]) => (
          <button
            key={id}
            type="button"
            onClick={() => onFilter(id)}
            style={{
              ...styles.filterChip,
              ...(quadrantFilter === id ? styles.filterChipActive : {}),
              borderColor: quadrantFilter === id ? `${quadrant.color}88` : "rgba(255,255,255,.08)",
              color: quadrantFilter === id ? quadrant.color : "rgba(232,230,225,.58)",
            }}
          >
            {quadrant.label}
          </button>
        ))}
      </div>
      <div style={styles.tableWrap}>
        <table style={styles.table}>
          <thead>
            <tr style={styles.headRow}>
              <th style={{ ...styles.th, minWidth: 170 }}>项目</th>
              <th style={styles.th}><SortHeader id="importance" label="重要性" active={sortMode === "importance"} onSort={onSort} /></th>
              <th style={styles.th}><SortHeader id="urgency" label="紧急性" active={sortMode === "urgency"} onSort={onSort} /></th>
              <th style={styles.th}><SortHeader id="priority" label="优先级" active={sortMode === "priority"} onSort={onSort} /></th>
              <th style={styles.th}>象限</th>
              <th style={styles.th}>复盘</th>
              <th style={styles.th}>操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => {
              const quadrant = QUADRANTS[item.quadrant];
              return (
                <tr
                  key={item.id}
                  onClick={() => onSelect(item.id)}
                  style={{
                    ...styles.bodyRow,
                    background: item.id === selectedId ? "rgba(93,175,184,.1)" : "transparent",
                    opacity: item.status === "archived" ? .46 : 1,
                  }}
                >
                  <td style={styles.td}>
                    <InlineNameEditor itemId={item.id} surface="table"
                      value={item.title}
                      ariaLabel={`改名项目 ${item.title}`}
                      onSave={title => onUpdate(item.id, { title })}
                    />
                  </td>
                  <td style={styles.td} onClick={e => e.stopPropagation()}>
                    <EditableNumber itemId={item.id} field="importanceManual" value={item.importanceManual} ariaLabel={`${item.title} 重要性`} onChange={value => onUpdate(item.id, { importanceManual: value })} />
                  </td>
                  <td style={styles.td} onClick={e => e.stopPropagation()}>
                    <EditableNumber itemId={item.id} field="urgencyManual" value={item.urgencyManual} ariaLabel={`${item.title} 紧急性`} onChange={value => onUpdate(item.id, { urgencyManual: value })} />
                    {item.dynamicUrgency !== item.urgencyManual && (
                      <span style={styles.dynamicBadge}>动态 {item.dynamicUrgency}</span>
                    )}
                  </td>
                  <td style={styles.td}>
                    <span style={{ ...styles.tierPill, color: tierColor(item.priorityTier), borderColor: `${tierColor(item.priorityTier)}55` }}>{item.priorityTier}</span>
                  </td>
                  <td style={{ ...styles.td, color: quadrant.color }}>{quadrant.label}</td>
                  <td style={styles.td} onClick={e => e.stopPropagation()}>
                    {account?.durable ? <DurableValueEditor itemId={item.id} field="nextReviewAt" type="date" value={item.nextReviewAt || ''}
                      ariaLabel={`${item.title} 下次复盘`} style={styles.dateInput}
                      onChange={nextReviewAt => onUpdate(item.id, { nextReviewAt })} /> : <input
                      type="date"
                      value={item.nextReviewAt || ""}
                      onChange={e => onUpdate(item.id, { nextReviewAt: e.target.value })}
                      style={styles.dateInput}
                      aria-label={`${item.title} 下次复盘`}
                    />}
                  </td>
                  <td style={styles.td} onClick={e => e.stopPropagation()}>
                    <div style={styles.actionGroup}>
                      {item.id === QINGLVJIAN_ID && (
                        <button type="button" onClick={() => onOpenLandscape(item.id)} style={styles.linkButton}>Landscape</button>
                      )}
                      <button type="button" onClick={() => onArchive(item.id)} style={styles.iconButton} title="暂缓/归档" aria-label={`归档 ${item.title}`}>
                        <I.Archive />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr><td colSpan={7} style={styles.emptyCell}>当前象限没有项目</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PriorityCanvas({ items, selectedId, onSelect, onDragStart, onRename, matrixRef }) {
  return (
    <div ref={matrixRef} style={styles.matrix} aria-label="项目重要性紧急性矩阵">
      <div style={styles.quadrantTopLeft}><strong>战略推进</strong><span>重要 / 不紧急</span></div>
      <div style={styles.quadrantTopRight}><strong>立即处理</strong><span>重要 / 紧急</span></div>
      <div style={styles.quadrantBottomLeft}><strong>暂缓观察</strong><span>不重要 / 不紧急</span></div>
      <div style={styles.quadrantBottomRight}><strong>控制噪音</strong><span>不重要 / 紧急</span></div>
      <div style={styles.axisY}>重要性</div>
      <div style={styles.axisX}>紧急性</div>
      {items.filter(item => item.status !== "archived" || item.__draftRetained).map(item => (
        <ProjectChip
          key={item.id}
          item={item}
          selected={item.id === selectedId}
          onSelect={() => onSelect(item.id)}
          onPointerDown={event => onDragStart(event, item.id)}
          onRename={onRename}
        />
      ))}
    </div>
  );
}

function LandscapeView({ onBack, accountScoped }) {
  return (
    <div>
      <div style={styles.landscapeHeader}>
        <button type="button" onClick={onBack} style={styles.backButton}>
          <I.ArrowL /> 返回要事矩阵
        </button>
        <div>
          <h2 style={styles.landscapeTitle}>青绿间 Landscape</h2>
          <p style={styles.landscapeSubtitle}>具体项目甘特图保留为第二层视图，不参与第一层优先级判断。</p>
        </div>
      </div>
      <GanttView />
      <MilestoneView accountScoped={accountScoped} />
    </div>
  );
}

export default function ProjectPriorityMatrix({ accountScoped = process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED === 'on', durable = process.env.NEXT_PUBLIC_APP_STATE_DURABLE === 'on' } = {}) {
  const account = useAppStateAccount();
  if (account) return <ProjectPriorityMatrixInner account={account} />;
  if (accountScoped || durable) return <AppStateAccountBoundary durable={durable}><ProjectPriorityMatrixScoped /></AppStateAccountBoundary>;
  return <ProjectPriorityMatrixInner />;
}

function ProjectPriorityMatrixScoped() {
  return <ProjectPriorityMatrixInner account={useAppStateAccount()} />;
}

function ProjectPriorityMatrixInner({ account = null }) {
  const isCurrent = () => !account || account.isCurrent();
  const durable = useDurableAppState(account, PROJECT_PRIORITY_CLOUD_KEY);
  const [legacyItems, setItems] = useState([]);
  const [dragItems, setDragItems] = useState(null);
  const items = durable.enabled ? dragItems ?? durable.state.value : legacyItems;
  const titleDraft = useAppStateDraft('project/add');
  const landscapeDraft = useAppStateDraft('project/landscape');
  const submittedTitle = useRef(titleDraft.value?.submitted ?? null);
  const [legacyTitle, setLegacyTitle] = useState("");
  const title = durable.enabled ? titleDraft.value?.text || '' : legacyTitle;
  const setTitle = text => { if (durable.enabled) { if (!text) titleDraft.clear(); else titleDraft.set({ ...titleDraft.value, text, observed: titleDraft.value?.observed || draftObservation(durable.state) }); } else setLegacyTitle(text); };
  const [selectedId, setSelectedId] = useState(null);
  const [legacyLandscape, setLegacyLandscape] = useState(null);
  const landscapeProjectId = durable.enabled ? landscapeDraft.value?.id : legacyLandscape;
  const setLandscapeProjectId = id => { if (durable.enabled) { if (id) landscapeDraft.set({ id }); else landscapeDraft.clear(); } else setLegacyLandscape(id); };
  const [splitRatio, setSplitRatio] = useState(45);
  const [notice, setNotice] = useState("");
  const [sortMode, setSortMode] = useState("priority");
  const [quadrantFilter, setQuadrantFilter] = useState("all");
  const noticeTimerRef = useRef(null);
  const matrixRef = useRef(null);
  const dragCleanupRef = useRef(null);
  const splitDragCleanupRef = useRef(null);
  const layoutRef = useRef(null);
  const { syncStatus, syncMessage, beginSync } = useAppStateSyncStatus(account, PROJECT_PRIORITY_CLOUD_KEY);
  const [legacyReadPending, setInitialReadPending] = useState(true);
  const initialReadPending = durable.enabled ? durable.locked : legacyReadPending;
  useEffect(() => {
    const submitted = submittedTitle.current;
    if (submitted && durable.state.lastCommittedOperationId === submitted.id) {
      if (title === submitted.title) { setTitle(''); }
      submittedTitle.current = null;
    }
  }, [durable.state.lastCommittedOperationId]);
  const pendingCompletionRef = useRef(null);

  // Cloud-backed load: pulls from Supabase (shared across domains/devices),
  // consolidating any legacy per-origin localStorage on first load. Falls
  // back to seed defaults only after a usable read with no cloud/local items.
  const cloudReadRef = useRef(false);
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (durable.enabled) return;
    let mounted = true;
    cloudReadRef.current = false;
    setInitialReadPending(true);
    hydratedRef.current = false;
    const complete = beginSync("loading");
    (account ? account.session.load(PROJECT_PRIORITY_CLOUD_KEY) : loadSyncedList(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY)).then(({ list, source, cloudRead }) => {
      if (!mounted || !isCurrent()) return;
      cloudReadRef.current = cloudRead === true;
      hydratedRef.current = true;
      const actualItems = Array.isArray(list) ? list : [];
      const next = cloudRead === true && actualItems.length === 0
        ? buildDefaultProjectPriorityItems() : actualItems;
      setItems(next);
      setSelectedId(next[0]?.id || null);
      setInitialReadPending(false);
      complete(source === "cloud");
    }, () => {
      if (!mounted || !isCurrent()) return;
      setInitialReadPending(false);
      complete(false);
    });
    return () => { mounted = false; };
  }, [beginSync, account]);

  // Hydration may write only after this mount read a usable cloud list. User
  // edits still attempt the local cache while an unverified read fences the PUT.
  useEffect(() => {
    if (durable.enabled || !isCurrent()) return;
    if (!pendingCompletionRef.current) {
      if (!hydratedRef.current) return;
      if (!cloudReadRef.current) return;
    }
    if (items.length) {
      const complete = pendingCompletionRef.current || beginSync();
      pendingCompletionRef.current = null;
      const finish = ok => { if (isCurrent()) complete(ok); };
      (account ? account.session.save(PROJECT_PRIORITY_CLOUD_KEY, items)
        : saveSyncedList(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY, items, { cloudRead: cloudReadRef.current })).then(finish, () => finish(false));
    }
  }, [items, beginSync, account]);

  useEffect(() => {
    // Scoped views keep layout in memory too: no global IDB/cache access.
    if (account) return;
    let mounted = true;
    ld(SPLIT_STORAGE_KEY, 45).then(value => { if (mounted) setSplitRatio(clampSplitRatio(value)); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!account) sv(SPLIT_STORAGE_KEY, splitRatio);
  }, [splitRatio]);

  // Retain missing/filtered draft targets visibly using their original row.
  const retained = (titleDraft.memory?.entries() || []).filter(([key]) => key.startsWith('project/edit/')).map(([, d]) => d.observed.value.find(row => row.id === d.itemId)).filter(Boolean);
  const retainedIds = new Set(retained.map(row => row.id));
  const allEnriched = sortProjectPriorityItems([...items.filter(row => !retainedIds.has(row.id)), ...retained.filter((row, index) => retained.findIndex(other => other.id === row.id) === index).map(row => ({ ...row, __draftRetained: true }))]);
  const tableItems = useMemo(() => {
    const filtered = quadrantFilter === "all"
      ? allEnriched
      : allEnriched.filter(item => item.quadrant === quadrantFilter || retainedIds.has(item.id));
    return [...filtered].sort((a, b) => compareProjectItems(a, b, sortMode));
  }, [allEnriched, quadrantFilter, sortMode]);
  const selected = allEnriched.find(item => item.id === selectedId) || allEnriched[0];

  const addProject = async event => {
    event.preventDefault();
    if (initialReadPending || !isCurrent()) return;
    if (durable.enabled && (durable.controller.getSnapshot().busy || durable.controller.getSnapshot().recovery)) return;
    const clean = title.trim();
    if (!clean) return;
    const next = {
      id: `proj-${Date.now()}`,
      title: clean,
      status: "active",
      importanceManual: 50,
      urgencyManual: 35,
      nextReviewAt: "",
      reviewCadenceDays: 7,
      stakeholders: [],
      importanceRationale: "手动新增，等待下一次复盘补充判断依据。",
      urgencyRationale: "默认不让新项目自动变成紧急事项。",
    };
    if (durable.enabled) {
      const saving = durable.submit([next, ...(titleDraft.value?.observed?.value || items)], titleDraft.value?.observed || durable.state);
      submittedTitle.current = { id: durable.controller.getSnapshot().recovery?.operationId, title };
      titleDraft.set({ ...titleDraft.value, submitted: submittedTitle.current });
      if (await saving) {
        setSelectedId(next.id);
        if (isCurrent()) { setTitle(''); submittedTitle.current = null; }
      }
      return;
    }
    pendingCompletionRef.current = beginSync();
    setItems(prev => [next, ...prev]);
    setSelectedId(next.id);
    setTitle("");
    setNotice(`已添加：${clean}`);
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => { if (isCurrent()) setNotice(""); }, 2200);
  };

  const updateItem = (id, patch) => {
    if (initialReadPending || !isCurrent()) return;
    if (durable.enabled) return durable.submit(items.map(item => item.id === id ? { ...item, ...patch } : item));
    pendingCompletionRef.current = beginSync();
    setItems(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item));
  };
  const archiveItem = id => updateItem(id, { status: "archived", urgencyManual: 10 });

  const beginDrag = (event, id) => {
    event.preventDefault();
    if (initialReadPending || !isCurrent()) return;
    setSelectedId(id);
    const startRect = matrixRef.current?.getBoundingClientRect();
    const item = allEnriched.find(item => item.id === id);
    if (!startRect || !item) return;
    const usableW = Math.max(1, startRect.width - AXIS_PAD * 2);
    const usableH = Math.max(1, startRect.height - AXIS_PAD * 2);
    const itemX = startRect.left + AXIS_PAD + (item.urgencyManual / 100) * usableW;
    const itemY = startRect.top + AXIS_PAD + ((100 - item.importanceManual) / 100) * usableH;
    const observed = durable.state;
    let finalItems = null;
    const grabOffset = {
      x: event.clientX - itemX,
      y: event.clientY - itemY,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const move = event => {
      if (!isCurrent()) return;
      const rect = matrixRef.current?.getBoundingClientRect();
      if (!rect) return;
      const patch = coordinateFromPointer({ clientX: event.clientX - grabOffset.x, clientY: event.clientY - grabOffset.y }, rect);
      if (durable.enabled) {
        finalItems = items.map(item => item.id === id ? { ...item, ...patch } : item);
        setDragItems(finalItems);
      } else updateItem(id, patch);
    };
    const up = event => {
      if (durable.enabled && event && finalItems && isCurrent()) {
        void durable.submit(finalItems, observed).then(() => { if (isCurrent()) setDragItems(null); });
      } else if (durable.enabled) setDragItems(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("mouseup", up);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("mousemove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("mouseup", up, { once: true });
    dragCleanupRef.current = up;
  };

  useEffect(() => {
    return () => {
      clearTimeout(noticeTimerRef.current);
      dragCleanupRef.current?.();
      splitDragCleanupRef.current?.();
    };
  }, []);

  const beginSplitDrag = event => {
    event.preventDefault();
    if (!isCurrent()) return;
    const move = event => {
      if (!isCurrent()) return;
      const rect = layoutRef.current?.getBoundingClientRect();
      if (!rect) return;
      const ratio = ((event.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(clampSplitRatio(ratio));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("mouseup", up);
      splitDragCleanupRef.current = null;
    };
    splitDragCleanupRef.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("mousemove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("mouseup", up, { once: true });
    splitDragCleanupRef.current = up;
    move(event);
  };

  const nudgeSplit = delta => setSplitRatio(value => clampSplitRatio(value + delta));

  const cloudStatus = durable.enabled ? <AppStateDurableStatus durable={durable} /> : syncStatus === "upgrade_required" ? <AppStateUpgradeGuidance account={account} value={items} moduleName="要事矩阵" /> : (
    <p role="status" aria-live="polite" aria-atomic="true" style={{ margin: "0 0 12px", fontSize: 12, color: syncStatus === "failed" ? "#e8a93e" : "#8b95a1" }}>
      {syncMessage}
    </p>
  );

  if (landscapeProjectId) {
    return <>{cloudStatus}<LandscapeView accountScoped={!!account} onBack={() => setLandscapeProjectId(null)} /></>;
  }

  return (
    <section style={styles.root}>
      {cloudStatus}
      <div style={styles.hero}>
        <div>
          <h2 style={styles.title}>要事矩阵</h2>
          <p style={styles.subtitle}>左侧表格录入与修改项目，右侧坐标系拖动项目位置；两边实时联动生成重要性、紧急性和优先级。</p>
        </div>
      </div>

      <div style={styles.summaryStrip}>
        <span>当前选择：<strong>{selected?.title || "无"}</strong></span>
        <span>重要性 <strong>{selected?.importanceManual ?? "-"}</strong></span>
        <span>紧急性 <strong>{selected?.dynamicUrgency ?? "-"}</strong></span>
        <span>优先级 <strong style={{ color: tierColor(selected?.priorityTier) }}>{selected?.priorityTier || "-"}</strong></span>
        {notice && <span style={styles.notice}>{notice}</span>}
      </div>

      <div
        ref={layoutRef}
        className={durable.enabled ? durableStyles.matrixLayout : undefined}
        style={{
          ...styles.workflowLayout,
          gridTemplateColumns: `${splitRatio}fr 10px ${100 - splitRatio}fr`,
        }}
      >
        <section style={styles.leftPane} aria-label="项目优先级表格">
          <ProjectPriorityTable
            items={tableItems}
            selectedId={selected?.id}
            sortMode={sortMode}
            quadrantFilter={quadrantFilter}
            onSort={setSortMode}
            onFilter={setQuadrantFilter}
            onSelect={setSelectedId}
            onUpdate={updateItem}
            onArchive={archiveItem}
            onOpenLandscape={setLandscapeProjectId}
          />
          <form onSubmit={addProject} style={styles.addForm} aria-label="新增要事矩阵项目">
            <input value={title} disabled={durable.enabled && durable.locked} onKeyDown={e => { if (durable.enabled && e.key === 'Escape') setTitle(''); }} onChange={e => { setTitle(e.target.value); }} placeholder="输入项目名称" style={styles.addInput} />
            <button type="submit" disabled={initialReadPending} style={styles.addButton}><I.Plus /> 添加</button>
          </form>
        </section>
        <button
          type="button"
          aria-label="调整表格和坐标系宽度"
          title="拖动调整左右宽度"
          onPointerDown={beginSplitDrag}
          onKeyDown={e => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              nudgeSplit(-3);
            }
            if (e.key === "ArrowRight") {
              e.preventDefault();
              nudgeSplit(3);
            }
            if (e.key === "Home") {
              e.preventDefault();
              setSplitRatio(36);
            }
            if (e.key === "End") {
              e.preventDefault();
              setSplitRatio(64);
            }
          }}
          style={styles.splitHandle}
        >
          <span style={styles.splitGrip} />
        </button>
        <section style={styles.rightPane} aria-label="项目优先级坐标系">
          <PriorityCanvas
            items={allEnriched}
            selectedId={selected?.id}
            onSelect={setSelectedId}
            onDragStart={beginDrag}
            onRename={(id, title) => updateItem(id, { title })}
            matrixRef={matrixRef}
          />
        </section>
      </div>
    </section>
  );
}

const styles = {
  root: { padding: "0 12px 18px" },
  hero: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, padding: "14px 4px 12px", flexWrap: "wrap" },
  title: { margin: 0, fontSize: 18, fontWeight: 760, color: "var(--text)", fontFamily: "var(--font-display)" },
  subtitle: { margin: "5px 0 0", fontSize: 12, color: "rgba(232,230,225,.52)", maxWidth: 620, lineHeight: 1.5 },
  addForm: { display: "flex", gap: 8, padding: 8, borderTop: "1px solid rgba(255,255,255,.06)", background: "rgba(9,15,24,.5)" },
  addInput: { flex: 1, minWidth: 0, padding: "8px 10px", borderRadius: 7, border: "1px solid var(--border)", background: "rgba(13,20,32,.72)", color: "var(--text)", outline: "none", fontSize: 12 },
  addButton: { display: "flex", alignItems: "center", gap: 5, padding: "8px 11px", borderRadius: 7, border: "none", background: "var(--primary)", color: "#08121f", fontWeight: 700, cursor: "pointer", fontSize: 12 },
  summaryStrip: { display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", padding: "8px 11px", marginBottom: 10, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.5)", color: "rgba(232,230,225,.58)", fontSize: 11 },
  notice: { marginLeft: "auto", color: "var(--primary)", fontWeight: 700 },
  workflowLayout: { display: "grid", gap: 0, alignItems: "stretch" },
  leftPane: { minWidth: 0, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.56)", overflow: "hidden", display: "flex", flexDirection: "column" },
  rightPane: { minWidth: 0, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.44)", overflow: "hidden" },
  splitHandle: { width: 10, minWidth: 10, border: "none", background: "transparent", padding: 0, cursor: "col-resize", display: "flex", alignItems: "stretch", justifyContent: "center", touchAction: "none" },
  splitGrip: { width: 2, borderRadius: 999, background: "rgba(255,255,255,.12)", boxShadow: "0 0 0 1px rgba(93,175,184,.08)", margin: "4px 0" },
  tableWrap: { flex: 1, minHeight: 0, overflow: "auto" },
  filterBar: { display: "flex", gap: 6, padding: "8px", borderBottom: "1px solid rgba(255,255,255,.06)", overflowX: "auto" },
  filterChip: { padding: "5px 8px", borderWidth: 1, borderStyle: "solid", borderColor: "rgba(255,255,255,.08)", borderRadius: 999, background: "rgba(255,255,255,.025)", color: "rgba(232,230,225,.58)", fontSize: 11, cursor: "pointer", whiteSpace: "nowrap" },
  filterChipActive: { background: "rgba(93,175,184,.11)", color: "var(--primary)", borderColor: "rgba(93,175,184,.32)" },
  table: { width: "100%", borderCollapse: "collapse", minWidth: 680 },
  headRow: { position: "sticky", top: 0, zIndex: 2, background: "#101a28", color: "rgba(232,230,225,.44)", fontSize: 10, textTransform: "uppercase", letterSpacing: ".3px" },
  th: { textAlign: "left", padding: "9px 8px", borderBottom: "1px solid rgba(255,255,255,.07)", fontWeight: 650 },
  sortButton: { display: "inline-flex", alignItems: "center", gap: 4, padding: 0, border: "none", background: "transparent", color: "inherit", font: "inherit", fontWeight: 650, cursor: "pointer" },
  sortButtonActive: { color: "var(--primary)" },
  sortArrow: { fontSize: 10, opacity: .85 },
  bodyRow: { cursor: "pointer", borderBottom: "1px solid rgba(255,255,255,.04)" },
  td: { padding: "8px", color: "rgba(232,230,225,.7)", fontSize: 12, verticalAlign: "middle" },
  nameButton: { display: "block", width: "100%", padding: "6px 7px", border: "1px solid transparent", borderRadius: 6, background: "transparent", color: "var(--text)", fontSize: 12, fontFamily: "inherit", textAlign: "left", cursor: "text", wordBreak: "break-word" },
  nameInput: { width: "100%", boxSizing: "border-box", minHeight: 32, padding: "7px 8px", border: "1px solid rgba(93,175,184,.45)", borderRadius: 6, background: "rgba(9,15,24,.85)", color: "var(--text)", fontSize: 12, fontFamily: "inherit", outline: "none", resize: "none" },
  chipNameButton: { display: "block", minWidth: 0, maxWidth: 136, padding: 0, border: "none", background: "transparent", color: "var(--text)", fontSize: 11.5, fontWeight: 650, fontFamily: "inherit", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "text" },
  chipNameInput: { width: 132, minHeight: 24, padding: "3px 5px", borderRadius: 5, border: "1px solid rgba(93,175,184,.45)", background: "rgba(6,10,18,.86)", color: "var(--text)", fontSize: 11.5, fontFamily: "inherit", outline: "none", resize: "none" },
  numberInput: { width: 56, boxSizing: "border-box", padding: "6px 5px", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, background: "rgba(9,15,24,.75)", color: "var(--text)", fontSize: 12, outline: "none" },
  dateInput: { width: 122, boxSizing: "border-box", padding: "6px 5px", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, background: "rgba(9,15,24,.75)", color: "var(--text)", fontSize: 11, outline: "none" },
  dynamicBadge: { display: "block", marginTop: 3, color: "rgba(232,230,225,.38)", fontSize: 9 },
  tierPill: { display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: 34, padding: "3px 7px", border: "1px solid", borderRadius: 999, fontWeight: 780, fontSize: 11 },
  actionGroup: { display: "flex", alignItems: "center", gap: 6 },
  linkButton: { padding: "5px 7px", border: "1px solid rgba(93,175,184,.22)", borderRadius: 6, background: "rgba(93,175,184,.1)", color: "var(--primary)", fontSize: 10, cursor: "pointer" },
  iconButton: { display: "flex", alignItems: "center", justifyContent: "center", padding: 5, border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, background: "rgba(255,255,255,.03)", color: "rgba(232,230,225,.55)", cursor: "pointer" },
  emptyCell: { padding: "24px 12px", textAlign: "center", color: "rgba(232,230,225,.36)", fontSize: 12 },
  matrix: { position: "relative", height: "calc(100vh - 190px)", minHeight: 460, overflow: "hidden", background: "linear-gradient(90deg, transparent calc(50% - .5px), rgba(255,255,255,.14) calc(50% - .5px), rgba(255,255,255,.14) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(0deg, transparent calc(50% - .5px), rgba(255,255,255,.14) calc(50% - .5px), rgba(255,255,255,.14) calc(50% + .5px), transparent calc(50% + .5px)), rgba(9,15,24,.55)" },
  quadrantTopLeft: { position: "absolute", left: 46, top: 24, display: "flex", flexDirection: "column", gap: 2, color: "rgba(93,175,184,.78)", fontSize: 12 },
  quadrantTopRight: { position: "absolute", right: 46, top: 24, display: "flex", flexDirection: "column", gap: 2, color: "rgba(224,124,111,.82)", fontSize: 12, textAlign: "right" },
  quadrantBottomLeft: { position: "absolute", left: 46, bottom: 30, display: "flex", flexDirection: "column", gap: 2, color: "rgba(139,149,161,.72)", fontSize: 12 },
  quadrantBottomRight: { position: "absolute", right: 46, bottom: 30, display: "flex", flexDirection: "column", gap: 2, color: "rgba(232,169,62,.82)", fontSize: 12, textAlign: "right" },
  axisY: { position: "absolute", left: 10, top: "50%", transform: "translateY(-50%) rotate(-90deg)", color: "rgba(232,230,225,.38)", fontSize: 10, letterSpacing: ".5px" },
  axisX: { position: "absolute", left: "50%", bottom: 10, transform: "translateX(-50%)", color: "rgba(232,230,225,.38)", fontSize: 10, letterSpacing: ".5px" },
  landscapeHeader: { display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: "1px solid rgba(255,255,255,.06)" },
  backButton: { display: "flex", alignItems: "center", gap: 6, padding: "7px 10px", borderRadius: 7, border: "1px solid rgba(255,255,255,.08)", background: "rgba(255,255,255,.035)", color: "rgba(232,230,225,.72)", cursor: "pointer", fontSize: 12 },
  landscapeTitle: { margin: 0, fontSize: 14, color: "var(--text)" },
  landscapeSubtitle: { margin: "3px 0 0", fontSize: 11, color: "rgba(232,230,225,.45)" },
};
