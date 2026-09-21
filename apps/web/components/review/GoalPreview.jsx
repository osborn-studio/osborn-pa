'use client';
import { useEffect, useRef, useState } from 'react';
import { postGoalCommand } from '../../lib/review/goal-intents.js';
import styles from './goal-confirmation.module.css';

export const GOAL_HORIZONS = [['inbox','收件箱'],['today','今天'],['tomorrow','明天'],['this_week','本周'],['next_week','下周'],['this_month','本月'],['next_month','下月'],['this_year','今年'],['lifetime','一生']];
const validText = text => !text.includes('\0') && text.isWellFormed();
// Match the HTTP validator's UTF-16 string.length, without splitting an emoji.
const prefillTitle = text => text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, '');
export function GoalSource({ source, pin }) {
  return <div className={styles.source}>
    <strong>来源：{source.title || '未命名来源'}</strong>
    <p>提取状态：{source.extraction_state === 'partial' ? '部分内容 · 未验证（partial / unverified）' : source.extraction_state === 'complete' ? '完整提取' : '未验证'}</p>
    <a href={`/knowledge/reader?view=collection&item=${encodeURIComponent(pin.item_id)}`} target="_blank" rel="noopener noreferrer">打开规范原文</a>
    <small>预览固定于此版本；阅读器可能显示更新版本，确认不会自动更新来源。</small>
  </div>;
}
export default function GoalPreview({ item, onConfirm, disabled }) {
  const [preview, setPreview] = useState(null), [title, setTitle] = useState(''), [column, setColumn] = useState('today');
  const [quote, setQuote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lifetime = useRef(null), titleRef = useRef(null);
  const validTitle = Boolean(title.trim()) && title.length <= 500 && validText(title);
  const validQuote = quote.length <= 4096 && validText(quote);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, []);
  useEffect(() => { if (preview) titleRef.current?.focus(); }, [preview]);
  const prepare = async () => {
    const controller = lifetime.current;
    setBusy(true); setError('');
    try {
      const body = await postGoalCommand({ operation: 'preflight', knowledge_id: item.source_id, review_id: item.id }, controller.signal);
      if (controller.signal.aborted) return;
      if (!body.pin?.item_id || !body.pin?.revision_id || !body.pin?.body_hash || !body.pin?.review_hash ||
          typeof body.pin.capture_epoch !== 'string' || !body.source) throw new Error('INVALID_PREFLIGHT');
      setPreview(body); setTitle(prefillTitle(body.source.title || ''));
    } catch { if (!controller.signal.aborted) setError('无法准备目标：来源、权限或服务暂不可用。尚未创建目标。'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  if (!preview) return <div className={styles.panel}>
    <button className={styles.button} onClick={prepare} disabled={disabled || busy}>{busy ? '正在准备…' : '准备目标'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
  return <form className={styles.panel} onSubmit={event => {
    event.preventDefault();
    if (disabled || busy || !validTitle || !validQuote) return;
    onConfirm({ operation: 'confirm', knowledge_id: item.source_id, review_id: item.id, confirmed: true,
      pin: preview.pin, goal: { text: title, column, clientColumnIntent: column }, ...(quote === '' ? {} : { selected_quote: quote }) }, preview.source);
  }}>
    <GoalSource source={preview.source} pin={preview.pin} />
    <label>目标标题<input ref={titleRef} className={styles.control} value={title} maxLength={500} disabled={disabled} onChange={event => setTitle(event.target.value)} required /></label>
    <small>{title.length}/500（部分表情占 2 个字符）。建议标题过长时会缩短，你仍可修改。</small>
    {!validTitle && <p role="alert">请输入非空标题，长度不超过 500，且不含无效字符。</p>}
    <label>目标时间范围<select className={styles.control} value={column} disabled={disabled} onChange={event => setColumn(event.target.value)}>{GOAL_HORIZONS.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label>选中的原文引用（可选）<textarea className={styles.control} value={quote} maxLength={4096} disabled={disabled} onChange={event => setQuote(event.target.value)} /></label>
    <small>仅粘贴你明确选中的逐字原文；保留空格和换行。留空也可确认。</small>
    {!validQuote && <p role="alert">引用长度不超过 4096，且不含无效字符。</p>}
    <p>点击后创建目标并保存本次确认记录；之后可到目标看板继续安排。</p>
    <button className={styles.button} type="submit" disabled={disabled || busy || !validTitle || !validQuote}>确认创建目标</button>
  </form>;
}
