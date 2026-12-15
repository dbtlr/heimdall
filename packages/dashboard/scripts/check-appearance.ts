// Check the production build's theme against the sample fleet, one cold
// browser context per case: the first frame, hydration, reload, device
// changes, explicit choices, unusable storage, and the plum header and status
// area at each review width.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';
import type { BrowserContext, Page } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const PATH = '/services';
const WIDTHS = [390, 768, 1024, 1440];
// The page in each theme, and the plum bar in both, as computed colors.
const PAGE = { dark: 'rgb(10, 15, 24)', light: 'rgb(251, 250, 247)' } as const;
const BAR = 'rgb(35, 29, 54)';
type Scheme = keyof typeof PAGE;

const browser = await chromium.launch();

type Visit = {
  // The device's color scheme.
  device: Scheme;
  // What an earlier visit stored; 'denied' makes storage throw.
  stored?: string;
  javaScriptEnabled?: boolean;
  width?: number;
};

// Each change to <html>'s class, and whether the body had been parsed yet.
type ClassChange = { beforeBody: boolean; className: string };

declare global {
  // Where the page records each ClassChange.
  var classChanges: ClassChange[] | undefined;
}

const open = async ({ device, stored, javaScriptEnabled = true, width = 390 }: Visit) => {
  const context = await browser.newContext({
    colorScheme: device,
    javaScriptEnabled,
    viewport: { height: 844, width },
  });
  const errors: string[] = [];
  context.on('weberror', (error) => errors.push(error.error().message));
  context.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  if (stored === 'denied') {
    await context.addInitScript(() => {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
    });
  } else if (stored !== undefined) {
    // An earlier visit to this origin stored the choice.
    const earlier = await context.newPage();
    await earlier.goto(new URL('/api/health', origin).href);
    await earlier.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key: APPEARANCE_KEY,
      value: stored,
    });
    await earlier.close();
  }
  await context.addInitScript(() => {
    const changes: ClassChange[] = [];
    globalThis.classChanges = changes;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.target === document.documentElement) {
          changes.push({
            beforeBody: document.body === null,
            className: document.documentElement.className,
          });
        }
      }
    }).observe(document, { attributeFilter: ['class'], attributes: true, subtree: true });
  });
  return { context, errors };
};

const visit = async (context: BrowserContext, javaScriptEnabled = true) => {
  const page = await context.newPage();
  await page.goto(new URL(PATH, origin).href, { waitUntil: 'load' });
  if (javaScriptEnabled) {
    // Let hydration and the watcher settle.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);
  }
  return page;
};

// The theme the page shows, read from the rendered page and its chrome.
const shown = (page: Page) =>
  page.evaluate(() => {
    const surfaces = {
      bar: document.querySelector('header'),
      page: document.body,
      status: document.querySelector('body > div[aria-hidden="true"]'),
    };
    return {
      className: document.documentElement.className,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      ...Object.fromEntries(
        Object.entries(surfaces).map(([name, element]) => [
          name,
          element === null ? 'missing' : getComputedStyle(element).backgroundColor,
        ]),
      ),
    };
  });

const changes = (page: Page) => page.evaluate(() => globalThis.classChanges ?? []);

