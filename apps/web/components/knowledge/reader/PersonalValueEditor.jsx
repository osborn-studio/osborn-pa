"use client";
import { useRef, useState } from "react";

export default function PersonalValueEditor({
  record,
  request,
  onChange,
  onRefresh,
}) {
  const feedback = record.values.find((value) => value.phase === "after_read");
  const [draft, setDraft] = useState(feedback?.value?.toString() ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef(null);
  const basedOnRevision = useRef(record.revision?.id ?? null);
  const change = (value) => {
    setDraft(value);
    pending.current = null;
    setMessage("");
  };
  const save = async (event) => {
    event.preventDefault();
    if (!/^\d{1,3}$/.test(draft) || Number(draft) > 100) {
      setMessage("请输入 0～100 的整数。");
      return;
    }
    setBusy(true);
    setMessage("正在保存…");

    try {
      pending.current ??= {
        event_uuid: crypto.randomUUID(),
        expected_version: feedback?.row_version ?? 0,
        phase: "after_read",
        value: Number(draft),
        reasons: [],
        based_on_revision_id: basedOnRevision.current,
      };
      const data = await request(
        `/api/knowledge/items/${encodeURIComponent(record.item.id)}/value`,
        { method: "PUT", body: JSON.stringify(pending.current) },
      );
      if (
        data?.phase !== "after_read" ||
        !Number.isInteger(data.value) ||
        data.value < 0 ||
        data.value > 100 ||
        !Number.isSafeInteger(data.row_version)
      )
        throw new Error("INVALID_FEEDBACK");
      pending.current = null;
      setConflict(false);
      setMessage("价值分已保存。");
      onChange(data);
    } catch (error) {
      setConflict(error.status === 409);
      setMessage(
        error.status === 409
          ? "另一处已修改。你的分数草稿仍保留，请先读取最新状态。"
          : "保存未确认，请重试。草稿已保留。",
      );
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => {
    setBusy(true);
    try {
      await onRefresh();
      pending.current = null;
      setConflict(false);
      setMessage("已读取最新状态。检查后可再次保存当前草稿。");
    } catch {
      setMessage("暂时无法读取最新状态，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="personal-value-title">
      <h3 id="personal-value-title">对我的价值</h3>
      <p>这是读后的个人判断。50 分表示中性，未评分与 0 分不同。</p>
      {basedOnRevision.current !== (record.revision?.id ?? null) && (
        <p role="note">正文已更新。当前评分草稿仍基于打开时的旧版原文；保存时会保留这个版本来源。</p>
      )}
      {feedback?.revision_id && feedback.revision_id !== record.revision?.id && (
        <p role="note">已保存的价值分来自旧版原文。</p>
      )}
      <form onSubmit={save}>
        <label htmlFor="personal-value">我的价值分 · 0～100</label>
        <div className="value-entry">
          <input
            id="personal-value"
            inputMode="numeric"
            type="number"
            min="0"
            max="100"
            step="1"
            value={draft}
            onChange={(event) => change(event.target.value)}
            disabled={busy}
          />
          <button disabled={busy || conflict} type="submit">
            {busy ? "保存中…" : "保存评分"}
          </button>
        </div>
        <div className="value-presets" aria-label="常用分数">
          {[0, 25, 50, 75, 100].map((value) => (
            <button
              key={value}
              type="button"
              disabled={busy}
              aria-pressed={draft === String(value)}
              onClick={() => change(String(value))}
            >
              {value}
            </button>
          ))}
        </div>
        <p role="status">
          {message || `当前：${feedback ? `${feedback.value}/100` : "未评分"}`}
        </p>
        {conflict && (
          <button type="button" onClick={refresh} disabled={busy}>
            读取最新状态，保留我的草稿
          </button>
        )}
      </form>
    </section>
  );
}
