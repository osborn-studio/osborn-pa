// app/settings/clipper/page.js — bookmarklet installer (session-gated).
//
// Replaces the former static /clipper-install.html, which embedded the
// capture token in a publicly served file. This page sits behind the
// Supabase-auth middleware and renders the CURRENT capture token from the
// server environment at request time, so rotating INBOX_TOKEN immediately
// rotates the bookmarklet built here. The token is a low-privilege,
// revocable capture credential: it can only submit to canonical ingest.

export const dynamic = "force-dynamic";

function buildBookmarklet(appUrl, token) {
  return (
    "javascript:(function(){window.__OSBORN_TOKEN__='" +
    token +
    "';var s=document.createElement('script');s.src='" +
    appUrl +
    "/clipper.js?'+Date.now();document.documentElement.appendChild(s);})();"
  );
}

export default function ClipperSetupPage() {
  const token = process.env.INBOX_TOKEN || "";
  const appUrl = (process.env.APP_URL || "https://humaner.me").replace(/\/$/, "");
  const bookmarklet = token ? buildBookmarklet(appUrl, token) : "";

  return (
    <main style={{ maxWidth: 640, margin: "40px auto", padding: "0 20px", fontFamily: "system-ui" }}>
      <h1 style={{ fontSize: 22 }}>网页剪藏书签（Clipper）</h1>
      {token ? (
        <>
          <p>把下面的链接拖到书签栏，或复制后新建书签。旧书签在 token 轮换后会失效，需要用这里的新链接替换。</p>
          <p>
            <a href={bookmarklet} style={{ display: "inline-block", padding: "10px 16px", background: "#2c3e50", color: "#fff", borderRadius: 8, textDecoration: "none" }}>
              📌 保存到 OSBORN PA
            </a>
          </p>
          <details>
            <summary>手动复制书签 URL</summary>
            <textarea readOnly value={bookmarklet} style={{ width: "100%", height: 120, marginTop: 8, fontFamily: "monospace", fontSize: 12 }} />
          </details>
          <p style={{ color: "#666", fontSize: 13 }}>
            书签内嵌的是仅限捕获的低权限凭据（可随时轮换撤销）。请勿分享此页面或书签 URL。
          </p>
        </>
      ) : (
        <p>服务端未配置捕获凭据（INBOX_TOKEN），请先在部署环境中设置。</p>
      )}
    </main>
  );
}
