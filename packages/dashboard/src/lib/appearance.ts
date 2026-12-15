// The dashboard's appearance on this device: System follows the device's color
// scheme, Light forces Daylight, and Dark forces Dusk. The choice lives in this
// browser's storage, so the server never knows it; the root renders Dusk and
// the early script below swaps the class before the body paints.

export type Appearance = 'system' | 'light' | 'dark';

// Where this browser keeps the choice.
export const APPEARANCE_KEY = 'heimdall:appearance';

// Dusk stays the default until More offers the choice (HMD-404).
export const DEFAULT_APPEARANCE: Appearance = 'dark';

// The one resolver, for the early script and the page alike. It reads the
// stored choice, resolves System against the device, and sets exactly one of
// `light` and `dark` on <html>. A missing, unknown or unreadable choice falls
// back. It refers to nothing outside itself, because the early script carries
// its source text.
export function resolveAppearance(key: string, fallback: Appearance): void {
  let appearance = fallback;
  try {
    const stored = localStorage.getItem(key);
    if (stored === 'system' || stored === 'light' || stored === 'dark') {
      appearance = stored;
    }
  } catch {
    // Storage can be denied: keep the fallback.
  }
  let light = appearance === 'light';
  if (appearance === 'system') {
    try {
      light = matchMedia('(prefers-color-scheme: light)').matches;
    } catch {
      light = false;
    }
  }
  const classes = document.documentElement.classList;
  classes.toggle('light', light);
  classes.toggle('dark', !light);
}

// Applies this device's appearance to the page.
export const applyAppearance = (): void => {
  resolveAppearance(APPEARANCE_KEY, DEFAULT_APPEARANCE);
};

// The inline script the server puts in <head>, so the first frame already has
// the resolved theme.
export const appearanceScript = `(${resolveAppearance.toString()})(${JSON.stringify(
  APPEARANCE_KEY,
)},${JSON.stringify(DEFAULT_APPEARANCE)})`;

// What the page watches after hydration: the device's color scheme, and
// storage writes from this origin's other tabs.
export type AppearanceHost = {
  onDeviceSchemeChange: (listener: () => void) => () => void;
  onStoredChange: (listener: () => void) => () => void;
};

// Applies the appearance now and again on either change, and returns the
// function that stops watching. Re-resolving on a device change moves only a
// System choice; an explicit Light or Dark resolves the same.
export const watchAppearance = (host: AppearanceHost): (() => void) => {
  applyAppearance();
  const stops = [host.onDeviceSchemeChange(applyAppearance), host.onStoredChange(applyAppearance)];
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
};
