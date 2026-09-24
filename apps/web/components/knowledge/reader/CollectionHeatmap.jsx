"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./reader.module.css";

export default function CollectionHeatmap({ request, onSelect, selectedDate }) {
  const days = useMemo(() => {
    const now = new Date();
    const end = new Date(
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
    );
    return Array.from({ length: 84 }, (_, index) =>
      new Date(end.getTime() - (83 - index) * 86400000)
        .toISOString()
        .slice(0, 10),
    );
  }, []);
  const [counts, setCounts] = useState({}),
    [state, setState] = useState("loading"),
    [focus, setFocus] = useState(83);
  const buttons = useRef([]);
  useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    request(`/api/knowledge/activity?from=${days[0]}&to=${days.at(-1)}`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) {
          setCounts(
            Object.fromEntries(
              data.days.map((day) => [day.local_date, Number(day.count)]),
            ),
          );
          setState("ready");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("error");
      });
    return () => controller.abort();
  }, [request, days]);
  const move = (event, index) => {
    const delta = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[
      event.key
    ];
    if (delta === undefined) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(83, index + delta));
    setFocus(next);
    buttons.current[next]?.focus();
  };
  return (
    <section
      className={styles.heatmap}
      aria-labelledby="collection-activity-title"
    >
      <h2 id="collection-activity-title">
        你的积累 <span>最近 12 周</span>
      </h2>
      {state === "error" ? (
        <p role="status">收藏记录暂时无法加载。</p>
      ) : (
        <>
          <div
            className={styles.heatmapGrid}
            aria-label="首次主动收藏热力图"
            aria-busy={state === "loading"}
          >
            {days.map((day, index) => {
              const count = counts[day] ?? 0;
              const level =
                count === 0
                  ? 0
                  : count === 1
                    ? 1
                    : count < 4
                      ? 2
                      : count < 8
                        ? 3
                        : 4;
              return (
                <button
                  ref={(button) => {
                    buttons.current[index] = button;
                  }}
                  key={day}
                  type="button"
                  data-level={level}
                  tabIndex={focus === index ? 0 : -1}
                  onFocus={() => setFocus(index)}
                  onKeyDown={(event) => move(event, index)}
                  onClick={() => onSelect(day)}
                  disabled={state !== "ready"}
                  aria-label={`${day}，首次收藏 ${count} 篇`}
                  aria-pressed={selectedDate === day}
                  title={`${day} · ${count} 篇`}
                />
              );
            })}
          </div>
          <p className={styles.heatmapLegend}>
            少 <span>0</span>
            <span>1</span>
            <span>2–3</span>
            <span>4–7</span>
            <span>8+</span> 多
          </p>
          <label className={styles.dateSelect}>
            按日期查看
            <select
              value={selectedDate ?? ""}
              onChange={(event) => onSelect(event.target.value || null)}
              disabled={state !== "ready"}
            >
              <option value="">全部日期</option>
              {[...days].reverse().map((day) => (
                <option key={day} value={day}>
                  {day} · {counts[day] ?? 0} 篇
                </option>
              ))}
            </select>
          </label>
          <p>只计首次主动收藏。按收藏当时日期保留，重复保存不加数。</p>
        </>
      )}
    </section>
  );
}
