// The dashboard's appearance on this device, chosen in More: System follows the
// device's color scheme, Light forces Daylight, and Dark forces Dusk. The
// choice lives in this browser's storage, so the server never knows it; the
// root renders Dusk and the early script below swaps the class before the body
// paints.

export type Appearance = 'system' | 'light' | 'dark';

// Where this browser keeps the choice.
export const APPEARANCE_KEY = 'heimdall:appearance';

export const DEFAULT_APPEARANCE: Appearance = 'system';

export const APPEARANCES: readonly Appearance[] = ['system', 'light', 'dark'];

const isAppearance = (value: unknown): value is Appearance =>
  value === 'system' || value === 'light' || value === 'dark';

// A choice made on this page that storage refused, as in a private window. It
// holds for this page until a choice is kept.
let unkept: Appearance | undefined;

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
  resolveAppearance(APPEARANCE_KEY, unkept ?? DEFAULT_APPEARANCE);
};

// The choice in force on this page: the stored one, else a choice storage
// refused, else System.
export const readAppearance = (): Appearance => {
  try {
    const stored = localStorage.getItem(APPEARANCE_KEY);
    if (isAppearance(stored)) {
      return stored;
    }
  } catch {
    // Unreadable storage: fall through.
  }
  return unkept ?? DEFAULT_APPEARANCE;
};

// Whether the choice in force on this page is one storage refused, so it holds
// for this page only.
export const isChoiceUnkept = (): boolean => unkept !== undefined;

const chosenListeners = new Set<() => void>();

// Runs `listener` after each choice made on this page, and returns the
// function that stops it. Other tabs' choices arrive as storage events.
export const onAppearanceChosen = (listener: () => void): (() => void) => {
  chosenListeners.add(listener);
  return () => {
    chosenListeners.delete(listener);
  };
};

// Keeps `choice` on this device and applies it at once. Returns false when
// storage refused it: the choice then holds for this page only.
export const chooseAppearance = (choice: Appearance): boolean => {
  let kept = true;
  try {
    localStorage.setItem(APPEARANCE_KEY, choice);
    unkept = undefined;
  } catch {
    kept = false;
    unkept = choice;
  }
  // Applied directly: when storage is unreadable the resolver sees only the fallback.
  resolveAppearance(APPEARANCE_KEY, choice);
  for (const listener of chosenListeners) {
    listener();
  }
  return kept;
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
