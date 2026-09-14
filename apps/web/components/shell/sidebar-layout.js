// Layout preferences only: never store account identifiers or business content here.
export const PREFERENCE_KEY = 'osborn.layout.resizable-shell.v1';
export const DEFAULT_PREFERENCE = Object.freeze({ collapsed: false, expandedWidth: 160 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function parsePreference(raw) {
  try {
    const value = JSON.parse(raw);
    if (typeof value?.collapsed !== 'boolean' || !Number.isFinite(value?.expandedWidth)) {
      return DEFAULT_PREFERENCE;
    }
    return { collapsed: value.collapsed, expandedWidth: clamp(value.expandedWidth, 144, 240) };
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

export function layoutForWidth(containerWidth, preference) {
  const w = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  if (w <= 700) return { mode: 'mobile', width: 0, max: 56, resizable: false };
  if (w < 864) return { mode: 'icon', width: 56, max: 56, resizable: false };
  const max = Math.min(240, w - 720);
  return {
    mode: preference.collapsed ? 'icon' : 'expanded',
    width: preference.collapsed ? 56 : clamp(preference.expandedWidth, 144, max),
    max,
    resizable: true,
  };
}

export function dragPreference(width, containerWidth, start) {
  const layout = layoutForWidth(containerWidth, start);
  if (!layout.resizable || !Number.isFinite(width)) return start;
  // The gap between the 56px icon rail and 144px minimum snaps at its midpoint.
  if (width <= 100) return { ...start, collapsed: true };
  return { collapsed: false, expandedWidth: clamp(width, 144, layout.max) };
}

export function keyboardPreference(key, containerWidth, preference) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', 'Reset'].includes(key)) return null;
  const layout = layoutForWidth(containerWidth, preference);
  if (!layout.resizable) return preference;
  let next;
  switch (key) {
    case 'Home': next = { ...preference, collapsed: true }; break;
    case 'End': next = { collapsed: false, expandedWidth: layout.max }; break;
    case 'Enter': next = { ...preference, collapsed: !preference.collapsed }; break;
    // Keep the default intent at 160; layoutForWidth applies the current container cap.
    case 'Reset': next = { ...DEFAULT_PREFERENCE }; break;
    case 'ArrowLeft':
      next = layout.width <= 144
        ? { ...preference, collapsed: true }
        : { collapsed: false, expandedWidth: Math.max(144, layout.width - 8) };
      break;
    case 'ArrowRight':
      // A temporary cap is not new user intent. End still explicitly chooses that cap.
      if (!preference.collapsed && layout.width >= layout.max) return preference;
      next = { collapsed: false, expandedWidth: Math.min(layout.max, Math.max(144, layout.width + 8)) };
      break;
    default: return null;
  }
  return next.collapsed === preference.collapsed && next.expandedWidth === preference.expandedWidth
    ? preference : next;
}
