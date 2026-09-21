'use client';
import { useEffect, useRef, useState } from 'react';
import { createGoalIntentStore, postGoalCommand, validateGoalReceipt, goalFailure, sameGoalPayload } from '../../lib/review/goal-intents.js';

export function useGoalIntents(userId, onDone) {
  const [records, setRecords] = useState([]), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [messages, setMessages] = useState({}), [sending, setSending] = useState({});
  const store = useRef(null), lifetime = useRef(null), flights = useRef(new Set());
  const replace = record => setRecords(current => [...current.filter(row => row.payload.review_id !== record.payload.review_id), record]);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    store.current = createGoalIntentStore();
    store.current.list(userId).then(rows => {
      if (controller.signal.aborted) return;
      setRecords(rows); setReady(true);
    }).catch(() => { if (!controller.signal.aborted) setError('无法读取本机确认记录。为避免重复，目标确认已停用；请恢复浏览器存储后重新载入。'); });
    return () => controller.abort();
  }, [userId]);

  async function deliver(record, controller) {
    const id = record.payload.review_id;
    setSending(current => ({ ...current, [id]: true }));
    try {
      // Refresh durable state immediately before sending: an old tab must not
      // knowingly retry archived/replaced evidence. Already-inflight requests
      // are fenced by the server's unique review receipt.
      const current = await store.current.beginAttempt(userId, record);
      if (controller.signal.aborted) return;
      if (!current || current.state !== 'pending' || !sameGoalPayload(current.payload, record.payload)) {
        if (current) replace(current);
        setMessages(messages => ({ ...messages, [id]: '记录已由另一窗口更新；未发送旧确认。请查看当前记录。' }));
        return;
      }
      record = current;
      replace(current);
      const body = await postGoalCommand(record.payload, controller.signal);
      if (controller.signal.aborted) return;
      const receipt = validateGoalReceipt(body, record, userId);
      const acknowledged = await store.current.acknowledge(userId, record, receipt);
      if (controller.signal.aborted) return;
      replace(acknowledged);
      setMessages(current => ({ ...current, [id]: '' }));
      onDone(id);
    } catch (failure) {
      if (!controller.signal.aborted) {
        try {
          const updated = await store.current.recordFailure(userId, record, failure.message || 'UNKNOWN');
          if (!controller.signal.aborted) replace(updated);
        } catch { /* Storage/concurrent change cannot grant permission to archive. */ }
        if (!controller.signal.aborted) setMessages(current => ({ ...current, [id]: goalFailure(failure) }));
      }
    } finally {
      if (!controller.signal.aborted) setSending(current => ({ ...current, [id]: false }));
    }
  }
  async function confirm(payload, source, archivedIntentUuid = null) {
    const id = payload.review_id, controller = lifetime.current;
    if (!ready || controller.signal.aborted || flights.current.has(id)) return;
    flights.current.add(id); setError('');
    setSending(current => ({ ...current, [id]: true }));
    try {
      // UUID and complete request must commit before the first network send.
      const result = await store.current.reserve(userId, { ...payload, intent_uuid: crypto.randomUUID() }, source, archivedIntentUuid);
      if (controller.signal.aborted) return;
      replace(result.record);
      if (result.added) await deliver(result.record, controller);
      else setMessages(current => ({ ...current, [id]: '已有本机确认记录（可能来自另一窗口）；未发送新意图。请检查记录后手动重试。' }));
    } catch {
      if (!controller.signal.aborted) setError('无法持久保存确认记录，未发送确认请求。请恢复浏览器存储后重试。');
    } finally {
      flights.current.delete(id);
      if (!controller.signal.aborted) setSending(current => ({ ...current, [id]: false }));
    }
  }
  async function retry(record) {
    const id = record.payload.review_id, controller = lifetime.current;
    if (controller.signal.aborted || flights.current.has(id) || record.state !== 'pending') return;
    flights.current.add(id);
    try { await deliver(record, controller); } finally { flights.current.delete(id); }
  }
  async function archive(record) {
    const id = record.payload.review_id, controller = lifetime.current;
    if (controller.signal.aborted || flights.current.has(id)) return;
    flights.current.add(id); setSending(current => ({ ...current, [id]: true }));
    try {
      const archived = await store.current.archive(userId, record);
      if (!controller.signal.aborted) { replace(archived); setMessages(current => ({ ...current, [id]: '' })); }
    } catch {
      if (!controller.signal.aborted) setMessages(current => ({ ...current, [id]: '无法归档：记录可能已变化或存储不可用。未准备或发送新目标，请重新载入核实。' }));
    } finally {
      flights.current.delete(id);
      if (!controller.signal.aborted) setSending(current => ({ ...current, [id]: false }));
    }
  }
  return { records, ready, error, messages, sending, confirm, retry, archive };
}
