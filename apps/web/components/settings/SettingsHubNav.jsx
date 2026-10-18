'use client';
// components/settings/SettingsHubNav.jsx — desktop anchor nav of the /settings hub (design 2026-10-18
// §3): one link per rendered group, the current group highlighted. Hidden below 900px by
// globals.css (.pa-settings-hub-nav); the group list itself comes from the server page.
import { useEffect, useState } from 'react';

export default function SettingsHubNav({ items, label }) {
  const [current, setCurrent] = useState(items[0]?.id);
  const ids = items.map(item => item.id).join(',');
  useEffect(() => {
    const sync = () => {
      const id = window.location.hash.slice(1);
      if (ids.split(',').includes(id)) setCurrent(id);
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [ids]);
  return (
    <nav className="pa-settings-hub-nav" aria-label={label}>
      {items.map(item => (
        <a key={item.id} href={`#${item.id}`} aria-current={current === item.id ? 'true' : undefined} onClick={() => setCurrent(item.id)}>
          {item.label}
        </a>
      ))}
    </nav>
  );
}
