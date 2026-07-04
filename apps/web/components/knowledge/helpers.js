export const TOKEN = process.env.NEXT_PUBLIC_INBOX_TOKEN;
export const hdrs = TOKEN ? { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` } : {};

// ── YouTube ──
export function ytId(url) {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

// ── Markdown → HTML (enhanced for article formatting) ──
export function md2html(text) {
  if (!text) return '';
  return text
    // Code blocks — horizontal scroll within block, never overflow page
    .replace(/```([\s\S]*?)```/g, (_, c) => {
      let code = c.replace(/^[a-z]*\n/, '').replace(/</g,'&lt;');
      // Fix non-breaking spaces → regular spaces
      code = code.replace(/\u00a0/g, ' ');
      // Fix: if box-drawing chars all on one line, insert line breaks
      if (code.indexOf('\n') === -1 && code.length > 80) {
        // Insert \n before each box-drawing char that follows non-box text
        code = code.replace(/([\u2502\u2514\u251c\u2500\u2534\u252c\u2524\u251d])/g, '\n$1').replace(/^\n/, '');
      }
      return `<pre style="background:rgba(255,255,255,0.04);padding:14px;border-radius:8px;overflow-x:auto;font-size:12px;line-height:1.6;margin:16px 0;border:1px solid rgba(255,255,255,0.06);white-space:pre-wrap;word-wrap:break-word;max-width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace">${code}</pre>`;
    })
    // Inline code
    .replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.06);padding:2px 6px;border-radius:4px;font-size:12px">$1</code>')
    // Headings
    .replace(/^#### (.+)$/gm, '<h5 style="margin:18px 0 8px;font-size:13px;color:var(--text);font-weight:600">$1</h5>')
    .replace(/^### (.+)$/gm, '<h4 style="margin:22px 0 8px;font-size:14px;color:var(--text);font-weight:600">$1</h4>')
    .replace(/^## (.+)$/gm, '<h3 style="margin:28px 0 10px;font-size:16px;color:var(--text);font-weight:700;border-bottom:1px solid rgba(255,255,255,0.06);padding-bottom:6px">$1</h3>')
    .replace(/^# (.+)$/gm, '<h2 style="margin:32px 0 12px;font-size:19px;color:var(--text);font-weight:700">$1</h2>')
    // Horizontal rule
    .replace(/^---$/gm, '<hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:24px 0"/>')
    // Blockquote
    .replace(/^> (.+)$/gm, '<blockquote style="border-left:3px solid rgba(78,205,196,0.4);margin:12px 0;padding:8px 14px;color:rgba(232,230,225,0.6);font-style:italic">$1</blockquote>')
    // Images — rewrite _attachments/ paths to proxy API, keep external URLs as-is
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
      const imgSrc = src.startsWith('_attachments/') ? `/api/vault-image?path=${encodeURIComponent(src)}` : src;
      return `<img src="${imgSrc}" alt="${alt}" style="max-width:100%;border-radius:8px;margin:8px 0;display:block;box-shadow:0 2px 8px rgba(0,0,0,0.3)" loading="lazy" onerror="this.style.display='none'"/>`;
    })
    // Links
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:underline">$1</a>')
    // Bold + italic
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    // Ordered list
    .replace(/^\d+\. (.+)$/gm, '<li style="margin:4px 0;margin-left:20px;list-style:decimal;line-height:1.7">$1</li>')
    // Unordered list
    .replace(/^[*-] (.+)$/gm, '<li style="margin:4px 0;margin-left:20px;list-style:disc;line-height:1.7">$1</li>')
    // Table (basic: | col | col |) — wrap in scrollable div
    .replace(/^\|(.+)\|$/gm, (match) => {
      if (match.match(/^\|\s*---/)) return '';
      const cells = match.split('|').filter(c => c.trim());
      return '<div style="overflow-x:auto;max-width:100%"><table style="border-collapse:collapse;width:100%"><tr>' + cells.map(c => `<td style="padding:6px 10px;border-bottom:1px solid rgba(255,255,255,0.06);white-space:nowrap">${c.trim()}</td>`).join('') + '</tr></table></div>';
    })
    // Paragraphs
    .replace(/\n\n+/g, '</p><p style="margin:12px 0;line-height:1.85">')
    .replace(/\n/g, '<br/>');
}

// ── Helpers ──
export const FOLDERS = { '00-inbox':'收件箱','01-goals':'目标','02-diary':'日记','03-projects':'项目','04-people':'人脉','05-knowledge':'知识库','06-habits':'习惯' };
export function fl(f) { return FOLDERS[f] || f; }
export function ago(d) {
  const s = Math.floor((Date.now() - new Date(d)) / 1000);
  if (s < 60) return '刚刚'; if (s < 3600) return `${Math.floor(s/60)}分钟前`;
  if (s < 86400) return `${Math.floor(s/3600)}小时前`; if (s < 604800) return `${Math.floor(s/86400)}天前`;
  return new Date(d).toLocaleDateString('zh-CN', { month:'short', day:'numeric' });
}
