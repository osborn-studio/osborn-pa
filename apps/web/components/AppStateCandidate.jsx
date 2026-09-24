'use client';
import { useEffect, useRef, useState } from 'react';
import BusinessList from './AppStateBusinessList';
import styles from './AppStateDurable.module.css';

// The caller supplies this epoch's capability, not a mutable principal lookup.
export default function AppStateCandidate({ value, isCurrent, label = '当前页面未确认候选' }) {
  const [copyStatus, setCopyStatus] = useState('');
  const mounted = useRef(false), serial = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; serial.current++; }; }, []);
  useEffect(() => { serial.current++; setCopyStatus(''); }, [value]);
  if (!isCurrent()) return null;
  const copy = async () => {
    if (!mounted.current || !isCurrent()) return;
    const attempt = ++serial.current;
    let message;
    try {
      await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
      message = '已复制此候选';
    } catch { message = '复制失败，候选仍在此页，请允许剪贴板访问后再次复制。'; }
    if (mounted.current && isCurrent() && attempt === serial.current) setCopyStatus(message);
  };
  return <section className={styles.candidate} aria-label={label}>
    <h4>{label}</h4><BusinessList value={value} />
    <button type="button" onClick={copy}>复制此候选</button>
    {copyStatus && <p role="status">{copyStatus}</p>}
  </section>;
}
