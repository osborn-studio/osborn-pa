import "./globals.css";
import { knowledgeSourceSettingsEnabled } from "./api/lib/knowledge/source-policy-rollout.js";
import { isOwnerUser } from "./api/lib/auth/owner-integration.js";
import { knowledgeReaderEnabled } from "./api/lib/knowledge/reader-rollout.js";
import { Suspense } from "react";
import AppShell from "../components/shell/AppShell";
import { getServerSupabase } from "../lib/supabase/server";
import { paShellEnabled } from "../lib/shell/rollout";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import VoiceCommandFAB from "../components/VoiceCommandFAB";
import BottomNav from "../components/BottomNav";
import OsbornMoneyEntry from "../components/OsbornMoneyEntry";
import SwRegister from "../components/SwRegister";
import SyncStatus from "../components/SyncStatus";
import OutboxReplay from "../components/OutboxReplay";
import LocalScopeBoot from "../components/LocalScopeBoot";

export const metadata = {
  title: 'OSBORN PA',
  description: '个人 AI 助理 — 目标管理 · 日程安排 · 知识库',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'OSBORN PA',
  },
  other: {
    'mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-title': 'OSBORN PA',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }) {
  const locale = await getLocale();
  const messages = await getMessages();
  let shellEnabled = false;
  let shellIdentity;
  if (process.env.PA_SHELL_V3) {
    try {
      const { data, error } = await (await getServerSupabase()).auth.getUser();
      shellEnabled = paShellEnabled(error ? undefined : data?.user?.id);
      // Opaque comparison baseline only: the server boolean remains authoritative.
      if (shellEnabled) shellIdentity = data.user.id;
    } catch {
      // Unconfigured auth, expired cookies and network failures retain the old layout.
      shellEnabled = false;
    }
  }
  // Server-decided navigation capabilities (booleans only). knowledgeReaderEnabled is async and honours
  // the knowledge_reader grant when KNOWLEDGE_READER_V2 is unset; 今日阅读 follows /api/brain-reading,
  // which admits only the owner.
  let capabilities;
  if (shellEnabled) {
    let readerEnabled = false;
    try { readerEnabled = (await knowledgeReaderEnabled(shellIdentity)) === true; } catch { readerEnabled = false; }
    capabilities = {
      'knowledge-source-settings': knowledgeSourceSettingsEnabled(shellIdentity),
      'llm-settings': isOwnerUser(shellIdentity),
      'knowledge-reader-v2': readerEnabled,
      'brain-reading': isOwnerUser(shellIdentity),
    };
  }
  const controls = <><OsbornMoneyEntry /><BottomNav /><VoiceCommandFAB /><SyncStatus /></>;
  const legacy = <>{children}{controls}</>;
  return (
    <html lang={locale}>
      <head>
        <link href="https://api.fontshare.com/v2/css?f[]=satoshi@500,700&display=swap" rel="stylesheet" />
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Noto+Sans+SC:wght@400;500;700&display=swap" rel="stylesheet" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="theme-color" content="#0a1628" />
      </head>
      <body style={{ margin: 0, padding: 0 }}>
        <NextIntlClientProvider locale={locale} messages={messages}>
          {shellEnabled ? (
            <Suspense fallback={legacy}>
              <AppShell enabled={shellEnabled} serverIdentity={shellIdentity} capabilities={capabilities} controls={controls}>{children}</AppShell>
            </Suspense>
          ) : legacy}
          <SwRegister />
          <LocalScopeBoot />
          <OutboxReplay />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
