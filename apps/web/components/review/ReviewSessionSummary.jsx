export default function ReviewSessionSummary({ grouped }) {
  return (
    <div style={{ display: "flex", gap: 20, padding: "12px 0", borderBottom: "1px solid rgba(255,255,255,.08)", color: "#9aa7ad", fontSize: 12 }}>
      <span>执行判断 <strong style={{ color: "#e7ecef" }}>{grouped.execution.length}</strong></span>
      <span>知识判断 <strong style={{ color: "#e7ecef" }}>{grouped.knowledge.length}</strong></span>
    </div>
  );
}
