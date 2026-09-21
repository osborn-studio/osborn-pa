"use client";
import { scoreCoverageLabel } from "../../../lib/knowledge/score-coverage-label.mjs";
import { useEffect, useRef, useState } from "react";
import PersonalValueEditor from "./PersonalValueEditor";
import ReaderDocument from "./ReaderDocument";
import ScoreBreakdown from "./ScoreBreakdown";
import ReadPolicyEditor from "./ReadPolicyEditor";
import CollectionHeatmap from "./CollectionHeatmap";
import { isCalendarDate } from "../../../app/api/lib/knowledge/calendar-date.js";
import styles from "./reader.module.css";

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw Object.assign(new Error("服务器暂时无法响应"), {
      status: response.status,
    });
  }
  if (!response.ok)
    throw Object.assign(new Error(data?.error?.code || "请求失败"), {
      status: response.status,
    });
  return data;
}
const validId = (id) =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    id,
  );
const validateRecord = (data, id) => {
  if (!data || data.item?.id !== id || !Array.isArray(data.values))
    throw new Error("INVALID_RECORD");
  return data;
};
const safeSource = (url) => {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
};
export default function ReaderWorkspace({ request = requestJson }) {
  const [items, setItems] = useState([]),
    [cursor, setCursor] = useState(null),
    [listState, setListState] = useState("loading");
  const [selected, setSelected] = useState(null),
    [record, setRecord] = useState(null),
    [detailState, setDetailState] = useState("idle");
  const [fontSize, setFontSize] = useState(18),
    [actionState, setActionState] = useState(""),
    [actionBusy, setActionBusy] = useState(false);
  const [readingConflict, setReadingConflict] = useState(false);
  const [filterDate, setFilterDate] = useState(null);
  const [libraryRefresh,setLibraryRefresh]=useState(0);
  const [scope, setScope] = useState("automatic"),
    [policy, setPolicy] = useState(null);
  const title = useRef(null),
    list = useRef(null),
    listScroll = useRef(0),
    readingRequest = useRef(null),
    windowScroll = useRef(0),
    listButtons = useRef({});
  const listGeneration = useRef(0);
  const selectionGeneration = useRef(0);
  const recordGeneration = useRef(0);
  const activeItem = useRef(null);
  const refreshFlight = useRef(null);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const changeSelection = (id) => {
    if (activeItem.current !== id) {
      activeItem.current = id;
      selectionGeneration.current++;
      recordGeneration.current++;
    }
    setSelected(id);
  };
  const viewGeneration = selectionGeneration.current;
  const loadList = async (next = null) => {
    const generation = ++listGeneration.current;
    setListState("loading");
    try {
      const endpoint =
        scope === "collection"
          ? "/api/knowledge/items?limit=30" +
            (filterDate ? "&date=" + filterDate : "")
          : "/api/knowledge/reading-queue?limit=30";
      const data = await request(
        endpoint + (next ? "&cursor=" + encodeURIComponent(next) : ""),
      );
      if (generation !== listGeneration.current) return;
      let rows;
      if (scope === "collection") rows = data?.items;
      else {
        if (
          !Array.isArray(data?.[scope]) ||
          !Number.isSafeInteger(data?.policy?.version)
        )
          throw new Error("INVALID_QUEUE");
        rows = data[scope].map((entry) => ({
          ...entry.item,
          current_revision_id: entry.revision_id,
          rule_score: entry.rule_score,
          after_read_value: entry.after_read_value,
        }));
        setPolicy(data.policy);
      }
      if (!Array.isArray(rows) || rows.some((item) => !validId(item?.id)))
        throw new Error("INVALID_LIST");
      setItems((old) => (next ? [...old, ...rows] : rows));
      setCursor(data.next_cursor);
      setListState("ready");
    } catch (error) {
      if (generation === listGeneration.current)
        setListState(error.status === 401 ? "unauthorized" : "error");
    }
  };
  useEffect(() => {
    setItems([]);
    setCursor(null);
    loadList();
    return () => {
      listGeneration.current++;
    };
  }, [request, filterDate, scope, libraryRefresh]);
  useEffect(() => {
    const readLocation = () => {
      const params = new URLSearchParams(window.location.search);
      changeSelection(validId(params.get("item")) ? params.get("item") : null);
      const date = isCalendarDate(params.get("date"))
        ? params.get("date")
        : null;
      setFilterDate(date);
      setScope(
        date
          ? "collection"
          : ["collection", "automatic", "priority"].includes(params.get("view"))
            ? params.get("view")
            : "automatic",
      );
    };
    readLocation();
    window.addEventListener("popstate", readLocation);
    return () => window.removeEventListener("popstate", readLocation);
  }, []);
  const refresh = () => {
    if (refreshFlight.current?.view === viewGeneration)
      return refreshFlight.current.promise;
    const generation = recordGeneration.current;
    setRefreshBusy(true);
    const promise = (async () => {
      try {
        const data = validateRecord(
          await request(`/api/knowledge/items/${encodeURIComponent(selected)}`),
          selected,
        );
        if (
          selectionGeneration.current !== viewGeneration ||
          generation !== recordGeneration.current
        )
          throw new Error("STALE_REFRESH");
        recordGeneration.current++;
        readingRequest.current = null;
        setReadingConflict(false);
        setActionState("");
        setRecord(data);
        return data;
      } finally {
        if (refreshFlight.current?.view === viewGeneration) {
          refreshFlight.current = null;
          setRefreshBusy(false);
        }
      }
    })();
    refreshFlight.current = { view: viewGeneration, promise };
    return promise;
  };
  useEffect(() => {
    setRecord(null);
    refreshFlight.current = null;
    setRefreshBusy(false);
    readingRequest.current = null;
    setActionState("");
    setActionBusy(false);
    setReadingConflict(false);
    if (!selected) {
      setDetailState("idle");
      return;
    }
    const controller = new AbortController();
    setDetailState("loading");
    request(`/api/knowledge/items/${encodeURIComponent(selected)}`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) {
          validateRecord(data, selected);
          recordGeneration.current++;
          setRecord(data);
          setDetailState("ready");
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setDetailState(
            error.status === 404
              ? "not_found"
              : error.status === 401
                ? "unauthorized"
                : "error",
          );
      });
    return () => controller.abort();
  }, [selected, request]);
  useEffect(() => {
    if (record) title.current?.focus();
  }, [record?.item?.id]);
  const select = async (id) => {
    if (id !== null && !validId(id)) return;
    if (id) {
      listScroll.current = list.current?.scrollTop ?? 0;
      windowScroll.current = window.scrollY;
    }
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("item", id);
    else url.searchParams.delete("item");
    window.history.pushState({}, "", url);
    changeSelection(id);
    if (!id) {
      if (scope !== "collection") await loadList();
      requestAnimationFrame(() => {
        if (list.current) list.current.scrollTop = listScroll.current;
        window.scrollTo({ top: windowScroll.current, behavior: "instant" });
        (listButtons.current[selected] || list.current)?.focus({
          preventScroll: true,
        });
      });
    }
  };
  const selectDate = (date) => {
    const url = new URL(window.location.href);
    url.searchParams.set("view", "collection");
    url.searchParams.delete("item");
    if (date) url.searchParams.set("date", date);
    else url.searchParams.delete("date");
    window.history.pushState({}, "", url);
    changeSelection(null);
    setScope("collection");
    setFilterDate(date);
  };
  const changeScope = (next) => {
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    url.searchParams.delete("date");
    url.searchParams.delete("item");
    url.hash = "";
    window.history.pushState({}, "", url);
    changeSelection(null);
    setFilterDate(null);
    setScope(next);
  };
  const scopeLabel =
    scope === "automatic"
      ? "达标精读"
      : scope === "priority"
        ? "本人高分优先"
        : "全部收藏";
  const toggleReading = async () => {
    setActionBusy(true);
    setActionState("正在保存阅读状态…");

    try {
      readingRequest.current ??= {
        event_uuid: crypto.randomUUID(),
        expected_version: record.reader?.row_version ?? 0,
        action: record.reader?.completed_at ? "reopen" : "complete",
      };
      const reader = await request(
        `/api/knowledge/items/${encodeURIComponent(selected)}/reading`,
        {
          method: "PUT",
          body: JSON.stringify(readingRequest.current),
        },
      );
      if (
        activeItem.current !== selected ||
        selectionGeneration.current !== viewGeneration
      )
        return;
      if (!Number.isSafeInteger(reader?.row_version))
        throw new Error("INVALID_READER");
      readingRequest.current = null;
      recordGeneration.current++;
      setRecord((old) =>
        old?.item?.id === selected &&
        (old.reader?.row_version ?? 0) <= reader.row_version
          ? { ...old, reader }
          : old,
      );
      setActionState(
        reader.completed_at ? "已记录读完。价值分保持不变。" : "已撤销读完。",
      );
    } catch (error) {
      if (
        activeItem.current !== selected ||
        selectionGeneration.current !== viewGeneration
      )
        return;
      setReadingConflict(error.status === 409);
      setActionState(
        error.status === 409
          ? "阅读状态已在别处更新，请读取最新状态。"
          : "保存未确认，请重试。",
      );
    } finally {
      if (
        activeItem.current === selected &&
        selectionGeneration.current === viewGeneration
      )
        setActionBusy(false);
    }
  };
  const source = safeSource(record?.item?.url_norm);
  const value = record?.values?.find((entry) => entry.phase === "after_read");
  const body = record?.revision?.body_text || record?.legacy_body?.text;
  return (
    <main className={styles.shell} data-reading={Boolean(selected)}>
      <header className={styles.header}>
        <a href="/today" className={styles.brand}>
          OSBORN <span>PA</span>
        </a>
        <h1>我的资料库</h1>
        <a href="/knowledge">返回经典资料库</a>
      </header>
      <aside
        className={styles.library}
        ref={list}
        tabIndex={-1}
        aria-label="资料列表"
      >
        <label className={styles.dateSelect}>
          资料范围
          <select
            aria-label="资料范围"
            value={scope}
            onChange={(event) => changeScope(event.target.value)}
          >
            <option value="automatic">达标精读</option>
            <option value="priority">本人高分优先</option>
            <option value="collection">全部收藏</option>
          </select>
        </label>
        <div className={styles.policy}>
          <ReadPolicyEditor
            request={request}
            onSaved={(next) => {
              setPolicy(next);
              setLibraryRefresh(value=>value+1);
            }}
          />
        </div>
        <CollectionHeatmap
          request={request}
          selectedDate={filterDate}
          onSelect={selectDate}
        />
        <div className={styles.libraryHeading}>
          <h2>{filterDate ? `${filterDate} 的收藏` : scopeLabel}</h2>
          <p>
            {scope === "collection"
              ? "收藏在这里积累，由你判断什么值得读。"
              : scope === "priority"
                ? "本人高分覆盖规则门槛的资料单独放在这里。"
                : `规则至少 ${policy?.rule_min ?? 80}/110，已评分时本人至少 ${policy?.value_min ?? 75}/100。`}
          </p>
          {filterDate && (
            <button onClick={() => selectDate(null)}>查看全部日期</button>
          )}
        </div>
        {listState === "loading" && <p role="status">正在加载收藏…</p>}
        {listState === "unauthorized" && (
          <p role="alert">
            请<a href="/login?next=/knowledge/reader">登录后查看收藏</a>。
          </p>
        )}
        {listState === "error" && (
          <div role="alert">
            <p>收藏暂时无法加载。</p>
            <button onClick={() => loadList()}>重试</button>
          </div>
        )}
        {listState === "ready" && items.length === 0 && (
          <div className={styles.empty}>
            <h3>
              {scope !== "collection"
                ? cursor
                  ? "这批收藏暂未入选"
                  : scope === "automatic"
                    ? "目前没有达标文章"
                    : "目前没有本人高分优先文章"
                : filterDate
                  ? "这一天没有已确认的首次收藏"
                  : "留住第一篇值得读的内容"}
            </h3>
            <p>
              {scope !== "collection"
                ? cursor
                  ? "继续检查更多收藏，门槛不会自动降低。"
                  : "门槛保持不变。你可以查看全部收藏，或明确修改阅读门槛。"
                : "保存后的资料会出现在这里。"}
            </p>
            {scope !== "collection" ? (
              <button onClick={() => changeScope("collection")}>
                查看全部收藏
              </button>
            ) : (
              <a href="/knowledge">去收藏内容</a>
            )}
          </div>
        )}
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.id}>
              <button
                ref={(button) => {
                  listButtons.current[item.id] = button;
                }}
                disabled={Boolean(item.removed_at)}
                onClick={() => select(item.id)}
                aria-current={selected === item.id ? "true" : undefined}
              >
                <span>{item.channel || "我的收藏"}</span>
                <strong>
                  {item.title_norm || item.url_norm || "未命名资料"}
                </strong>
                <small>
                  {item.rule_score
                    ? `规则 ${item.rule_score.level} · ${item.rule_score.score}/110`
                    : item.removed_at
                      ? "已移除 · 收藏记录保留"
                      : item.current_revision_id
                        ? "已有正文版本"
                        : "正文待核验"}
                </small>
              </button>
            </li>
          ))}
        </ul>
        {cursor && (
          <button
            disabled={listState === "loading"}
            onClick={() => loadList(cursor)}
          >
            {scope === "collection" ? "加载更多收藏" : "继续检查更多收藏"}
          </button>
        )}
      </aside>
      <section className={styles.reading} aria-label="精读阅读器">
        {!selected && (
          <div className={styles.welcome}>
            <span>留住上下文，留给自己注意力</span>
            <h2>把好内容，读成自己的判断。</h2>
            <p>
              选择一篇收藏开始阅读。规则分、个人价值和是否读完，各自独立记录。
            </p>
          </div>
        )}
        {selected && (
          <button className={styles.back} onClick={() => select(null)}>
            ← 返回列表
          </button>
        )}
        {detailState === "loading" && <p role="status">正在打开原文…</p>}
        {["error", "not_found", "unauthorized"].includes(detailState) && (
          <div role="alert">
            <h2>
              {detailState === "not_found"
                ? "这篇资料不可访问"
                : "暂时无法打开资料"}
            </h2>
            <p>检查登录状态，或返回资料库重试。</p>
            {detailState === "unauthorized" && (
              <a href="/login?next=/knowledge/reader">登录</a>
            )}
          </div>
        )}
        {record && (
          <div className={styles.document}>
            <div className={styles.eyebrow}>
              {record.item.channel || "我的收藏"} ·{" "}
              {record.revision?.extraction_state === "complete"
                ? "完整正文"
                : record.legacy_body
                  ? "历史正文 · 完整性未核验"
                  : "全文尚未完整取得"}
            </div>
            <h2 ref={title} tabIndex={-1}>
              {record.item.title}
            </h2>
            <div className={styles.meta}>
              {source && (
                <a href={source} target="_blank" rel="noopener noreferrer">
                  查看原始来源 ↗
                </a>
              )}
              <span>
                {record.reader?.completed_at ? "已明确读完" : "尚未确认读完"}
              </span>
              <span>本人 {value ? `${value.value}/100` : "未评分"}</span>
            </div>
            <details className={styles.score}>
              <summary>
                {record.score?.current_valid === true
                  ? `规则 ${record.score.level} · ${record.score.score}/110`
                  : `规则 ${scoreCoverageLabel(record.score).label}`}{" "}
                · 查看依据
              </summary>
              <p>
                规则分统计结构信号，不表示事实准确率或来源可信度。本人价值分单独记录。
              </p>
              <ScoreBreakdown score={record.score} />
            </details>
            <label className={styles.fontControl}>
              正文字号{" "}
              <select
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
              >
                {[16, 18, 20, 22].map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
            {body ? (
              <article className={styles.body} style={{ fontSize }}>
                <ReaderDocument text={body} source={source} />
              </article>
            ) : (
              <div className={styles.empty}>
                <h3>链接已保留，全文尚待取得</h3>
                <p>当前不能按完整长文评分。你仍可打开原始来源。</p>
              </div>
            )}
            <div className={styles.feedback}>
              <PersonalValueEditor
                key={record.item.id}
                record={record}
                request={request}
                onChange={(feedback) => {
                  if (selectionGeneration.current !== viewGeneration) return;
                  recordGeneration.current++;
                  setRecord((current) =>
                    current?.item?.id === selected
                      ? {
                          ...current,
                          values: [
                            ...current.values.filter(
                              (value) => value.phase !== feedback.phase,
                            ),
                            feedback,
                          ],
                        }
                      : current,
                  );
                }}
                onRefresh={refresh}
              />
              <section>
                <h3>阅读状态</h3>
                <p>打开页面或保存分数，不会自动标记读完。</p>
                <button
                  disabled={actionBusy || readingConflict}
                  onClick={toggleReading}
                >
                  {record.reader?.completed_at ? "撤销读完" : "我已读完"}
                </button>
                <p role="status">{actionState}</p>
                {readingConflict && (
                  <button
                    disabled={refreshBusy}
                    onClick={async () => {
                      try {
                        await refresh();
                        readingRequest.current = null;
                        setReadingConflict(false);
                        setActionState("状态已更新，请重新选择。");
                      } catch {
                        setActionState("读取失败，请重试。");
                      }
                    }}
                  >
                    读取最新阅读状态
                  </button>
                )}
              </section>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
