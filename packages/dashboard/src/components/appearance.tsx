import { ScriptOnce } from '@tanstack/react-router';
import { useLayoutEffect, useSyncExternalStore } from 'react';

import {
  appearanceScript,
  chooseAppearance,
  DEFAULT_APPEARANCE,
  isChoiceUnkept,
  onAppearanceChosen,
  readAppearance,
  watchAppearance,
} from '../lib/appearance.ts';
import type { Appearance, AppearanceHost } from '../lib/appearance.ts';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';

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

const OPTIONS: readonly { label: string; value: Appearance }[] = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

// Calls `listener` after a choice on this page or in another tab.
const subscribeToChoice = (listener: () => void) => {
  const stopChosen = onAppearanceChosen(listener);
  const stopStored = browserAppearance.onStoredChange(listener);
  return () => {
    stopChosen();
    stopStored();
  };
};

// More's row for this device's appearance. The server cannot know the stored
// choice, so it renders System and the client shows the real one once it
// hydrates. While the choice in force is one storage refused, the row says it
// holds for this page only.
export function AppearanceSetting() {
  const choice = useSyncExternalStore(subscribeToChoice, readAppearance, () => DEFAULT_APPEARANCE);
  const unkept = useSyncExternalStore(subscribeToChoice, isChoiceUnkept, () => false);
  return (
    <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-3 py-1 pr-2 pl-4">
      <span className="flex flex-col py-1">
        <span className="font-semibold">Appearance</span>
        {unkept && (
          <span className="text-sm text-muted-foreground">
            This page only: the browser refused to save it
          </span>
        )}
      </span>
      <ExclusiveChoice
        label="Appearance"
        onChange={chooseAppearance}
        options={OPTIONS}
        value={choice}
      />
    </div>
  );
}
