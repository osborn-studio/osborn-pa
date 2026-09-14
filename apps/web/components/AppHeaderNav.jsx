'use client';
// AppHeaderNav.jsx — shared top-right navigation cluster.
//
// 2026-07-12 Task 2 (Today / Life Horizon / Strategic Radar plan) consolidates
// the duplicated top-right link cluster from TideCalendar into one component
// so every surface (workspace / calendar / goal / today / radar / …) mounts
// the same nav. Morning (/morning) is intentionally NOT part of this nav —
// the route permanent-redirects to /today per the CTO amendment. Today
// (今日简报, /today) is the new lead entry and Strategic Radar (战略雷达,
// /strategic-radar) is a persistent tail entry alongside knowledge / summary.
//
// Active-page indication follows WCAG 1.4.1 ("not by color alone"): the
// active anchor receives aria-current="page" (for AT) AND a non-color
// inset-underline via boxShadow (for sighted users regardless of hue). The
// existing S.hBtn base already renders a visible focus outline from the
// browser default — this component intentionally does not strip it.

import { I, S } from "./lib";
import { useShellEnabled } from "./shell/ShellContext";

// Non-color active indicator: an inset bottom underline via boxShadow. It is
// visible regardless of hue perception, satisfies WCAG 1.4.1, and coexists
// with the existing S.hBtn border so the button remains clickably obvious.
const ACTIVE_STYLE = {
  boxShadow: "inset 0 -2px 0 currentColor",
  borderColor: "var(--primary)",
};

function anchorStyle(currentPath, href) {
  const active = currentPath === href;
  return active
    ? { ...S.hBtn, textDecoration: "none", ...ACTIVE_STYLE }
    : { ...S.hBtn, textDecoration: "none" };
}

// Prefix-active predicate for the /today/health entry: the health workspace
// owns a sub-tree (?section=protocols, ?section=nutrition, …) so a strict
// currentPath === "/today/health" would drop the active indicator on tabbed
// sub-views. Sibling exact-match entries like /today stay equality-based so
// /today/health does not falsely light up 今日简报.
function isTodayHealthActive(currentPath) {
  return typeof currentPath === "string" && currentPath.startsWith("/today/health");
}

export function AppHeaderNav({ currentPath, onSearch, onSettings, settingsRef, settingsOpen }) {
  const shellEnabled = useShellEnabled();
  return (
    <div className="app-header-nav" style={{ display: "flex", gap: 5, flex: "0 1 auto", minWidth: 0, maxWidth: "100%", overflowX: "auto", paddingBottom: 2 }}>
      {!shellEnabled && <>
      <a href="/today" style={anchorStyle(currentPath, "/today")} title="今日简报" aria-label="今日简报" aria-current={currentPath === "/today" ? "page" : undefined} data-active={currentPath === "/today" ? "true" : "false"}><I.Clock /></a>
      <a href="/today/health" style={isTodayHealthActive(currentPath) ? { ...S.hBtn, textDecoration: "none", ...ACTIVE_STYLE } : { ...S.hBtn, textDecoration: "none" }} title="健康工作台" aria-label="健康工作台" aria-current={isTodayHealthActive(currentPath) ? "page" : undefined} data-active={isTodayHealthActive(currentPath) ? "true" : "false"}><I.Pulse /></a>
      <a href="/calendar" style={anchorStyle(currentPath, "/calendar")} title="日程" aria-label="日程" aria-current={currentPath === "/calendar" ? "page" : undefined} data-active={currentPath === "/calendar" ? "true" : "false"}><I.Cal /></a>
      <a href="/workspace" style={anchorStyle(currentPath, "/workspace")} title="工作台" aria-label="工作台" aria-current={currentPath === "/workspace" ? "page" : undefined} data-active={currentPath === "/workspace" ? "true" : "false"}><I.Wave /></a>
      <a href="/goal" style={anchorStyle(currentPath, "/goal")} title="目标" aria-label="目标" aria-current={currentPath === "/goal" ? "page" : undefined} data-active={currentPath === "/goal" ? "true" : "false"}><I.Board /></a>
      <a href="/workspace?view=priority" style={anchorStyle(currentPath, "/workspace?view=priority")} title="轻重缓急" aria-label="轻重缓急" aria-current={currentPath === "/workspace?view=priority" ? "page" : undefined} data-active={currentPath === "/workspace?view=priority" ? "true" : "false"}><I.Diamond /></a>
      <a href="/workspace?view=matrix" style={anchorStyle(currentPath, "/workspace?view=matrix")} title="要事矩阵" aria-label="要事矩阵" aria-current={currentPath === "/workspace?view=matrix" ? "page" : undefined} data-active={currentPath === "/workspace?view=matrix" ? "true" : "false"}><I.Gantt /></a>
      <a href="/workspace?view=diary" style={anchorStyle(currentPath, "/workspace?view=diary")} title="日记" aria-label="日记" aria-current={currentPath === "/workspace?view=diary" ? "page" : undefined} data-active={currentPath === "/workspace?view=diary" ? "true" : "false"}><I.Archive /></a>
      </>}
      <button type="button" style={S.hBtn} onClick={onSearch} aria-label="搜索" title="搜索"><I.Search /></button>
      {!shellEnabled && <>
      <a href="/knowledge" style={anchorStyle(currentPath, "/knowledge")} title="知识库" aria-label="知识库" aria-current={currentPath === "/knowledge" ? "page" : undefined} data-active={currentPath === "/knowledge" ? "true" : "false"}><I.Book /></a>
      <a href="/summary" style={anchorStyle(currentPath, "/summary")} title="每日摘要" aria-label="每日摘要" aria-current={currentPath === "/summary" ? "page" : undefined} data-active={currentPath === "/summary" ? "true" : "false"}><I.Summary /></a>
      <a href="/strategic-radar" style={anchorStyle(currentPath, "/strategic-radar")} title="战略雷达" aria-label="战略雷达" aria-current={currentPath === "/strategic-radar" ? "page" : undefined} data-active={currentPath === "/strategic-radar" ? "true" : "false"}><I.Radar /></a>
      </>}
<button ref={settingsRef} type="button" style={S.hBtn} onClick={onSettings} aria-haspopup="menu" aria-expanded={settingsOpen ? true : false} aria-label="设置" title="设置"><I.Gear /></button>
    </div>
  );
}

export default AppHeaderNav;
