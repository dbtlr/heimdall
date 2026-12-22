// Check the production build's theme against the sample fleet, one cold
// browser context per case: the first frame, hydration, reload, device
// changes, explicit choices, unusable storage, a choice made in More on the
// desktop and the phone, the plum header and status area at each review
// width, and the phone tab bar in each theme.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';
import type { BrowserContext, Page } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';
import { isMissingHub } from './page-errors.ts';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const PATH = '/services';
// The page in each theme, and the plum bar in both, as computed colors.
const PAGE = { dark: 'rgb(10, 15, 24)', light: 'rgb(251, 250, 247)' } as const;
const BAR = 'rgb(35, 29, 54)';
type Scheme = keyof typeof PAGE;
// Below 1024 px the tab bar carries navigation; from 1024 px the top bar holds
// the sections and More.
const PHONE_WIDTHS = [320, 390, 430, 640, 768];
const WIDE_WIDTHS = [1024, 1440];
// The tab bar as rendered: Daylight's opaque page surface under a fine rule,
// with the current tab in link ink, bolder and with a heavier stroke, and
// Dusk's translucent plum, shadow, blur and plum ink, as Dusk drew it before.
const TAB_BAR = {
  dark: {
    backdropFilter: 'blur(16px)',
    background: 'oklab(0.250641 0.0189016 -0.0428684 / 0.92)',
    badge: { background: 'rgb(127, 176, 255)', color: 'rgb(21, 17, 39)', ring: BAR },
    borderTop: '1px solid rgb(67, 55, 90)',
    current: { color: 'rgb(127, 176, 255)', stroke: '2px', weight: '600' },
    other: { color: 'rgb(193, 189, 211)', stroke: '2px', weight: '500' },
    shadow: true,
  },
  light: {
    backdropFilter: 'none',
    background: PAGE.light,
    badge: { background: 'rgb(51, 85, 152)', color: PAGE.light, ring: PAGE.light },
    borderTop: '1px solid rgb(213, 209, 220)',
    current: { color: 'rgb(51, 85, 152)', stroke: '2.75px', weight: '700' },
    other: { color: 'rgb(89, 88, 109)', stroke: '2px', weight: '400' },
    shadow: false,
  },
} as const;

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
// `className` holds the theme's class alone, since the document has layout classes too.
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
    if (message.type() === 'error' && !isMissingHub(message)) {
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
            className: ['dark', 'light']
              .filter((name) => document.documentElement.classList.contains(name))
              .join(' '),
          });
        }
      }
    }).observe(document, { attributeFilter: ['class'], attributes: true, subtree: true });
  });
  return { context, errors };
};

