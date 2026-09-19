'use client';
// MilestoneView.jsx — 项目里程碑卡片 + 倒计时 (P2)
// 替换 GanttView，数据存于 localStorage key: humaner_milestones
import { useEffect, useRef } from "react";
import { I, S, toLocalDateString } from "./lib";
import { loadSyncedList, saveSyncedList } from "../lib/app-state-sync";
import AppStateAccountBoundary, { useAppStateAccount, useAccountState as useState } from "./AppStateAccountBoundary";
import { useDurableAppState } from '../lib/use-durable-app-state';
import { useAppStateDraft } from '../lib/use-app-state-draft';
import { draftObservation } from '../lib/app-state-draft-memory';
import AppStateDurableStatus from './AppStateDurableStatus';
import AppStateUpgradeGuidance from './AppStateUpgradeGuidance';
import { useAppStateSyncStatus } from "../lib/use-app-state-sync-status";

// Cloud-backed: milestones now live in Supabase app_state (key "milestones"),
// with the legacy localStorage key as a write-through cache + migration source.
const STORAGE_KEY = "humaner_milestones";
const MILESTONES_CLOUD_KEY = "milestones";

const STATUS_CFG = {
  upcoming: { label: "待完成", color: "#4285f4", icon: "⏳" },
  active:   { label: "进行中", color: "#e8a93e", icon: "🔥" },
  done:     { label: "已完成", color: "#34a853", icon: "✅" },
};

// 2026-05-16 (design doc 31, bug-4) — return null for unparseable input
// instead of NaN-based days. Callers must handle null (CountdownBadge
// hides itself if so).
function daysUntil(dateStr) {
  const norm = toLocalDateString(dateStr);
  if (!norm) return null;
  const target = new Date(norm + "T00:00:00");
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((target - now) / 86400000);
}

function CountdownBadge({ dateStr, status }) {
  if (status === "done") return null;
  const days = daysUntil(dateStr);
  if (days === null) return null; // no valid date → no badge (don't render "NaN 天")
  let text, color;
  if (days < 0) {
    text = `逾期 ${Math.abs(days)} 天`;
    color = "#e85d5d";
  } else if (days === 0) {
    text = "今天到期";
    color = "#e8a93e";
  } else if (days <= 7) {
    text = `${days} 天后`;
    color = "#e8a93e";
  } else {
    text = `${days} 天`;
    color = "rgba(232,230,225,.5)";
  }
  return (
    <span style={{ fontSize: 11, color, fontWeight: 600, flexShrink: 0 }}>
      {text}
    </span>
  );
}

