'use client';
// components/ErrorBoundary.jsx — generic React error boundary with retry.
//
// Shipped 2026-05-16 (design doc 31, bug-3) to wrap the project (Gantt +
// Milestone) surface. The user reported intermittent first-click errors
// there — most often a hydration race in @chenglou/pretext SVG text
// measurement. Without a boundary, the whole surface white-screened
// until the user navigated away and back. With one, the user sees a
// recoverable "重试" card and can usually continue immediately.
//
// Generic by design: any future surface can wrap itself in this without
// dragging in project-specific copy.
import { Component } from "react";

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, retryKey: 0 };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Log so we still see crashes in production observability without
    // breaking the user's flow.
    if (typeof console !== "undefined") {
      console.error("[ErrorBoundary]", error, info?.componentStack || "");
    }
  }

  reset = () => {
    this.setState(({ retryKey }) => ({ error: null, retryKey: retryKey + 1 }));
  };

  render() {
    const { error, retryKey } = this.state;
    const { children, label = "出错了", fallback } = this.props;

    if (error) {
      if (typeof fallback === "function") return fallback(error, this.reset);
      return (
        <div role="alert" style={{
          margin: "16px 12px",
          padding: "20px 16px",
          background: "rgba(232,93,93,.06)",
          border: "1px solid rgba(232,93,93,.2)",
          borderRadius: 10,
          textAlign: "center",
        }}>
          <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "#e85d5d" }}>
            ⚠ {label}
          </p>
          <p style={{ margin: "6px 0 14px", fontSize: 11, color: "rgba(232,230,225,.5)" }}>
            {String(error?.message || error || "未知错误")}
          </p>
          <button
            type="button"
            onClick={this.reset}
            style={{
              padding: "6px 14px",
              fontSize: 12,
              fontWeight: 600,
              background: "rgba(93,175,184,.15)",
              border: "1px solid rgba(93,175,184,.35)",
              borderRadius: 6,
              color: "#5dafb8",
              cursor: "pointer",
              fontFamily: "var(--font-body)",
            }}
          >
            重试
          </button>
        </div>
      );
    }

    // The retryKey forces React to fully unmount + remount the subtree
    // when the user hits 重试, so stale state inside the child can't
    // re-throw immediately.
    return <div key={retryKey} style={{ display: "contents" }}>{children}</div>;
  }
}