const visit = async (context: BrowserContext, javaScriptEnabled = true, path = PATH) => {
  const page = await context.newPage();
  await page.goto(new URL(path, origin).href, { waitUntil: 'load' });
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
      className: ['dark', 'light']
        .filter((name) => document.documentElement.classList.contains(name))
        .join(' '),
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

// The tab bar as the browser draws it, or `undefined` when it is not shown.
// `badgeText` replaces the Services count first, to try a longer one.
const tabBarShown = (page: Page, badgeText?: string) =>
  page.evaluate((text) => {
    const bar = document.querySelector<HTMLElement>('[data-bottom-bar]');
    if (bar === null || !bar.checkVisibility()) {
      return undefined;
    }
    const style = getComputedStyle(bar);
    const links = [...bar.querySelectorAll('a')];
    const badge = links
      .find((link) => link.getAttribute('href') === '/services')
      ?.querySelector<HTMLElement>('span[aria-hidden="true"]');
    if (badge !== null && badge !== undefined && text !== undefined) {
      badge.textContent = text;
    }
    const badgeIndex = links.findIndex((link) => link.contains(badge ?? null));
    const nextIcon = links[badgeIndex + 1]?.querySelector('svg');
    return {
      backdropFilter: style.backdropFilter,
      background: style.backgroundColor,
      badge:
        badge === null || badge === undefined
          ? undefined
          : {
              background: getComputedStyle(badge).backgroundColor,
              clearsNextIcon:
                nextIcon === null ||
                nextIcon === undefined ||
                badge.getBoundingClientRect().right <= nextIcon.getBoundingClientRect().left,
              color: getComputedStyle(badge).color,
              shadow: getComputedStyle(badge).boxShadow,
            },
      borderTop: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      bottom: bar.getBoundingClientRect().bottom,
      shadow: style.boxShadow,
      tabs: links.map((link) => ({
        color: getComputedStyle(link).color,
        current: link.getAttribute('aria-current') === 'page',
        fontSize: getComputedStyle(link).fontSize,
        height: link.getBoundingClientRect().height,
        label: link.querySelector(':scope > span:last-child')?.textContent,
        letterSpacing: getComputedStyle(link).letterSpacing,
        stroke: getComputedStyle(link.querySelector('svg') ?? link).strokeWidth,
        weight: getComputedStyle(link).fontWeight,
        width: link.getBoundingClientRect().width,
      })),
      width: bar.getBoundingClientRect().width,
    };
  }, badgeText);

// The outline a keyboard user sees on a tab.
const tabFocus = async (page: Page, href: string) => {
  await page.keyboard.press('Tab');
  await page.locator(`[data-bottom-bar] a[href="${href}"]`).focus();
  return page.evaluate(() => {
    const focused = document.activeElement;
    if (focused === null) {
      return undefined;
    }
    const { outlineColor, outlineStyle, outlineWidth } = getComputedStyle(focused);
    return {
      focusVisible: focused.matches(':focus-visible'),
      outlineColor,
      outlineStyle,
      outlineWidth,
    };
  });
};

const expectTabBar = async (page: Page, scheme: Scheme, width: number, label: string) => {
  const expected = TAB_BAR[scheme];
  const bar = await tabBarShown(page, '123');
  assert(bar, `${label}: the tab bar is hidden`);
  const { badge, tabs, ...surface } = bar;
  assert.deepEqual(
    {
      backdropFilter: surface.backdropFilter,
      background: surface.background,
      borderTop: surface.borderTop,
      shadow: surface.shadow !== 'none',
    },
    {
      backdropFilter: expected.backdropFilter,
      background: expected.background,
      borderTop: expected.borderTop,
      shadow: expected.shadow,
    },
    `${label}: the tab bar's surface`,
  );
  assert.equal(surface.width, width, `${label}: the tab bar spans the width`);
  assert.equal(surface.bottom, 844, `${label}: the tab bar sits on the bottom edge`);
  assert.deepEqual(
    tabs.map(({ label: name, current }) => ({ current, name })),
    ['Home', 'Services', 'Agents', 'Activity', 'More'].map((name) => ({
      current: name === 'Services',
      name,
    })),
    `${label}: the five tabs, with Services current`,
  );
  for (const tab of tabs) {
    const look = tab.current ? expected.current : expected.other;
    assert.deepEqual(
      { color: tab.color, stroke: tab.stroke, weight: tab.weight },
      look,
      `${label}: ${tab.label ?? ''}`,
    );
    assert.equal(tab.fontSize, '13px', `${label}: ${tab.label ?? ''} type size`);
    assert.equal(tab.letterSpacing, '0.26px', `${label}: ${tab.label ?? ''} tracking`);
    assert(tab.height >= 56, `${label}: ${tab.label ?? ''} is ${String(tab.height)} px tall`);
    assert(
      Math.abs(tab.width - (tabs[0]?.width ?? 0)) < 0.5,
      `${label}: ${tab.label ?? ''} is not as wide as the others`,
    );
  }
  assert(badge, `${label}: the seeded fleet shows a Services badge`);
  assert.equal(badge.background, expected.badge.background, `${label}: badge fill`);
  assert.equal(badge.color, expected.badge.color, `${label}: badge count`);
  assert(
    badge.shadow.includes(`${expected.badge.ring} 0px 0px 0px 2px`),
    `${label}: badge ring is ${badge.shadow}`,
  );
  assert(badge.clearsNextIcon, `${label}: a three-digit badge overlaps the Agents icon`);
  const focus = await tabFocus(page, '/agents');
  assert(
    focus?.focusVisible === true &&
      focus.outlineStyle !== 'none' &&
      Number.parseFloat(focus.outlineWidth) > 0,
    `${label}: no focus ring`,
  );
  assert.equal(focus.outlineColor, expected.current.color, `${label}: focus ring color`);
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
  'a choice made in the desktop More applies at once and survives Reload': async () => {
    const { context, errors } = await open({ device: 'dark', width: 1440 });
    const page = await visit(context);
    const choose = async (name: string) => {
      if ((await page.locator('[data-slot="popover-content"]').count()) === 0) {
        await page.getByRole('button', { exact: true, name: 'More' }).click();
      }
      await page.getByRole('radio', { name }).click();
    };
    await choose('Light');
    await expectTheme(page, 'light', 'light chosen in More');
    await turnDevice(page, 'light');
    await turnDevice(page, 'dark');
    await expectTheme(page, 'light', 'light after the device turned');
    await choose('System');
    await expectTheme(page, 'dark', 'system on a dark device');
    await choose('Light');
    await page.getByRole('button', { name: 'Reload' }).click();
    await page.waitForLoadState('networkidle');
    await expectFirstFrame(page, 'light', 'light after Reload');
    assert.deepEqual(errors, []);
  },
  'a choice made in the phone More applies at once and survives Reload': async () => {
    const { context, errors } = await open({ device: 'light' });
    const page = await visit(context, true, '/more');
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expectTheme(page, 'dark', 'dark chosen on the phone');
    await page.getByRole('button', { name: 'Reload' }).click();
    await page.waitForLoadState('networkidle');
    await expectFirstFrame(page, 'dark', 'dark after Reload');
    assert.equal(
      await page.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked'),
      'true',
      'More shows the stored choice after Reload',
    );
    assert.deepEqual(errors, []);
  },
  'a choice stored in another tab applies without reload': async () => {
    const { context, errors } = await open({ device: 'dark' });
    const page = await visit(context);
    const other = await visit(context);
    await other.evaluate((key) => localStorage.setItem(key, 'light'), APPEARANCE_KEY);
    await page.waitForFunction(() => document.documentElement.classList.contains('light'));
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
  'an unknown stored value follows the device': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'sepia' });
    await expectFirstFrame(await visit(context), 'light', 'unknown value');
    assert.deepEqual(errors, []);
  },
  'denied storage follows the device without errors': async () => {
    const { context, errors } = await open({ device: 'light', stored: 'denied' });
    await expectFirstFrame(await visit(context), 'light', 'denied storage');
    assert.deepEqual(errors, []);
  },
  'no stored choice follows the device': async () => {
    await Promise.all(
      (['light', 'dark'] as const).map(async (device) => {
        const { context, errors } = await open({ device });
        try {
          const page = await visit(context);
          await expectFirstFrame(page, device, `default on a ${device} device`);
          const other = device === 'light' ? 'dark' : 'light';
          await turnDevice(page, other);
          await expectTheme(page, other, `default after the device turned ${other}`);
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }),
    );
  },
  'the header stays plum and only the phone bar follows the theme below 1024 px': async () => {
    const results = await Promise.allSettled(
      [...PHONE_WIDTHS, ...WIDE_WIDTHS].flatMap((width) =>
        (['dark', 'light'] as const).map(async (scheme) => {
          const label = `${scheme} at ${String(width)} px`;
          const { context, errors } = await open({ device: 'dark', stored: scheme, width });
          try {
            const page = await visit(context);
            await expectTheme(page, scheme, label);
            if (WIDE_WIDTHS.includes(width)) {
              assert.equal(await tabBarShown(page), undefined, `${label}: the tab bar is shown`);
            } else {
              await expectTabBar(page, scheme, width, label);
              // Scrolled, the status area still covers the top and the tab bar the bottom.
              await page.mouse.wheel(0, 2000);
              await page.waitForTimeout(100);
              await expectTheme(page, scheme, `${label} after scrolling`);
              assert.equal((await tabBarShown(page))?.bottom, 844, `${label}: scrolled tab bar`);
            }
            assert.deepEqual(errors, []);
          } finally {
            await context.close();
          }
        }),
      ),
    );
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [String(result.reason)] : [],
    );
    if (failures.length > 0) {
      assert.fail(failures.join('\n'));
    }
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
