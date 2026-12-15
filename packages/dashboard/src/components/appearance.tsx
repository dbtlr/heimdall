import { ScriptOnce } from '@tanstack/react-router';
import { useLayoutEffect } from 'react';

import { appearanceScript, watchAppearance } from '../lib/appearance.ts';
import type { AppearanceHost } from '../lib/appearance.ts';

// The device's color scheme and this origin's storage writes from other tabs.
const browserAppearance: AppearanceHost = {
  onDeviceSchemeChange: (listener) => {
    const query = globalThis.matchMedia('(prefers-color-scheme: light)');
    query.addEventListener('change', listener);
    return () => {
      query.removeEventListener('change', listener);
    };
  },
  onStoredChange: (listener) => {
    globalThis.addEventListener('storage', listener);
    return () => {
      globalThis.removeEventListener('storage', listener);
    };
  },
};

// The inline script that sets the theme before the body paints. The server
// sends it once and it removes itself, so hydration never sees it.
export function AppearanceScript() {
  return <ScriptOnce>{appearanceScript}</ScriptOnce>;
}

// Keeps the theme current after hydration. A layout effect, so a root that
// React renders again on the client is fixed before it paints.
export function AppearanceWatcher() {
  useLayoutEffect(() => watchAppearance(browserAppearance), []);
  return null;
}
