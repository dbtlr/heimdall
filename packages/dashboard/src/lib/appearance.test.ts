import { afterEach, describe, expect, test } from 'bun:test';

import {
  APPEARANCE_KEY,
  appearanceScript,
  applyAppearance,
  chooseAppearance,
  readAppearance,
  resolveAppearance,
  watchAppearance,
} from './appearance.ts';

// A page's globals as the resolver sees them: the root element's classes, this
// device's storage, and the device's color scheme.
type Device = {
  // What storage holds under the appearance key. The value `denied` stands
  // for storage that throws on access.
  stored?: string | undefined;
  prefersLight?: boolean;
  // The class the server rendered on <html>.
  rendered?: string;
};

// The device stays live, so a test can change its scheme or storage later.
const fakeGlobals = (device: Device) => {
  const classes = new Set((device.rendered ?? 'dark').split(' ').filter(Boolean));
  const document = {
    documentElement: {
      classList: {
        toggle: (name: string, force: boolean) => {
          if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
          return force;
        },
      },
    },
  };
  const localStorage = {
    getItem: (key: string) => {
      if (device.stored === 'denied') {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      }
      return key === APPEARANCE_KEY ? (device.stored ?? null) : null;
    },
    setItem: (key: string, value: string) => {
      if (device.stored === 'denied') {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      }
      if (key === APPEARANCE_KEY) {
        device.stored = value;
      }
    },
  };
  const matchMedia = (query: string) => ({
    matches: query === '(prefers-color-scheme: light)' && device.prefersLight === true,
  });
  return { classes, document, localStorage, matchMedia };
};

// The early script runs on its own, before any module loads, so run its text
// with nothing in scope but the page's globals.
const viaEarlyScript = (device: Device) => {
  const globals = fakeGlobals(device);
  // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- runs the script text the page ships.
  new Function('document', 'localStorage', 'matchMedia', appearanceScript)(
    globals.document,
    globals.localStorage,
    globals.matchMedia,
  );
  return [...globals.classes].toSorted();
};

// Runs `body` with the fake globals in place of the page's.
const withGlobals = (globals: ReturnType<typeof fakeGlobals>, body: () => void) => {
  const saved = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    matchMedia: globalThis.matchMedia,
  };
  Object.assign(globalThis, {
    document: globals.document,
    localStorage: globals.localStorage,
    matchMedia: globals.matchMedia,
  });
  try {
    body();
  } finally {
    Object.assign(globalThis, saved);
  }
};

// After hydration the page calls the same resolver from its module.
const viaModule = (device: Device) => {
  const globals = fakeGlobals(device);
  withGlobals(globals, applyAppearance);
  return [...globals.classes].toSorted();
};

describe.each([
  ['the early script', viaEarlyScript],
  ['the module after hydration', viaModule],
])('%s', (_, resolve) => {
  test('follows the device with no stored choice', () => {
    expect(resolve({ prefersLight: true })).toEqual(['light']);
    expect(resolve({ prefersLight: false, rendered: 'light' })).toEqual(['dark']);
  });

  test('applies an explicit Light or Dark choice whatever the device prefers', () => {
    expect(resolve({ prefersLight: false, stored: 'light' })).toEqual(['light']);
    expect(resolve({ prefersLight: true, rendered: 'light', stored: 'dark' })).toEqual(['dark']);
  });

  test('follows the device under System', () => {
    expect(resolve({ prefersLight: true, stored: 'system' })).toEqual(['light']);
    expect(resolve({ prefersLight: false, rendered: 'light', stored: 'system' })).toEqual(['dark']);
  });

  test('falls back to System for a value it does not know', () => {
    for (const stored of ['', 'Light', 'auto', '"light"']) {
      expect(resolve({ prefersLight: true, stored })).toEqual(['light']);
      expect(resolve({ prefersLight: false, stored })).toEqual(['dark']);
    }
  });

  test('falls back to System when storage is denied', () => {
    expect(resolve({ prefersLight: true, stored: 'denied' })).toEqual(['light']);
  });

  test('leaves the root’s other classes alone', () => {
    expect(resolve({ rendered: 'dark js', stored: 'light' })).toEqual(['js', 'light']);
  });
});

// Adds a listener to `set`, and returns the function that removes it.
const subscribe = (set: Set<() => void>) => (listener: () => void) => {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
};

