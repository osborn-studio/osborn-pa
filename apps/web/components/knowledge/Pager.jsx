'use client';
import { I } from './icons';
import { S } from './styles';

// ── Pagination — 2026-05-16 added First/Last buttons (design doc 25) ──
export default function Pager({ page, pages, setPage }) {
  return (
    <div style={S.pager}>
      <button aria-label="首页" title="首页" style={{ ...S.pgBtn, opacity: page <= 1 ? .3 : 1 }} disabled={page <= 1} onClick={() => setPage(1)}><I.First /></button>
      <button aria-label="上一页" title="上一页" style={{ ...S.pgBtn, opacity: page <= 1 ? .3 : 1 }} disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p-1))}><I.Left /></button>
      <span style={S.pgInfo}>{page}/{pages}</span>
      <button aria-label="下一页" title="下一页" style={{ ...S.pgBtn, opacity: page >= pages ? .3 : 1 }} disabled={page >= pages} onClick={() => setPage(p => Math.min(pages, p+1))}><I.Right /></button>
      <button aria-label="末页" title="末页" style={{ ...S.pgBtn, opacity: page >= pages ? .3 : 1 }} disabled={page >= pages} onClick={() => setPage(pages)}><I.Last /></button>
    </div>
  );
}
