import "./globals.css";
import VoiceCommandFAB from "../components/VoiceCommandFAB";
import SwRegister from "../components/SwRegister";
import SyncStatus from "../components/SyncStatus";
import OutboxReplay from "../components/OutboxReplay";
import PowerSyncBoot from "../components/PowerSyncBoot";

export const metadata = {
  title: 'OSBORN PA',
  description: '个人 AI 助理 — 目标管理 · 日程安排 · 知识库',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'OSBORN',
  },
  other: {
    'mobile-web-app-capable': 'yes',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <head>
        <link href="https://api.fontshare.com/v2/css?f[]=satoshi@500,700&display=swap" rel="stylesheet" />
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Noto+Sans+SC:wght@400;500;700&display=swap" rel="stylesheet" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="theme-color" content="#0a1628" />
      </head>
      <body style={{ margin: 0, padding: 0 }}>
        {children}
        <VoiceCommandFAB />
        <SyncStatus />
        <SwRegister />
        <OutboxReplay />
        <PowerSyncBoot />
      </body>
    </html>
  );
}