// A page that hydrated on `device`, with the device's scheme and another tab's
// storage writes under the test's control.
const hydrated = (device: Device) => {
  const globals = fakeGlobals(device);
  const listeners = { device: new Set<() => void>(), stored: new Set<() => void>() };
  let unwatch: (() => void) | undefined;
  withGlobals(globals, () => {
    unwatch = watchAppearance({
      onDeviceSchemeChange: subscribe(listeners.device),
      onStoredChange: subscribe(listeners.stored),
    });
  });
  const fire = (set: Set<() => void>) => {
    withGlobals(globals, () => {
      for (const listener of set) {
        listener();
      }
    });
  };
  return {
    changeDevice: (prefersLight: boolean) => {
      device.prefersLight = prefersLight;
      fire(listeners.device);
    },
    // Another tab of this origin stores a choice.
    storeElsewhere: (stored: string) => {
      device.stored = stored;
      fire(listeners.stored);
    },
    theme: () => [...globals.classes].toSorted(),
    unwatch: () => {
      unwatch?.();
    },
  };
};

test('an unknown or unreadable value takes the fallback it is given', () => {
  for (const stored of ['sepia', 'denied', undefined]) {
    const globals = fakeGlobals({ prefersLight: true, stored });
    withGlobals(globals, () => {
      resolveAppearance(APPEARANCE_KEY, 'dark');
    });
    expect([...globals.classes]).toEqual(['dark']);
  }
});

describe('after hydration', () => {
  test('applies the stored choice when the page mounts', () => {
    expect(hydrated({ stored: 'light' }).theme()).toEqual(['light']);
  });

  test('follows a device change under System', () => {
    const page = hydrated({ prefersLight: false, stored: 'system' });
    page.changeDevice(true);
    expect(page.theme()).toEqual(['light']);
    page.changeDevice(false);
    expect(page.theme()).toEqual(['dark']);
  });

  test('follows a device change with no stored choice', () => {
    const page = hydrated({ prefersLight: false });
    page.changeDevice(true);
    expect(page.theme()).toEqual(['light']);
  });

  test('keeps an explicit choice when the device changes', () => {
    for (const stored of ['light', 'dark']) {
      const page = hydrated({ prefersLight: stored === 'light', stored });
      const before = page.theme();
      page.changeDevice(stored !== 'light');
      expect(page.theme()).toEqual(before);
    }
  });

  test('applies a choice another tab stores, without a reload', () => {
    const page = hydrated({});
    page.storeElsewhere('light');
    expect(page.theme()).toEqual(['light']);
  });

  test('stops following once unwatched', () => {
    const page = hydrated({ prefersLight: false, stored: 'system' });
    page.unwatch();
    page.changeDevice(true);
    expect(page.theme()).toEqual(['dark']);
  });
});

describe('choosing in More', () => {
  // A choice that storage refused stays with the module; a kept one clears it.
  afterEach(() => {
    withGlobals(fakeGlobals({}), () => chooseAppearance('system'));
  });

  test('keeps the choice on this device, applies it at once, and the next page opens in it', () => {
    const device: Device = { prefersLight: false };
    const globals = fakeGlobals(device);
    let kept = false;
    let read = '';
    withGlobals(globals, () => {
      kept = chooseAppearance('light');
      read = readAppearance();
    });
    expect(kept).toBe(true);
    expect(device.stored).toBe('light');
    expect(read).toBe('light');
    expect([...globals.classes]).toEqual(['light']);
    expect(viaEarlyScript(device)).toEqual(['light']);
  });

  test('System hands the theme back to the device after an override', () => {
    const globals = fakeGlobals({ prefersLight: true });
    withGlobals(globals, () => {
      chooseAppearance('dark');
    });
    expect([...globals.classes]).toEqual(['dark']);
    withGlobals(globals, () => {
      chooseAppearance('system');
    });
    expect([...globals.classes]).toEqual(['light']);
  });

  test('reads System for a missing, unknown or unreadable value', () => {
    for (const stored of [undefined, 'sepia', 'denied']) {
      let read = '';
      withGlobals(fakeGlobals({ stored }), () => {
        read = readAppearance();
      });
      expect(read).toBe('system');
    }
  });

  test('with storage denied, applies the choice to this page only and says it was not kept', () => {
    const device: Device = { prefersLight: true, stored: 'denied' };
    const page = hydrated(device);
    let kept = true;
    let read = '';
    withGlobals(fakeGlobals(device), () => {
      kept = chooseAppearance('dark');
      read = readAppearance();
    });
    expect(kept).toBe(false);
    expect(read).toBe('dark');
    // The open page keeps the choice through a device change.
    page.changeDevice(false);
    page.changeDevice(true);
    expect(page.theme()).toEqual(['dark']);
    // The next page has nothing stored and follows the device.
    expect(viaEarlyScript(device)).toEqual(['light']);
  });
});
