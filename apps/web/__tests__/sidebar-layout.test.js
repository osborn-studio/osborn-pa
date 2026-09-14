import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFERENCE, layoutForWidth, parsePreference, dragPreference, keyboardPreference,
} from '../components/shell/sidebar-layout.js';

describe('ResizableShell container policy', () => {
  it.each([
    [320, 'mobile', 0], [390, 'mobile', 0], [700, 'mobile', 0],
    [701, 'icon', 56], [768, 'icon', 56], [863, 'icon', 56],
    [864, 'expanded', 144], [1024, 'expanded', 160], [1440, 'expanded', 160],
  ])('uses container %s, mode %s, width %s', (container, mode, width) => {
    expect(layoutForWidth(container, DEFAULT_PREFERENCE)).toMatchObject({ mode, width });
  });

  it('preserves both preferences through automatic collapse and temporary caps', () => {
    const expanded = { collapsed: false, expandedWidth: 232 };
    const collapsed = { ...expanded, collapsed: true };
    for (const w of [0, 700, 701, 863, 864, 900, 1440]) {
      const layout = layoutForWidth(w, expanded);
      if (w >= 864) expect(w - layout.width).toBeGreaterThanOrEqual(720);
      expect(layoutForWidth(w, collapsed).width).toBe(w <= 700 ? 0 : 56);
    }
    expect(layoutForWidth(1440, expanded).width).toBe(232);
    expect(expanded).toEqual({ collapsed: false, expandedWidth: 232 });
  });

  it('keeps the desktop content budget across every expanded width and container cap', () => {
    for (let container = 864; container <= 1024; container += 0.5) {
      for (const expandedWidth of [144, 160, 208, 240]) {
        const preference = Object.freeze({ collapsed: false, expandedWidth });
        const layout = layoutForWidth(container, preference);
        expect(layout.width).toBeGreaterThanOrEqual(144);
        expect(layout.width).toBeLessThanOrEqual(Math.min(240, container - 720));
        expect(container - layout.width).toBeGreaterThanOrEqual(720);
      }
    }
  });

  it('handles fractional boundaries and unknown measurements conservatively', () => {
    expect(layoutForWidth(700.5, DEFAULT_PREFERENCE).mode).toBe('icon');
    expect(layoutForWidth(863.99, DEFAULT_PREFERENCE).mode).toBe('icon');
    expect(layoutForWidth(864.5, { collapsed: false, expandedWidth: 240 }).width).toBe(144.5);
    for (const w of [NaN, Infinity, -1, undefined]) {
      expect(layoutForWidth(w, DEFAULT_PREFERENCE).mode).toBe('mobile');
    }
  });
});

describe('account-neutral preference parsing', () => {
  it.each([null, '', '{', 'null', '[]', '42', '{}',
    '{"collapsed":"false","expandedWidth":160}',
    '{"collapsed":false,"expandedWidth":"200"}',
    '{"collapsed":false,"expandedWidth":1e999}',
  ])('falls back safely for %s', raw => {
    expect(parsePreference(raw)).toEqual(DEFAULT_PREFERENCE);
  });

  it('bounds stored widths and strips unrelated properties', () => {
    expect(parsePreference('{"collapsed":true,"expandedWidth":999,"account":"ignored"}'))
      .toEqual({ collapsed: true, expandedWidth: 240 });
    expect(parsePreference('{"collapsed":false,"expandedWidth":-50}').expandedWidth).toBe(144);
  });
});

describe('user resizing intent', () => {
  it('returns the same preference for keyboard no-ops so callers do not persist', () => {
    const collapsed = Object.freeze({ collapsed: true, expandedWidth: 232 });
    expect(keyboardPreference('Home', 1024, collapsed)).toBe(collapsed);
    expect(keyboardPreference('ArrowLeft', 1024, collapsed)).toBe(collapsed);
    expect(keyboardPreference('Reset', 1024, DEFAULT_PREFERENCE)).toBe(DEFAULT_PREFERENCE);
    const max = Object.freeze({ collapsed: false, expandedWidth: 240 });
    expect(keyboardPreference('ArrowRight', 1024, max)).toBe(max);
    expect(keyboardPreference('End', 1024, max)).toBe(max);
  });

  it('preserves a temporarily capped preference on Right but End explicitly persists the cap', () => {
    const start = Object.freeze({ collapsed: false, expandedWidth: 232 });
    for (const container of [864, 900, 952]) {
      expect(keyboardPreference('ArrowRight', container, start)).toBe(start);
      expect(layoutForWidth(1024, start).width).toBe(232);
    }
    expect(keyboardPreference('End', 864, start)).toEqual({ collapsed: false, expandedWidth: 144 });
  });

  it('collapsing retains expanded preference, dragging expands within the container cap', () => {
    const start = { collapsed: false, expandedWidth: 224 };
    expect(dragPreference(50, 1024, start)).toEqual({ ...start, collapsed: true });
    expect(dragPreference(120, 1024, start).expandedWidth).toBe(144);
    expect(dragPreference(500, 880, start).expandedWidth).toBe(160);
    expect(dragPreference(200, 863, start)).toBe(start);
    expect(dragPreference(NaN, 1024, start)).toBe(start);
    expect(dragPreference(Infinity, 1024, start)).toBe(start);
  });

  it('snaps the unavailable width gap without replacing the expanded preference on collapse', () => {
    const start = Object.freeze({ collapsed: true, expandedWidth: 232 });
    expect(dragPreference(100, 1024, start)).toEqual(start);
    expect(dragPreference(100.01, 1024, start)).toEqual({ collapsed: false, expandedWidth: 144 });
    expect(dragPreference(-500, 864, start)).toEqual(start);
    expect(dragPreference(232, 864, start)).toEqual({ collapsed: false, expandedWidth: 144 });
  });

  it('implements keyboard steps, collapse/restore, cap and reset without losing preferences', () => {
    const start = { collapsed: false, expandedWidth: 200 };
    expect(keyboardPreference('ArrowLeft', 1024, start).expandedWidth).toBe(192);
    expect(keyboardPreference('ArrowRight', 1024, start).expandedWidth).toBe(208);
    const collapsed = keyboardPreference('Home', 1024, start);
    expect(collapsed).toEqual({ ...start, collapsed: true });
    expect(keyboardPreference('Enter', 1024, collapsed)).toEqual(start);
    expect(keyboardPreference('ArrowRight', 1024, collapsed).expandedWidth).toBe(144);
    expect(keyboardPreference('ArrowLeft', 864, start).collapsed).toBe(true);
    expect(keyboardPreference('ArrowLeft', 1024, collapsed)).toEqual(collapsed);
    expect(keyboardPreference('ArrowRight', 1440, { collapsed: false, expandedWidth: 240 }).expandedWidth).toBe(240);
    expect(keyboardPreference('End', 900, start).expandedWidth).toBe(180);
    expect(keyboardPreference('Reset', 864, start)).toEqual(DEFAULT_PREFERENCE);
    expect(keyboardPreference('End', 863, start)).toBe(start);
    expect(keyboardPreference('Tab', 1024, start)).toBeNull();
  });
});
