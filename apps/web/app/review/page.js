'use client';
// app/review/page.js — unified Review Center (merge of the Today/Life Horizon
// weekly review and the Knowledge-to-Action decision queue).
//
// One page, two behaviorally separate lanes (session design "Review Center"):
//   知识 lane  → ReviewQueue: the "待我判断" decision queue for captured
//                knowledge (corpus / goal / calendar / radar / archive / snooze).
//   执行 lane  → ReviewView: the weekly execution recap — 7-day energy trend,
//                daily/weekly review, completion summary (data from /api/life/*).
// `?lane=knowledge` deep-links straight to the knowledge decision queue.

import { useEffect, useState } from "react";
import ReviewQueue from "../../components/review/ReviewQueue.jsx";
import ReviewView from "../../components/review/ReviewView";

const TABS = ["待我判断", "知识复盘", "执行复盘"];

export default function ReviewPage() {
  const [tab, setTab] = useState("待我判断");
  const [lane, setLane] = useState("");
  useEffect(() => {
    const l = new URLSearchParams(window.location.search).get("lane") || "";
    setLane(l);
    if (l === "execution") setTab("执行复盘");
    else if (l === "knowledge") setTab("知识复盘");
  }, []);

  return (
    <div style={{ minHeight: "100dvh", background: "var(--bg-0)", fontFamily: "var(--font-body)" }}>
      <div style={{ maxWidth: 880, margin: "0 auto", padding: "0 16px" }}>
        <nav style={{ display: "flex", gap: 4, borderBottom: "1px solid #1e2a30", overflowX: "auto" }}>
          {TABS.map((name) => (
            <button
              key={name}
              onClick={() => setTab(name)}
              style={{
                padding: "10px 14px",
                border: 0,
                borderBottom: tab === name ? "2px solid #73b8ae" : "2px solid transparent",
                background: "transparent",
                color: tab === name ? "#e7ecef" : "#718087",
                whiteSpace: "nowrap",
                cursor: "pointer",
              }}
            >
              {name}
            </button>
          ))}
        </nav>

        {tab === "待我判断" && <ReviewQueue initialLane={lane} />}
        {tab === "知识复盘" && <ReviewQueue initialLane="knowledge" />}
        {tab === "执行复盘" && <ReviewView />}
      </div>
    </div>
  );
}
