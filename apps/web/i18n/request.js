// i18n/request.js — next-intl config, cookie-based locale (no URL
// routing: the app lives behind a login and its URLs are load-bearing —
// PWA start_url, iCal subscriptions, clipper deep links — so locale
// travels in the NEXT_LOCALE cookie instead of the path).
// Blueprint v2 §13 / PR8.

import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";

export const SUPPORTED_LOCALES = ["zh-CN", "en"];
export const DEFAULT_LOCALE = "zh-CN";

export default getRequestConfig(async () => {
  let locale = DEFAULT_LOCALE;
  try {
    const jar = await cookies();
    const wanted = jar.get("NEXT_LOCALE")?.value;
    if (wanted && SUPPORTED_LOCALES.includes(wanted)) locale = wanted;
  } catch {
    // Outside a request context (build-time prerender) → default.
  }
  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
