// app/settings/clipper/page.js — personal clipper credentials (second-user design §3.3, P0-c).
//
// The former page rendered the shared INBOX_TOKEN from the server environment into a bookmarklet.
// Credentials are now personal `api_tokens` of kind `clipper`: the database keeps only the hash, the
// plaintext is shown once in the response that issued it, and later visits list metadata with a
// 吊销 button (components/settings/ClipperTokens.jsx). The page reads no token from the environment.

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import ClipperTokens from "../../../components/settings/ClipperTokens.jsx";
import { SettingsShell, SettingsPageHeader } from "../../../components/settings/shell/index.jsx";
import { resolveAuthorizedUser } from "../../api/lib/auth/resolve-user.js";

export const dynamic = "force-dynamic";

export default async function ClipperSetupPage() {
  // Session only: no legacy bearer may stand in for the signed-in user here.
  const identity = await resolveAuthorizedUser(undefined, { integrationToken: null, checkSession: true });
  if (identity.source !== "session" || !identity.userId) redirect("/login");
  const appUrl = (process.env.APP_URL || "").replace(/\/$/, "");
  const t = await getTranslations("settings");
  const principal = identity.userId.toLowerCase();

  // Unified settings shell and header (hub design 2026-10-18 §2); the credential component is unchanged.
  return (
    <SettingsShell maxWidth={640}>
      <SettingsPageHeader title={t("rowClipper")} group={t("groupConnect")} hubLabel={t("hubTitle")} backLabel={t("backToSettings")} />
      <main style={{ minWidth: 0 }}>
        <section aria-labelledby="clipper-tokens-h">
          <h2 id="clipper-tokens-h" style={{ margin: "0 0 8px", fontSize: 17 }}>剪藏令牌</h2>
          <p style={{ margin: "0 0 16px", color: "var(--text-muted)", fontSize: 13 }}>
            书签和浏览器扩展用这里生成的个人凭据保存网页。凭据只属于当前账号、只能剪藏，可随时吊销；请勿分享书签 URL。
          </p>
          <ClipperTokens principal={principal} appUrl={appUrl} kind="clipper" />
        </section>
        <section aria-labelledby="ima-tokens-h" style={{ marginTop: 28 }}>
          <h2 id="ima-tokens-h" style={{ margin: "0 0 8px", fontSize: 17 }}>IMA 连接器令牌</h2>
          <p style={{ margin: "0 0 16px", color: "var(--text-muted)", fontSize: 13 }}>
            IMA 连接器用它把你的 IMA 知识库文章导入你自己的账号；令牌只能做这一件事。请把它交给运行连接器的机器，不要分享。
          </p>
          <ClipperTokens principal={principal} appUrl={appUrl} kind="ima_connector" />
        </section>
      </main>
    </SettingsShell>
  );
}
