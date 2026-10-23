// app/settings/agents/page.js — personal agent-gateway tokens (agent gateway spec §5, package G-a).
//
// Same structure as /settings/clipper: session only, no token read from the environment. Credentials are
// personal `api_tokens` of kind `agent` (scopes + expiry): the database keeps only the hash, the plaintext is
// shown once in the response that issued it, and later visits list metadata with a 吊销 button
// (components/settings/AgentTokens.jsx, which talks to /api/settings/clipper-tokens?kind=agent).

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import AgentTokens from "../../../components/settings/AgentTokens.jsx";
import { SettingsShell, SettingsPageHeader } from "../../../components/settings/shell/index.jsx";
import { resolveAuthorizedUser } from "../../api/lib/auth/resolve-user.js";

export const dynamic = "force-dynamic";

export default async function AgentSettingsPage() {
  // Session only: no legacy bearer and no personal token may stand in for the signed-in user here.
  const identity = await resolveAuthorizedUser(undefined, { integrationToken: null, checkSession: true });
  if (identity.source !== "session" || !identity.userId) redirect("/login");
  const appUrl = (process.env.APP_URL || "").replace(/\/$/, "");
  const t = await getTranslations("settings");
  const principal = identity.userId.toLowerCase();

  return (
    <SettingsShell maxWidth={640}>
      <SettingsPageHeader title={t("rowAgents")} group={t("groupConnect")} hubLabel={t("hubTitle")} backLabel={t("backToSettings")} />
      <main style={{ minWidth: 0 }}>
        <section aria-labelledby="agent-tokens-h">
          <h2 id="agent-tokens-h" style={{ margin: "0 0 8px", fontSize: 17 }}>Agent 令牌</h2>
          <p style={{ margin: "0 0 16px", color: "var(--text-muted)", fontSize: 13 }}>
            给 Claude Code、Codex 等 Agent 一个个人令牌，它们就能用你授权的那部分能力（读知识库、保存内容、管理目标与日程）。令牌有权限范围和有效期，可随时吊销；请勿分享，也不要写进代码仓库。
          </p>
          <AgentTokens principal={principal} appUrl={appUrl} />
        </section>
      </main>
    </SettingsShell>
  );
}