// 编辑弹窗
function EditModal({ milestone, onSave, onClose, initialReadPending, localPending, recovery, onRetryLocal, returnFocus, draftFields, onDraftFields }) {
  const account = useAppStateAccount();
  const isCurrent = () => !account || account.isCurrent();
  const [legacyFields, setLegacyFields] = useState(
    milestone || { name: "", date: "", status: "upcoming", note: "" }
  );
  const f = account?.durable ? draftFields : legacyFields;
  const setF = account?.durable ? onDraftFields : setLegacyFields;
  const modal = useRef(null);
  const fieldsLocked = localPending || !!recovery;
  useEffect(() => {
    if (!account?.durable) return;
    const previous = returnFocus || document.activeElement;
    modal.current?.querySelector('input')?.focus();
    return () => { if (isCurrent() && previous?.isConnected) previous.focus(); };
  }, [account, returnFocus]);
  useEffect(() => {
    if (recovery && !localPending) modal.current?.querySelector('[data-local-retry]')?.focus();
  }, [recovery, localPending]);
  return (
    <div style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,.55)",
      backdropFilter: "blur(3px)", display: "flex",
      alignItems: "flex-end", justifyContent: "center", zIndex: 100
    }} onClick={() => { if (!localPending) onClose(); }}>
      <div ref={modal} role={account?.durable ? 'dialog' : undefined} aria-modal={account?.durable ? true : undefined}
        aria-label={milestone ? '编辑里程碑' : '新建里程碑'}
        onKeyDown={event => {
          if (!account?.durable) return;
          if (event.key === 'Escape' && !localPending) { event.preventDefault(); onClose(); }
          if (event.key === 'Tab') {
            const nodes = [...modal.current.querySelectorAll('input:not(:disabled), select:not(:disabled), button:not(:disabled)')];
            const first = nodes[0], last = nodes.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }} style={{
        width: "100%", maxWidth: 480, background: "#1a2a3a",
        ...(account?.durable ? { maxHeight: '90dvh', overflowY: 'auto' } : {}),
        borderTop: "1px solid rgba(255,255,255,.08)",
        borderRadius: "14px 14px 0 0", padding: "20px 16px 28px"
      }} onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 14px", color: "#e8e6e1" }}>
          {milestone ? "编辑里程碑" : "新建里程碑"}
        </h3>
        <div style={{ marginBottom: 10 }}>
          <label style={S.lbl}>名称</label>
          <input disabled={fieldsLocked} style={S.inp} aria-label="名称" placeholder="里程碑名称" value={f.name} autoFocus
            onChange={e => setF({ ...f, name: e.target.value })} />
        </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <label style={S.lbl}>目标日期</label>
            <input disabled={fieldsLocked} style={S.inp} type="date" aria-label="目标日期" value={f.date}
              onChange={e => setF({ ...f, date: e.target.value })} />
          </div>
          <div style={{ flex: 1 }}>
            <label style={S.lbl}>状态</label>
            <select disabled={fieldsLocked} aria-label="状态" style={{ ...S.inp, cursor: "pointer" }} value={f.status}
              onChange={e => setF({ ...f, status: e.target.value })}>
              <option value="upcoming">⏳ 待完成</option>
              <option value="active">🔥 进行中</option>
              <option value="done">✅ 已完成</option>
            </select>
          </div>
        </div>
        <div style={{ marginBottom: 14 }}>
          <label style={S.lbl}>备注</label>
          <input disabled={fieldsLocked} style={S.inp} aria-label="备注" placeholder="可选备注" value={f.note}
            onChange={e => setF({ ...f, note: e.target.value })} />
        </div>
        {recovery && <p role="status" style={{ color: '#f1c16b', fontSize: 12 }}>
          {localPending ? '正在保存到本机…' : '本机保存失败。以上原提交内容已锁定保留，请重试同一提交。'}
        </p>}
        <div style={{ display: "flex", gap: 8 }}>
          <button style={{
            flex: 1, padding: "8px", background: "rgba(255,255,255,.05)",
            border: "1px solid rgba(255,255,255,.08)", borderRadius: 7,
            color: "rgba(232,230,225,.55)", fontSize: 12, cursor: "pointer"
          }} disabled={localPending} onClick={onClose}>取消</button>
          {recovery ? <button data-local-retry style={S.saveBtn} disabled={localPending} onClick={() => {
            if (isCurrent()) void onRetryLocal();
          }}>重试本机保存（原提交）</button> : <button style={S.saveBtn} disabled={initialReadPending} onClick={() => {
            if (initialReadPending || !isCurrent()) return;
            if (f.name.trim() && f.date) onSave({ ...f, name: f.name.trim() });
          }}>保存</button>}
        </div>
      </div>
    </div>
  );
}

export default function MilestoneView({ accountScoped = process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED === 'on', durable = process.env.NEXT_PUBLIC_APP_STATE_DURABLE === 'on' } = {}) {
  const account = useAppStateAccount();
  if (account) return <MilestoneViewInner account={account} />;
  if (accountScoped || durable) return <AppStateAccountBoundary durable={durable}><MilestoneViewScoped /></AppStateAccountBoundary>;
  return <MilestoneViewInner />;
}

function MilestoneViewScoped() {
  return <MilestoneViewInner account={useAppStateAccount()} />;
}