// Turns the device to `scheme` and waits two frames for the media query's
// change event to reach the page.
const turnDevice = async (page: Page, scheme: Scheme) => {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate(
    async () =>
      // oxlint-disable-next-line promise/avoid-new -- requestAnimationFrame takes a callback.
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
};

const expectTheme = async (page: Page, scheme: Scheme, label: string) => {
  const actual = await shown(page);
  assert.deepEqual(
    actual,
    { bar: BAR, className: scheme, colorScheme: scheme, page: PAGE[scheme], status: BAR },
    `${label}: expected ${scheme}`,
  );
};

// The page shows `scheme` from its first frame: every change to the root's
// class came before the body was parsed, so before anything could paint, and
// hydration and the watcher changed nothing afterwards.
const expectFirstFrame = async (page: Page, scheme: Scheme, label: string) => {
  const late = (await changes(page)).filter((change) => !change.beforeBody);
  assert.deepEqual(late, [], `${label}: the class changed after the body was parsed`);
  await expectTheme(page, scheme, label);
};

const cases: Record<string, () => Promise<void>> = {
  'Dark paints Dusk on a light device': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'dark' });
    await expectFirstFrame(await visit(context), 'dark', 'dark');
    assert.deepEqual(errors, []);
  },
  'Light paints Daylight from the first frame and after reload': async () => {
    const { context, errors } = await open({ device: 'dark', stored: 'light' });
    const page = await visit(context);
    await expectFirstFrame(page, 'light', 'light');
    await page.reload({ waitUntil: 'networkidle' });
    await expectFirstFrame(page, 'light', 'light after reload');
    assert.deepEqual(errors, []);
  },
  'System follows the device, before and after hydration': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'system' });
    const page = await visit(context);
    await expectFirstFrame(page, 'light', 'system on light');
    await turnDevice(page, 'dark');
    await expectTheme(page, 'dark', 'system after the device turned dark');
    await turnDevice(page, 'light');
    await expectTheme(page, 'light', 'system after the device turned light');
    assert.deepEqual(errors, []);
  },
  'a choice stored in another tab applies without reload': async () => {
    const { context, errors } = await open({ device: 'dark' });
    const page = await visit(context);
    const other = await visit(context);
    await other.evaluate((key) => localStorage.setItem(key, 'light'), APPEARANCE_KEY);
    await page.waitForFunction(() => document.documentElement.className === 'light');
    await expectTheme(page, 'light', 'after another tab stored Light');
    assert.deepEqual(errors, []);
  },
  'an explicit choice ignores device changes': async () => {
    const { context, errors } = await open({ device: 'dark', stored: 'light' });
    const page = await visit(context);
    await turnDevice(page, 'light');
    await expectTheme(page, 'light', 'light after the device turned light');
    await turnDevice(page, 'dark');
    await expectTheme(page, 'light', 'light after the device turned dark');
    assert.deepEqual(errors, []);
  },
  'an unknown stored value opens in Dusk': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'sepia' });
    await expectFirstFrame(await visit(context), 'dark', 'unknown value');
    assert.deepEqual(errors, []);
  },
  'denied storage opens in Dusk without errors': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'denied' });
    await expectFirstFrame(await visit(context), 'dark', 'denied storage');
    assert.deepEqual(errors, []);
  },
  'no stored choice opens in Dusk on a light device': async () => {
    const { context, errors } = await open({ device: 'light' });
    await expectFirstFrame(await visit(context), 'dark', 'default');
    assert.deepEqual(errors, []);
  },
  'the header and status area stay plum at every review width': async () => {
    await Promise.all(
      WIDTHS.flatMap((width) =>
        (['dark', 'light'] as const).map(async (scheme) => {
          const { context } = await open({ device: 'dark', stored: scheme, width });
          await expectTheme(await visit(context), scheme, `${scheme} at ${String(width)} px`);
        }),
      ),
    );
  },
  'without JavaScript the page shows Dusk': async () => {
    const { context } = await open({ device: 'light', javaScriptEnabled: false });
    await expectTheme(await visit(context, false), 'dark', 'no JavaScript');
  },
};

let failed = 0;
try {
  const results = await Promise.allSettled(Object.values(cases).map(async (check) => check()));
  for (const [index, name] of Object.keys(cases).entries()) {
    const result = results[index];
    if (result?.status === 'rejected') {
      failed += 1;
      console.log(`✗ ${name}\n  ${String(result.reason).replaceAll('\n', '\n  ')}`);
    } else {
      console.log(`✓ ${name}`);
    }
  }
} finally {
  await browser.close();
}
process.exitCode = failed === 0 ? 0 : 1;
