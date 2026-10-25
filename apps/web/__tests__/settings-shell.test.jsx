// Shared settings shell components (design 2026-10-18 §4). Rendered the way a Server Component
// renders them: static markup, no client hooks, no imports from 'use client' modules.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SettingsShell, SettingsPageHeader, SettingsGroup, SettingsRow } from '../components/settings/shell/index.jsx';
import { SETTINGS_ICONS } from '../components/settings/shell/icons.jsx';

const html = node => renderToStaticMarkup(node);
const shellDir = fileURLToPath(new URL('../components/settings/shell/', import.meta.url));

describe('settings shell components', () => {
  it('shell modules carry no client directive and import no client module (usable from server and client pages)', () => {
    for (const file of readdirSync(shellDir)) {
      const source = readFileSync(`${shellDir}${file}`, 'utf8');
      expect(source, file).not.toMatch(/['"]use client['"]/);
      expect(source, file).not.toMatch(/auth-ui|next-intl|supabase|from 'react'.*use[A-Z]/);
    }
  });

  it('SettingsPageHeader: back control fixed to /settings with its aria-label, breadcrumb, h1 and optional right slot', () => {
    const out = html(<SettingsPageHeader title="大语言模型" group="知识与模型" hubLabel="设置" backLabel="返回设置" right={<span data-right>当前版本 3</span>} />);
    expect(out).toMatch(/<a [^>]*href="\/settings"[^>]*aria-label="返回设置"|<a [^>]*aria-label="返回设置"[^>]*href="\/settings"/);
    expect(out).toContain('<svg'); // inline chevron, decorative
    expect(out).toMatch(/aria-hidden="true"/);
    expect(out).toContain('设置 › 知识与模型');
    expect(out).toMatch(/<h1[^>]*>大语言模型<\/h1>/);
    expect(out).toContain('<span data-right="true">当前版本 3</span>');
    // The back target never follows history or a referrer: it is a plain link to the hub.
    expect(out).not.toMatch(/history|referrer|onclick/i);
  });

  it('SettingsPageHeader without a right slot renders no empty slot container', () => {
    const out = html(<SettingsPageHeader title="渠道绑定" group="连接" hubLabel="设置" backLabel="返回设置" />);
    expect(out).not.toContain('pa-settings-head-right');
    expect(out).toContain('设置 › 连接');
  });

  it('SettingsGroup: heading with optional hint, an id anchor and one list card for its rows', () => {
    const out = html(
      <SettingsGroup id="group-knowledge" title="知识与模型" hint="仅所有者可见">
        <SettingsRow href="/settings/llm" icon="llm" title="大语言模型" hint="供应商、模型与任务分配" accent />
        <SettingsRow href="/settings/sources" icon="sources" title="来源授权与费用" hint="预算" />
      </SettingsGroup>,
    );
    expect(out).toMatch(/<section[^>]*id="group-knowledge"/);
    expect(out).toMatch(/<h2[^>]*>知识与模型/);
    expect(out).toContain('仅所有者可见');
    expect((out.match(/class="pa-settings-list"/g) || []).length).toBe(1);
    expect((out.match(/class="pa-settings-row(?: pa-settings-row--accent)?"/g) || []).length).toBe(2);
  });

  it('SettingsRow: the whole row is one <a> with a decorative icon, title, hint and chevron', () => {
    const out = html(<SettingsRow href="/settings/account#profile" icon="profile" title="个人资料与语言" hint="显示名称、时区" />);
    expect(out).toMatch(/^<a [^>]*href="\/settings\/account#profile"/);
    expect((out.match(/<a /g) || []).length).toBe(1);
    expect((out.match(/<svg[^>]*aria-hidden="true"/g) || []).length).toBe(2); // icon + chevron
    expect(out).toContain('个人资料与语言');
    expect(out).toContain('显示名称、时区');
    expect(out).not.toMatch(/javascript:/);
  });

  it('SettingsRow renders an optional badge and accent styling as text/classes only', () => {
    const out = html(<SettingsRow href="/settings/llm" icon="llm" title="大语言模型" hint="h" badge="仅所有者可见" accent />);
    expect(out).toContain('仅所有者可见');
    expect(out).toMatch(/class="pa-settings-row pa-settings-row--accent"/);
  });

  it('SettingsShell: full-height page background with a centered, width-capped column', () => {
    const out = html(<SettingsShell><p>x</p></SettingsShell>);
    expect(out).toContain('class="pa-settings-shell"');
    expect(out).toMatch(/max-width:480px/);
    expect(html(<SettingsShell maxWidth={1040}><p>x</p></SettingsShell>)).toMatch(/max-width:1040px/);
  });

  it('ships an icon for every directory row key', () => {
    for (const key of ['profile', 'security', 'channels', 'clipper', 'agents', 'llm', 'sources']) expect(SETTINGS_ICONS[key], key).toBeTruthy();
    for (const icon of Object.values(SETTINGS_ICONS)) {
      const out = html(icon());
      expect(out).toMatch(/^<svg[^>]*aria-hidden="true"/);
      expect(out).not.toMatch(/<script|on[a-z]+=/i);
    }
  });
});
