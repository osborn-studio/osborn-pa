// __tests__/i18n-foundation.test.js
// Blueprint v2 PR8 — i18n foundation guards.
//
// 1. Message catalogs stay in lockstep: en and zh-CN expose the exact
//    same key tree, and every {placeholder}/<tag> used in one locale
//    exists in the other (a missing placeholder crashes at render).
// 2. Migrated files carry no hardcoded CJK copy: once a page moves to
//    next-intl it must never regress to inline Chinese strings. The
//    list only ever grows — add each newly migrated file here.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const zh = JSON.parse(readFileSync(join(WEB_ROOT, "messages/zh-CN.json"), "utf-8"));
const en = JSON.parse(readFileSync(join(WEB_ROOT, "messages/en.json"), "utf-8"));

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

function placeholders(msg) {
  return [...String(msg).matchAll(/\{(\w+)\}|<(\w+)>/g)]
    .map((m) => m[1] || m[2])
    .sort();
}

describe("message catalogs", () => {
  const zhFlat = flatten(zh);
  const enFlat = flatten(en);

  it("en and zh-CN have identical key sets", () => {
    expect(Object.keys(enFlat).sort()).toEqual(Object.keys(zhFlat).sort());
  });

  it("placeholders and rich tags match across locales", () => {
    for (const key of Object.keys(zhFlat)) {
      expect({ key, ph: placeholders(enFlat[key]) }).toEqual({ key, ph: placeholders(zhFlat[key]) });
    }
  });

  it("no empty messages", () => {
    for (const [key, v] of Object.entries(zhFlat)) expect(v, key).toBeTruthy();
    for (const [key, v] of Object.entries(enFlat)) expect(v, key).toBeTruthy();
  });
});

// Files already migrated to next-intl. GROW-ONLY — never remove entries.
const MIGRATED = [
  "app/login/page.js",
  "app/register/page.js",
  "app/auth/reset/page.js",
  "app/settings/account/page.js",
  "app/settings/channels/page.js",
  "app/settings/page.js",
  "app/login/LoginForm.jsx",
  "app/register/RegisterForm.jsx",
  "app/register/InviteOnly.jsx",
  "app/auth/set-password/page.js",
  "app/auth/invite-expired/page.js",
  "app/auth/invite-expired/InviteExpired.jsx",
];

// Strings that legitimately stay hardcoded (a language's own native name
// is never translated).
const CJK_ALLOWED = new Set(["中文"]);

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

describe("no hardcoded CJK in migrated files", () => {
  for (const rel of MIGRATED) {
    it(rel, () => {
      let code = stripComments(readFileSync(join(WEB_ROOT, rel), "utf-8"));
      for (const allowed of CJK_ALLOWED) code = code.replaceAll(allowed, "");
      const hits = code.match(/[㐀-鿿豈-﫿]+/g) || [];
      expect(hits).toEqual([]);
    });
  }
});
