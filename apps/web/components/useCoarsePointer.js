'use client';
// components/useCoarsePointer.js — 触屏主设备检测（2026-08-15 手机端日程修复）。
//
// 与 BottomNav 同一哲学：不做 SSR 不一致的 JS 视口探测。初始值恒为
// false（与服务器渲染、客户端首帧一致，无 hydration 漂移），mount 后按
// matchMedia 结果切换。桌面（鼠标优先）保持原有拖拽交互；触屏手机切换
// 为点击编辑 + 更大触控目标。

import { useEffect, useState } from "react";

export default function useCoarsePointer() {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    const apply = () => setCoarse(mq.matches);
    apply();
    if (mq.addEventListener) {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    return undefined;
  }, []);
  return coarse;
}
