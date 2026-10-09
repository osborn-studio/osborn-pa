// app/settings/clipper/page.js — personal clipper credentials (second-user design §3.3, P0-c).
//
// The former page rendered the shared INBOX_TOKEN from the server environment into a bookmarklet.
// Credentials are now personal `api_tokens` of kind `clipper`: the database keeps only the hash, the
// plaintext is shown once in the response that issued it, and later visits list metadata with a
// 吊销 button (components/settings/ClipperTokens.jsx). The page reads no token from the environment.

import { redirect } from "next/navigation";
import ClipperTokens from "../../../components/settings/ClipperTokens.jsx";
import { resolveAuthorizedUser } from "../../api/lib/auth/resolve-user.js";

export const dynamic = "force-dynamic";

export default async function ClipperSetupPage() {
  // Session only: no legacy bearer may stand in for the signed-in user here.
  const identity = await resolveAuthorizedUser(undefined, { integrationToken: null, checkSession: true });
  if (identity.source !== "session" || !identity.userId) redirect("/login");
  const appUrl = (process.env.APP_URL || "").replace(/\/$/, "");

  return (
    <main style={{ maxWidth: 640, margin: "40px auto", padding: "0 20px", fontFamily: "system-ui" }}>
      <h1 style={{ fontSize: 22 }}>网页剪藏凭据（Clipper）</h1>
      <p style={{ color: "#666", fontSize: 13 }}>
        书签和浏览器扩展用这里生成的个人凭据保存网页。凭据只属于当前账号、只能剪藏，可随时吊销；请勿分享书签 URL。
      </p>
      <ClipperTokens principal={identity.userId.toLowerCase()} appUrl={appUrl} />
    </main>
  );
}
