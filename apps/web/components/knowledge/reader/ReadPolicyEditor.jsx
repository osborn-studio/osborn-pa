"use client";
import { useEffect, useRef, useState } from "react";
function valid(policy) {
  if (
    !policy ||
    !Number.isSafeInteger(policy.version) ||
    policy.version < 1 ||
    !Number.isInteger(policy.rule_min) ||
    policy.rule_min < 0 ||
    policy.rule_min > 110 ||
    !Number.isInteger(policy.value_min) ||
    policy.value_min < 0 ||
    policy.value_min > 100 ||
    typeof policy.allow_personal_override !== "boolean"
  )
    throw new Error("INVALID_POLICY_RESPONSE");
  return policy;
}
export default function ReadPolicyEditor({ request, onSaved }) {
  const [open, setOpen] = useState(false),
    [current, setCurrent] = useState(null),
    [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [message, setMessage] = useState("");
  const pending = useRef(null),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const load = async (preserve = false) => {
    setBusy(true);
    try {
      const next = valid(await request("/api/knowledge/read-policy"));
      if (!live.current) return;
      setCurrent(next);
      if (!preserve)
        setDraft({
          rule_min: String(next.rule_min),
          value_min: String(next.value_min),
          allow_personal_override: next.allow_personal_override,
        });
      pending.current = null;
      setConflict(false);
      setMessage(preserve ? "已读取最新门槛。检查草稿后可再次启用。" : "");
    } catch {
      if (live.current) setMessage("读取门槛失败，请重试。");
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const edit = (key, value) => {
    setDraft((old) => ({ ...old, [key]: value }));
    pending.current = null;
    setMessage("");
  };
  const save = async (event) => {
    event.preventDefault();
    if (
      !/^\d{1,3}$/.test(draft.rule_min) ||
      Number(draft.rule_min) > 110 ||
      !/^\d{1,3}$/.test(draft.value_min) ||
      Number(draft.value_min) > 100
    ) {
      setMessage("请输入范围内的整数门槛。");
      return;
    }

    setBusy(true);
    setMessage("正在保存…");
    try {
      pending.current ??= {
        activate: true,
        event_uuid: crypto.randomUUID(),
        expected_version: current.version,
        rule_min: Number(draft.rule_min),
        value_min: Number(draft.value_min),
        allow_personal_override: draft.allow_personal_override,
      };
      const next = valid(
        await request("/api/knowledge/read-policy", {
          method: "PUT",
          body: JSON.stringify(pending.current),
        }),
      );
      if (!live.current) return;
      pending.current = null;
      setCurrent(next);
      setConflict(false);
      setMessage("新门槛已启用。历史评分保持不变。");
      onSaved(next);
    } catch (error) {
      if (live.current) {
        setConflict(error.status === 409);
        setMessage(
          error.status === 409
            ? "门槛已在别处修改，请先读取最新版本。草稿已保留。"
            : "保存未确认，请重试。草稿已保留。",
        );
      }
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open && !current && !busy) load();
      }}
    >
      <summary>阅读门槛</summary>
      {open && (
        <>
          <p>
            先用规则分筛选；如果你已给出读后价值分，还需满足本人门槛。读完的文章会离开精读队列。
          </p>
          {draft && (
            <form onSubmit={save}>
              <label>
                规则分至少
                <input
                  aria-label="规则分至少"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="110"
                  step="1"
                  value={draft.rule_min}
                  disabled={busy}
                  onChange={(e) => edit("rule_min", e.target.value)}
                />
                <small>满分 110</small>
              </label>
              <label>
                本人读后价值至少
                <input
                  aria-label="本人读后价值至少"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="100"
                  step="1"
                  value={draft.value_min}
                  disabled={busy}
                  onChange={(e) => edit("value_min", e.target.value)}
                />
                <small>满分 100；未评分仍可入选</small>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={draft.allow_personal_override}
                  disabled={busy}
                  onChange={(e) =>
                    edit("allow_personal_override", e.target.checked)
                  }
                />
                允许本人高分放入单独优先列表
              </label>
              <p>启用后，本人高分可覆盖规则门槛；仍需有当前有效规则分。</p>
              <button disabled={busy || conflict} type="submit">
                保存并启用新门槛
              </button>
              <small>当前版本 {current?.version}</small>
            </form>
          )}
          <p role="status">{busy && !draft ? "正在读取门槛…" : message}</p>
          {(!draft || conflict) && !busy && (
            <button type="button" onClick={() => load(Boolean(draft))}>
              {conflict ? "读取最新门槛，保留草稿" : "重试读取门槛"}
            </button>
          )}
        </>
      )}
    </details>
  );
}
