"use client";
import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

function sourceUrl(value, base, vaultImages) {
  if (typeof value !== "string" || !value.trim()) return null;
  if (vaultImages && value.startsWith('_attachments/')) {
    const parts = value.split('/');
    if (parts.some(part => part === '..' || part === '.' || /[%\\?#]/.test(part))) return null;
    return `/api/vault-image?path=${encodeURIComponent(value)}`;
  }
  if (/^#[a-zA-Z0-9_-]+$/.test(value)) return value;
  try {
    const url = new URL(value, base || undefined);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// Until the private asset pipeline supplies archived images, fetching an
// external image is an explicit reader action. Reading never auto-pings its host.
function SourceImage({ src, alt = "原文图片" }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!src) return <span>[{alt}]</span>;
  if (!loaded)
    return (
      <button type="button" onClick={() => setLoaded(true)}>
        显示图片：{alt}
      </button>
    );
  if (failed)
    return (
      <a href={src} target="_blank" rel="noopener noreferrer">
        图片暂不可用 · 查看原图：{alt}
      </a>
    );
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      style={{ maxWidth: "100%", height: "auto" }}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export default function ReaderDocument({ text, source, vaultImages = false }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      // No rehype-raw or dangerouslySetInnerHTML: raw HTML stays escaped text.
      urlTransform={(value) => sourceUrl(value, source, vaultImages) || ""}
      components={{
        // Also used outside reader.module.css by the retained legacy panel.
        pre: ({ children }) => <pre style={{ maxWidth: '100%', overflowX: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</pre>,
        h1: ({ children }) => <h3>{children}</h3>,
        h2: ({ children }) => <h4>{children}</h4>,
        h3: ({ children }) => <h5>{children}</h5>,
        h4: ({ children }) => <h6>{children}</h6>,
        a: ({ href, children }) =>
          href ? (
            <a
              href={href}
              target={href.startsWith("#") ? undefined : "_blank"}
              rel="noopener noreferrer"
            >
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        img: ({ src, alt }) => (
          <SourceImage src={src?.startsWith("#") ? null : src} alt={alt} />
        ),
        table: ({ children }) => (
          <div
            role="region"
            aria-label="文章表格"
            tabIndex={0}
            style={{ overflowX: "auto", maxWidth: "100%" }}
          >
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  );
}
