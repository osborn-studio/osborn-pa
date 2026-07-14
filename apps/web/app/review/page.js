'use client';

import { useEffect, useState } from "react";
import ReviewQueue from "../../components/review/ReviewQueue.jsx";

const TABS = ["待我判断", "今日复盘", "知识复盘", "每周复盘", "历史"];

export default function ReviewPage() {
  const [tab, setTab] = useState("待我判断");
  const [lane, setLane] = useState("");
  useEffect(() => setLane(new URLSearchParams(window.location.search).get("lane") || ""), []);
  return (
    <main style={{ minHeight: "100vh", background: "#09111a", color: "#e7ecef", padding: "24px clamp(16px, 5vw, 64px) 80px" }}>
      <div style={{ maxWidth: 920, margin: "0 auto" }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
          <div><a href="/" style={{ color: "#73b8ae", fontSize: 12, textDecoration: "none" }}>OSBORN PA</a><h1 style={{ margin: "6px 0 0", fontSize: 24 }}>复盘中心</h1></div>
          <a href="/knowledge" style={{ color: "#aab6bb", fontSize: 12 }}>知识库</a>
        </header>
        <nav aria-label="复盘视图" style={{ display: "flex", overflowX: "auto", borderBottom: "1px solid rgba(255,255,255,.1)", marginTop: 24 }}>
          {TABS.map((name) => <button key={name} onClick={() => setTab(name)} style={{ padding: "10px 14px", border: 0, borderBottom: tab === name ? "2px solid #73b8ae" : "2px solid transparent", background: "transparent", color: tab === name ? "#e7ecef" : "#718087", whiteSpace: "nowrap", cursor: "pointer" }}>{name}</button>)}
        </nav>
        {tab === "待我判断" ? <ReviewQueue initialLane={lane} /> : (
          <section style={{ padding: "32px 0" }}><h2 style={{ fontSize: 16, margin: 0 }}>{tab}</h2><p style={{ color: "#7f8d94", fontSize: 13, lineHeight: 1.7 }}>当前队列的已完成决定会汇总到这里，形成可追踪的执行与知识复盘记录。</p></section>
        )}
      </div>
    </main>
  );
}