function MilestoneViewInner({ account = null }) {
  const isCurrent = () => !account || account.isCurrent();
  const durable = useDurableAppState(account, MILESTONES_CLOUD_KEY);
  const [legacyMilestones, setMilestones] = useState([]);
  const milestones = durable.enabled ? durable.state.value : legacyMilestones;
  const editDraft = useAppStateDraft('milestone/edit');
  const submitted = useRef(editDraft.value?.operationId ?? null), editingFocus = useRef(null);
  const [legacyEditing, setLegacyEditing] = useState(null);
  const editing = durable.enabled ? editDraft.value?.editing : legacyEditing;
  const setEditing = value => {
    if (!durable.enabled) { setLegacyEditing(value); return; }
    if (!value) { editDraft.clear(); return; }
    editDraft.set({ editing: value, observed: draftObservation(durable.state),
      fields: value === 'new' ? { name: '', date: '', status: 'upcoming', note: '' } : value });
  }; // null | "new" | milestone object
  const [filter, setFilter] = useState("all"); // "all" | "upcoming" | "active" | "done"
  const { syncStatus, syncMessage, beginSync } = useAppStateSyncStatus(account, MILESTONES_CLOUD_KEY);
  const [legacyReadPending, setInitialReadPending] = useState(true);
  const initialReadPending = durable.enabled ? durable.locked : legacyReadPending;
  useEffect(() => {
    if (!durable.state.busy && submitted.current && submitted.current === durable.state.lastCommittedOperationId) {
      setEditing(null); submitted.current = null;
    }
  }, [durable.state.lastCommittedOperationId, durable.state.busy]);

  // Cloud-backed load: shared across domains/devices, consolidating any
  // legacy per-origin localStorage on first load (non-destructive).
  const cloudReadRef = useRef(false);
  useEffect(() => {
    if (durable.enabled) return;
    let mounted = true;
    cloudReadRef.current = false;
    setInitialReadPending(true);
    const complete = beginSync("loading");
    (account ? account.session.load(MILESTONES_CLOUD_KEY) : loadSyncedList(MILESTONES_CLOUD_KEY, STORAGE_KEY)).then(({ list, source, cloudRead }) => {
      if (!mounted || !isCurrent()) return;
      cloudReadRef.current = cloudRead === true;
      setMilestones(Array.isArray(list) ? list : []);
      setInitialReadPending(false);
      complete(source === "cloud");
    }, () => {
      if (!mounted || !isCurrent()) return;
      setInitialReadPending(false);
      complete(false);
    });
    return () => { mounted = false; };
  }, [beginSync, account]);

  // Write-through to cloud + localStorage.
  const save = (list, observed = durable.state) => {
    if (initialReadPending || !isCurrent()) return;
    if (durable.enabled) return durable.submit(list, observed);
    const complete = beginSync();
    setMilestones(list);
    const finish = ok => { if (isCurrent()) complete(ok); };
    (account ? account.session.save(MILESTONES_CLOUD_KEY, list)
      : saveSyncedList(MILESTONES_CLOUD_KEY, STORAGE_KEY, list, { cloudRead: cloudReadRef.current })).then(finish, () => finish(false));
  };

  const handleSave = async (data) => {
    if (initialReadPending || !isCurrent()) return;
    if (durable.enabled) {
      if (durable.controller.getSnapshot().busy || durable.controller.getSnapshot().recovery) return;
      const original = editDraft.value.observed.value;
      const list = editing === 'new' ? [...original, { ...data, id: crypto.randomUUID() }]
        : original.map(m => m.id === editing.id ? { ...m, ...data } : m);
      const saving = save(list, editDraft.value.observed);
      submitted.current = durable.controller.getSnapshot().recovery?.operationId;
      editDraft.set({ ...editDraft.value, operationId: submitted.current });
      if (await saving && isCurrent()) { setEditing(null); submitted.current = null; }
      return;
    }
    if (editing === "new") {
      save([...milestones, { ...data, id: "m" + Date.now() }]);
    } else {
      save(milestones.map(m => m.id === editing.id ? { ...m, ...data } : m));
    }
    setEditing(null);
  };

  const handleDelete = (id) => {
    save(milestones.filter(m => m.id !== id));
  };

  const toggleStatus = (id) => {
    const order = ["upcoming", "active", "done"];
    save(milestones.map(m => {
      if (m.id !== id) return m;
      const next = order[(order.indexOf(m.status) + 1) % order.length];
      return { ...m, status: next };
    }));
  };

  const visible = milestones.filter(m => filter === "all" || m.status === filter)
    .sort((a, b) => {
      // done 排最后，其余按日期升序
      if (a.status === "done" && b.status !== "done") return 1;
      if (b.status === "done" && a.status !== "done") return -1;
      return (a.date || "").localeCompare(b.date || "");
    });

  const filterBtnStyle = (k) => ({
    padding: "4px 10px", borderRadius: 6, fontSize: 11, cursor: "pointer",
    background: filter === k ? "rgba(93,175,184,.2)" : "rgba(255,255,255,.04)",
    border: `1px solid ${filter === k ? "rgba(93,175,184,.4)" : "rgba(255,255,255,.06)"}`,
    color: filter === k ? "#5dafb8" : "rgba(232,230,225,.5)",
    fontWeight: filter === k ? 600 : 400,
  });

  return (
    <div style={{ padding: "0 4px" }}>
      <div style={S.secHead}>
        <h2 style={S.secTitle}>项目里程碑 · {milestones.length} 个</h2>
        <button style={S.addBtn2} disabled={initialReadPending} onClick={event => {
          if (initialReadPending || !isCurrent()) return;
          editingFocus.current = event.currentTarget;
          setEditing("new");
        }}>
          <I.Plus /> 新建
        </button>
      </div>

      {durable.enabled ? <AppStateDurableStatus durable={durable} /> : syncStatus === "upgrade_required" ? <AppStateUpgradeGuidance account={account} value={milestones} moduleName="里程碑" /> : <p role="status" aria-live="polite" aria-atomic="true" style={{ margin: "0 12px 12px", fontSize: 12, color: syncStatus === "failed" ? "#e8a93e" : "#8b95a1" }}>
        {syncMessage}
      </p>}

      {/* 状态过滤 */}
      <div style={{ display: "flex", gap: 6, padding: "0 12px 12px" }}>
        <button style={filterBtnStyle("all")} onClick={() => setFilter("all")}>全部</button>
        <button style={filterBtnStyle("upcoming")} onClick={() => setFilter("upcoming")}>⏳ 待完成</button>
        <button style={filterBtnStyle("active")} onClick={() => setFilter("active")}>🔥 进行中</button>
        <button style={filterBtnStyle("done")} onClick={() => setFilter("done")}>✅ 已完成</button>
      </div>

      {visible.length === 0 && (
        <div style={S.empty}>
          <p style={{ fontSize: 32, margin: "0 0 8px" }}>🚩</p>
          <p style={S.emptyT}>
            {filter === "all" ? "还没有里程碑，点击新建" : `没有${STATUS_CFG[filter]?.label}的里程碑`}
          </p>
        </div>
      )}

      {visible.map(m => {
        const cfg = STATUS_CFG[m.status] || STATUS_CFG.upcoming;
        const days = daysUntil(m.date);
        const overdue = m.status !== "done" && days < 0;
        return (
          <div key={m.id} style={{
            margin: "0 12px 8px",
            background: "rgba(255,255,255,.03)",
            border: `1px solid ${overdue ? "rgba(232,93,93,.3)" : "rgba(255,255,255,.07)"}`,
            borderLeft: `3px solid ${cfg.color}`,
            borderRadius: 8, padding: "10px 12px",
            opacity: m.status === "done" ? 0.6 : 1,
          }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                  <span style={{ fontSize: 14 }}>{cfg.icon}</span>
                  <span style={{
                    fontSize: 13, fontWeight: 600, color: "#e8e6e1",
                    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis"
                  }}>{m.name}</span>
                </div>
                <div style={{ display: "flex", align: "center", gap: 10, fontSize: 11, color: "rgba(232,230,225,.45)" }}>
                  <span>📅 {toLocalDateString(m.date) || m.date || "—"}</span>
                  {m.note && <span>· {m.note}</span>}
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, flexShrink: 0 }}>
                <CountdownBadge dateStr={m.date} status={m.status} />
                <div style={{ display: "flex", gap: 4 }}>
                  {/* 切换状态 */}
                  <button disabled={initialReadPending} onClick={() => toggleStatus(m.id)} title="切换状态" style={{
                    padding: "2px 6px", fontSize: 10, cursor: "pointer",
                    background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.08)",
                    borderRadius: 4, color: "rgba(232,230,225,.5)"
                  }}>{cfg.label}</button>
                  {/* 编辑 */}
                  <button disabled={initialReadPending} onClick={event => { editingFocus.current = event.currentTarget; setEditing(m); }} title="编辑" style={{
                    padding: "2px 6px", fontSize: 10, cursor: "pointer",
                    background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.08)",
                    borderRadius: 4, color: "rgba(232,230,225,.5)"
                  }}>✏️</button>
                  {/* 删除 */}
                  <button disabled={initialReadPending} onClick={() => handleDelete(m.id)} title="删除" style={{
                    padding: "2px 6px", fontSize: 10, cursor: "pointer",
                    background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.08)",
                    borderRadius: 4, color: "rgba(232,93,93,.6)"
                  }}>🗑</button>
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {editing && (
        <EditModal
          draftFields={editDraft.value?.fields}
          onDraftFields={fields => editDraft.set({ ...editDraft.value, fields })}
          milestone={editing === "new" ? null : editing}
          initialReadPending={initialReadPending}
          localPending={durable.enabled && durable.state.busy}
          recovery={durable.enabled && durable.state.recovery}
          onRetryLocal={() => durable.controller.retryLocal()}
          returnFocus={editingFocus.current}
          onSave={handleSave}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
