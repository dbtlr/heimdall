// Check the shared controls on the production build against the sample fleet,
// in a real browser: the Services filter dialog, the Session Trace's Show
// choice, the range, kind and breakdown links, Service rows, the desktop
// More menu and the phone More page, the title that takes the focus as a page
// opens, status labels, linked-process labels and the unknown review seat's
// hatch. Each case
// opens a cold context and checks server rendering, keyboard use, focus,
// dismissal, the URL and Back, touch, right to left, wrapping, target sizes
// and contrast in Dusk and Daylight at each review width.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

import { chromium } from 'playwright-core';
import type { BrowserContextOptions, Page } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';
import { isMissingHub } from './page-errors.ts';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const SERVICES = '/services';
const SESSION = '/systems/workstation-1/sessions/claude-code/claude-code/api-lanes';
const TRACE = `${SESSION}?tab=trace`;
const WIDTHS = [390, 768, 1024, 1440];
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];

const browser = await chromium.launch();

type Visit = BrowserContextOptions & { path: string; theme?: Theme; width?: number };

const open = async ({ path, theme = 'dark', width = 1024, ...options }: Visit) => {
  const context = await browser.newContext({ viewport: { height: 844, width }, ...options });
  const errors: string[] = [];
  context.on('weberror', (error) => errors.push(error.error().message));
  context.on('console', (message) => {
    if ((message.type() === 'error' || message.type() === 'warning') && !isMissingHub(message)) {
      errors.push(message.text());
    }
  });
  // Stored for both themes: with nothing stored the page follows the device.
  await context.addInitScript(
    ({ key, value }) => {
      // The blank first document of a page has no storage.
      if (location.protocol.startsWith('http')) {
        localStorage.setItem(key, value);
      }
    },
    { key: APPEARANCE_KEY, value: theme },
  );
  const page = await context.newPage();
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
  return { context, errors, page };
};

const search = (page: Page) => new URL(page.url()).search;
// How far the page scrolls sideways; a wrapped page scrolls 0 px.
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const channels = (color: string) => (color.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
const luminance = (rgb: number[]) =>
  rgb
    .map((channel) => channel / 255)
    .map((value) => (value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, index) => sum + [0.2126, 0.7152, 0.0722][index]! * value, 0);
// The contrast between two computed `rgb()` colors.
const ratio = (one: string, two: string) => {
  const [a, b] = [luminance(channels(one)), luminance(channels(two))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
// Whether the address filters by `value`; the router writes lists as JSON.
const filtersBy = (key: string, value: string) => (url: URL) =>
  (url.searchParams.get(key) ?? '').includes(`"${value}"`);
// Client-side navigations fire no load event.
const COMMIT = { waitUntil: 'commit' } as const;
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    return element?.getAttribute('data-slot') ?? element?.tagName ?? 'none';
  });
const dialogOpen = (page: Page) =>
  page.evaluate(() => document.querySelector('[role="dialog"][data-open]') !== null);
const openFilter = async (page: Page) => {
  await page.locator('[data-slot="dialog-trigger"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('[role="dialog"][data-open]');
};
const closed = (page: Page) =>
  page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);

// Every rendered target under `selector` smaller than 44 px in either
// direction. A target hidden at this width has no box and is skipped.
const smallTargets = (page: Page, selector: string) =>
  page.$$eval(selector, (elements) =>
    elements
      .map((element) => ({ box: element.getBoundingClientRect(), name: element.textContent }))
      .filter(({ box }) => box.width > 0 && (box.height < 44 || box.width < 44))
      .map(({ box, name }) => `${name ?? ''} ${String(box.width)}×${String(box.height)}`),
  );

// Text in `selector` below `minimum` against the nearest opaque surface
// behind it, compositing translucent fills on the way down. Elements without
// text, such as swatches, are skipped.
const lowContrast = (page: Page, selector: string, minimum = 4.5) =>
  page.$$eval(
    selector,
    (elements, least) => {
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page, which sees only this callback.
      const parse = (value: string) => {
        const parts =
          /rgba?\(([^)]+)\)/u
            .exec(value)?.[1]
            ?.split(/[\s,/]+/u)
            .filter(Boolean) ?? [];
        const [red = 0, green = 0, blue = 0, alpha = 1] = parts.map(Number);
        return { alpha, rgb: [red, green, blue] };
      };
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page, which sees only this callback.
      const over = (top: number[], alpha: number, bottom: number[]) =>
        top.map((channel, index) => channel * alpha + (bottom[index] ?? 0) * (1 - alpha));
      const behind = (start: Element) => {
        const layers: { alpha: number; rgb: number[] }[] = [];
        for (let node: Element | null = start; node !== null; node = node.parentElement) {
          const fill = parse(getComputedStyle(node).backgroundColor);
          if (fill.alpha > 0) {
            layers.push(fill);
            if (fill.alpha === 1) {
              break;
            }
          }
        }
        return layers.reduceRight<number[]>(
          (below, layer) => over(layer.rgb, layer.alpha, below),
          parse(getComputedStyle(document.body).backgroundColor).rgb,
        );
      };
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page, which sees only this callback.
      const relativeLuminance = (rgb: number[]) =>
        rgb
          .map((channel) => channel / 255)
          .map((value) => (value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
          .reduce((sum, value, index) => sum + [0.2126, 0.7152, 0.0722][index]! * value, 0);
      return elements.flatMap((element) => {
        // A swatch or icon holder has no text to read.
        if ((element.textContent ?? '').trim() === '') {
          return [];
        }
        const back = behind(element);
        const ink = parse(getComputedStyle(element).color);
        const front = over(ink.rgb, ink.alpha, back);
        const [a, b] = [relativeLuminance(front), relativeLuminance(back)];
        const measured = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        return measured < least ? [`${element.textContent ?? ''} ${measured.toFixed(2)}:1`] : [];
      });
    },
    minimum,
  );

const MORE_PANEL = '[data-slot="popover-content"]';
const moreOpen = (page: Page) =>
  page.evaluate((panel) => document.querySelector(`${panel}[data-open]`) !== null, MORE_PANEL);
const focusIn = (page: Page, selector: string) =>
  page.evaluate(
    (within) => document.querySelector(within)?.contains(document.activeElement),
    selector,
  );
const focusOnMore = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'More');

const cases: Record<string, () => Promise<void>> = {
  'Activity keeps focus when removing the last of two filters and when clearing both': async () => {
    const { page } = await open({ path: '/activity?kind=stop&system=server-1&range=7d' });
    const system = page.getByRole('button', { name: 'Remove System server-1 filter' });
    await system.press('Enter');
    await system.waitFor({ state: 'detached' });
    const kind = page.getByRole('button', { name: 'Remove Service stops filter' });
    assert(await kind.evaluate((button) => button.matches(':focus')), 'focus the previous filter');
    await page.goBack();
    await page.getByRole('button', { name: 'Clear all' }).press('Enter');
    await kind.waitFor({ state: 'detached' });
    assert.equal(await focused(page), 'SELECT');
    assert.equal(search(page), '?range=7d');
  },
  'Apply writes the URL, Back restores it, and pills remove filters one by one': async () => {
    const { errors, page } = await open({ path: SERVICES });
    await openFilter(page);
    await page.getByRole('button', { name: /^Down \d+$/u }).press('Space');
    await page.getByRole('button', { name: /^server-1 \d+$/u }).press('Space');
    await page.getByRole('button', { name: /^Show \d+ Services?$/u }).press('Enter');
    await closed(page);
    await page.waitForURL(filtersBy('status', 'down'), COMMIT);
    const address = new URL(page.url());
    assert.equal(filtersBy('system', 'server-1')(address), true);
    assert.equal(await focused(page), 'dialog-trigger');
    assert.equal(await page.getByRole('button', { name: 'Clear all' }).count(), 1);
    await page.getByRole('button', { name: 'Remove Down filter' }).press('Enter');
    await page.waitForURL((url) => !url.search.includes('status='), COMMIT);
    const remaining = page.getByRole('button', { name: 'Remove server-1 filter' });
    assert(await remaining.evaluate((button) => button.matches(':focus')), 'focus the next filter');
    assert.equal(await page.getByRole('button', { name: 'Clear all' }).count(), 0);
    await page.keyboard.press('Space');
    await page.waitForURL((url) => url.search === '', COMMIT);
    assert.equal(await focused(page), 'dialog-trigger');
    await page.goBack();
    await page.waitForURL(filtersBy('system', 'server-1'), COMMIT);
    await page.goBack();
    await page.waitForURL(filtersBy('status', 'down'), COMMIT);
    await page.goBack();
    await page.waitForURL((url) => url.search === '', COMMIT);
    assert.equal(await dialogOpen(page), false);
    assert.deepEqual(errors, []);
  },
  'Back resets an open draft to the filters in the restored URL': async () => {
    const { page } = await open({ hasTouch: true, path: SERVICES, width: 390 });
    await openFilter(page);
    await page.getByRole('button', { name: /^Down \d+$/u }).tap();
    await page.getByRole('button', { name: /^Show \d+ Services?$/u }).tap();
    await closed(page);
    await page.waitForURL(filtersBy('status', 'down'), COMMIT);
    await openFilter(page);
    const pressed = page.locator('[role="dialog"] [aria-pressed="true"]');
    assert.equal(await pressed.count(), 1);
    await page.goBack();
    await page.waitForURL((url) => url.search === '', COMMIT);
    await page.locator('[aria-label="Active filters"]').waitFor({ state: 'detached' });
    assert.equal(await pressed.count(), 0);
    await page.getByRole('button', { name: /^Show \d+ Services?$/u }).tap();
    await closed(page);
    assert.equal(search(page), '');
  },
  'Escape and a press outside cancel the draft and return focus to Filter': async () => {
    const { errors, page } = await open({ path: SERVICES });
    await openFilter(page);
    assert.equal(
      await page.evaluate(() =>
        document.querySelector('[role="dialog"]')?.contains(document.activeElement),
      ),
      true,
    );
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await closed(page);
    assert.equal(await focused(page), 'dialog-trigger');
    assert.equal(search(page), '');
    await openFilter(page);
    assert.equal(await page.locator('[aria-pressed="true"]').count(), 0, 'the draft was reset');
    await page.mouse.click(5, 5);
    await closed(page);
    assert.equal(search(page), '');
    assert.deepEqual(errors, []);
  },
  'Tab stays inside the open dialog': async () => {
    const { page } = await open({ path: SERVICES });
    await openFilter(page);
    for (let step = 0; step < 12; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each Tab follows the last.
      await page.keyboard.press('Tab');
      // oxlint-disable-next-line no-await-in-loop -- check after each Tab.
      const inside = await page.evaluate(
        () => document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false,
      );
      assert.equal(inside, true, `Tab ${String(step + 1)} left the dialog`);
    }
  },
  'a page opened from the keyboard is titled, and its title takes the focus with an outline':
    async () => {
      const problems: string[] = [];
      await Promise.all(
        WIDTHS.map(async (width) => {
          const { context, page } = await open({ path: SERVICES, width });
          // Waits for the title of the page that opened, then says what is wrong with it.
          const arrives = async (heading: string, title: string) => {
            const where = `${String(width)} px, ${title}`;
            try {
              await page.waitForFunction(
                (text) =>
                  document.activeElement?.matches('h1') &&
                  document.activeElement.textContent === text,
                heading,
                { timeout: 5000 },
              );
            } catch {
              problems.push(`${where}: focus is on ${await focused(page)}, not the title`);
              return;
            }
            const { outline, name } = await page.evaluate(() => ({
              name: document.title,
              outline: getComputedStyle(document.activeElement!).outlineStyle,
            }));
            if (outline !== 'solid') {
              problems.push(`${where}: the title has the outline ${outline}`);
            }
            if (name !== title) {
              problems.push(`${where}: the page is titled ${name}`);
            }
          };
          const follow = async (selector: string) => {
            await page.locator(selector).filter({ visible: true }).first().focus();
            await page.keyboard.press('Enter');
          };
          try {
            await follow('main a[href="/systems/server-1/services/dev-db"]');
            await arrives('dev-db', 'dev-db on server-1 · Heimdall');
            await page.goBack(COMMIT);
            await arrives('Services', 'Services · Heimdall');
            // A bar keeps its link on screen, and still gives up the focus.
            await follow(':is(header, [data-bottom-bar]) a[href="/activity"]');
            await arrives('Activity', 'Activity · Heimdall');
          } finally {
            await context.close();
          }
        }),
      );
      assert.deepEqual(problems, []);
    },
  'a page that arrives late leaves a person typing in the jump box': async () => {
    const { context, page } = await open({ path: SERVICES, width: 1440 });
    try {
      await page.route('**/_serverFn/**', async (route) => {
        await sleep(600);
        await route.continue();
      });
      await page.locator('header a[href="/jobs"]').click();
      await page.keyboard.press('/');
      await page.keyboard.type('serv');
      await page.waitForFunction(() => document.title === 'Jobs · Heimdall');
      await page.keyboard.type('er-1');
      assert.equal(
        await page.evaluate(() => document.querySelector<HTMLInputElement>('input:focus')?.value),
        'server-1',
      );
    } finally {
      await context.close();
    }
  },
  'arrows move the Show choice and keep it in the URL across a reload': async () => {
    const { errors, page } = await open({ path: TRACE });
    await page.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForURL(/filter=main/u, COMMIT);
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Main conversation',
    );
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(
      await page.locator('[role="radio"][aria-checked="true"]').textContent(),
      'Main conversation',
    );
    assert.deepEqual(errors, []);
  },
  'keyboard focus scrolls a Maintenance disclosure above the phone tabs': async () => {
    const { page } = await open({ path: '/maintenance', width: 390 });
    const disclosure = page.locator('main summary').first();
    // Place the disclosure fully inside the viewport but behind the fixed bar.
    const bottom = await disclosure.evaluate((element) => element.getBoundingClientRect().bottom);
    await page.setViewportSize({ height: Math.ceil(bottom) + 10, width: 390 });
    await disclosure.focus();
    const edge = await page
      .locator('[data-bottom-bar]')
      .evaluate((bar) => bar.getBoundingClientRect().top);
    assert(
      (await disclosure.evaluate((element) => element.getBoundingClientRect().bottom)) <= edge,
    );
  },
  'linked-process labels and the unknown seat hatch stay legible in both themes': async () => {
    const problems: string[] = [];
    await Promise.all(
      THEMES.map(async (theme) => {
        const session = await open({ path: `${SESSION}?tab=cost`, theme, width: 1024 });
        const labels = await lowContrast(session.page, 'div.h-4 > div.absolute > span');
        const linked = await session.page.locator('div.h-4 > div.absolute > span').count();
        const pattern = await session.page.$$eval('pattern[id$="seat-unknown"] rect', (rects) =>
          rects.map((rect) => getComputedStyle(rect).fill),
        );
        // Before dawn the seeded review work can all fall before local midnight.
        const agents = await open({ path: '/agents?range=7d', theme, width: 1024 });
        const hatch = await agents.page
          .locator('[aria-label="Review by seat"] span[aria-hidden="true"]')
          .evaluateAll((swatches) =>
            swatches
              .map((swatch) => getComputedStyle(swatch).backgroundImage)
              .find((image) => image.includes('repeating-linear-gradient')),
          );
        // Each color appears twice: where its band starts and where it ends.
        const stripes = [...new Set(hatch?.match(/rgb\([^)]+\)/gu))];
        if (linked === 0) {
          problems.push(`${theme}: no linked-process label to check`);
        }
        for (const problem of labels) {
          problems.push(`${theme}: linked-process label ${problem}`);
        }
        if (pattern.length !== 2 || ratio(pattern[0]!, pattern[1]!) < 3) {
          problems.push(`${theme}: SVG hatch ${pattern.join(' / ')}`);
        }
        if (stripes.length < 2 || ratio(stripes[0]!, stripes[1]!) < 3) {
          problems.push(`${theme}: CSS hatch ${String(hatch)}`);
        }
        if (new Set([...pattern, ...stripes]).size !== 2) {
          problems.push(
            `${theme}: CSS and SVG hatches differ: ${[...pattern, ...stripes].join(' ')}`,
          );
        }
      }),
    );
    assert.deepEqual(problems, []);
  },
  'on a touch phone Filter opens a sheet that Cancel dismisses': async () => {
    const { page } = await open({ hasTouch: true, isMobile: true, path: SERVICES, width: 390 });
    await page.locator('[data-slot="dialog-trigger"]').tap();
    await page.waitForSelector('[role="dialog"][data-open]');
    assert.equal(await page.locator('[role="dialog"]').getAttribute('data-presentation'), 'sheet');
    await page.getByRole('button', { name: /^Down \d+$/u }).tap();
    await page.getByRole('button', { name: 'Cancel' }).tap();
    await closed(page);
    assert.equal(search(page), '');
  },
  'range and kind links keep 44 px targets, readable labels and the rollup split': async () => {
    const problems: string[] = [];
    const pages = ['/activity?kind=condition', '/agents', '/systems/workstation-1', '/doctor'];
    await Promise.all(
      WIDTHS.flatMap((width) =>
        THEMES.flatMap((theme) =>
          pages.map(async (path) => {
            const { page } = await open({ path, theme, width });
            const where = `${path} ${theme} ${String(width)} px`;
            const groups =
              'nav:is([aria-label="Range"], [aria-label="Kind"], [aria-label="Agents period"])';
            const links = `${groups} a`;
            const current = await page.locator(groups).evaluateAll((navs) =>
              navs.map((nav) => ({
                label: nav.getAttribute('aria-label'),
                selected: [...nav.querySelectorAll('a[aria-current="page"]')].map(
                  (a) => a.textContent,
                ),
              })),
            );
            if (current.length === 0 || current.some(({ selected }) => selected.length !== 1)) {
              problems.push(
                `${where}: expected one current view per group, got ${JSON.stringify(current)}`,
              );
            }
            if (
              path.startsWith('/activity') &&
              !current.find(({ label }) => label === 'Kind')?.selected[0]?.startsWith('Conditions')
            ) {
              problems.push(`${where}: Conditions must be current`);
            }
            for (const problem of await smallTargets(page, links)) {
              problems.push(`${where}: small target ${problem}`);
            }
            for (const problem of await lowContrast(page, `:is(${links}) span`)) {
              problems.push(`${where}: low contrast ${problem}`);
            }
            if (path === '/systems/workstation-1' && width >= 1024) {
              const named = await page.getByText('rollups', { exact: true }).isVisible();
              if (!named) {
                problems.push(`${where}: the rollup ranges are not named`);
              }
            }
          }),
        ),
      ),
    );
    assert.deepEqual(problems, []);
  },
  'right to left reverses the Show arrows': async () => {
    const { page } = await open({ path: TRACE });
    await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
    await page.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('ArrowLeft');
    await page.waitForURL(/filter=main/u, COMMIT);
  },
  'shared rows, keys and More wrap, keep 44 px targets and readable ink': async () => {
    const problems: string[] = [];
    const visits = [
      {
        path: '/agents?by=project',
        targets: 'nav[aria-label="Break down by"] a, ul[aria-label="Keys of the chart"] a',
        text: 'nav[aria-label="Break down by"] a span, ul[aria-label="Keys of the chart"] a span',
      },
      {
        path: SERVICES,
        targets: '[data-slot="dialog-trigger"]',
        text: 'tbody td span, tbody td p span',
      },
      {
        path: '/more',
        targets: 'main a, main [role="radio"], main button',
        text: 'main h2, main a span, main [role="radio"] span, main button span',
      },
    ];
    await Promise.all(
      WIDTHS.flatMap((width) =>
        THEMES.flatMap((theme) =>
          visits.map(async ({ path, targets, text }) => {
            const { page } = await open({ path, theme, width });
            const where = `${path} ${theme} ${String(width)} px`;
            const sideways = await overflow(page);
            if (sideways > 1) {
              problems.push(`${where}: scrolls ${String(sideways)} px sideways`);
            }
            for (const problem of await smallTargets(page, targets)) {
              problems.push(`${where}: small target ${problem}`);
            }
            for (const problem of await lowContrast(page, text)) {
              problems.push(`${where}: low contrast ${problem}`);
            }
            if (path === SERVICES) {
              const rows = await page.locator('tbody tr').count();
              const actions = await page.getByText('View checks ›').count();
              const mono = await page
                .locator('tbody tr td:nth-child(3) .font-mono')
                .first()
                .evaluate((element) => getComputedStyle(element).fontFamily);
              if (actions !== rows || !/mono/iu.test(mono)) {
                problems.push(`${where}: ${String(actions)} of ${String(rows)} actions, ${mono}`);
              }
            }
          }),
        ),
      ),
    );
    assert.deepEqual(problems, []);
  },
  'targets are 44 px and text meets 4.5:1 in both themes at every width': async () => {
    const problems: string[] = [];
    await Promise.all(
      WIDTHS.flatMap((width) =>
        THEMES.map(async (theme) => {
          const where = `${theme} ${String(width)} px`;
          const services = await open({
            path: `${SERVICES}?status=down&system=server-1`,
            theme,
            width,
          });
          await openFilter(services.page);
          const targets = await smallTargets(
            services.page,
            '[role="dialog"] button, [data-slot="dialog-trigger"]',
          );
          const text = await lowContrast(
            services.page,
            '[role="dialog"] h2, [role="dialog"] h3, [role="dialog"] button span, [role="dialog"] footer button',
          );
          await services.page.keyboard.press('Escape');
          await closed(services.page);
          const pills = await smallTargets(services.page, '[aria-label="Active filters"] button');
          const trace = await open({ path: TRACE, theme, width });
          const radios = await smallTargets(trace.page, '[role="radio"]');
          const labels = await lowContrast(trace.page, '[role="radio"] span');
          for (const problem of [...targets, ...pills, ...radios]) {
            problems.push(`${where}: small target ${problem}`);
          }
          for (const problem of [...text, ...labels]) {
            problems.push(`${where}: low contrast ${problem}`);
          }
        }),
      ),
    );
    assert.deepEqual(problems, []);
  },
  'the desktop More opens by keyboard, Escape returns focus, and it reads in both themes':
    async () => {
      const problems: string[] = [];
      await Promise.all(
        [1024, 1440].flatMap((width) =>
          THEMES.map(async (theme) => {
            const where = `More ${theme} ${String(width)} px`;
            const { context, errors, page } = await open({ path: SERVICES, theme, width });
            try {
              const trigger = page.getByRole('button', { exact: true, name: 'More' });
              await trigger.focus();
              await page.keyboard.press('Enter');
              await page.waitForSelector(`${MORE_PANEL}[data-open]`);
              if ((await focusIn(page, MORE_PANEL)) !== true) {
                problems.push(`${where}: focus did not move into More`);
              }
              await page.keyboard.press('Tab');
              if ((await focusIn(page, MORE_PANEL)) !== true) {
                problems.push(`${where}: Tab left More`);
              }
              for (const problem of await smallTargets(
                page,
                `${MORE_PANEL} a, ${MORE_PANEL} [role="radio"], ${MORE_PANEL} button, button[aria-label="More"]`,
              )) {
                problems.push(`${where}: small target ${problem}`);
              }
              for (const problem of await lowContrast(
                page,
                `${MORE_PANEL} h2, ${MORE_PANEL} a span, ${MORE_PANEL} [role="radio"] span, ${MORE_PANEL} button span, ${MORE_PANEL} li span`,
              )) {
                problems.push(`${where}: low contrast ${problem}`);
              }
              if ((await page.locator(MORE_PANEL).textContent())?.includes('Administration')) {
                problems.push(`${where}: an Administration entry`);
              }
              await page.keyboard.press('Escape');
              await page.waitForFunction(
                (panel) => document.querySelector(panel) === null,
                MORE_PANEL,
              );
              if (!(await focusOnMore(page))) {
                problems.push(`${where}: Escape left focus off the trigger`);
              }
              // A press outside closes it too.
              await trigger.click();
              await page.waitForSelector(`${MORE_PANEL}[data-open]`);
              await page.mouse.click(width / 2, 600);
              await page.waitForFunction(
                (panel) => document.querySelector(panel) === null,
                MORE_PANEL,
              );
              if (await moreOpen(page)) {
                problems.push(`${where}: a press outside left More open`);
              }
              for (const error of errors) {
                problems.push(`${where}: ${error}`);
              }
            } finally {
              await context.close();
            }
          }),
        ),
      );
      assert.deepEqual(problems, []);
    },
  'the server renders Filter and the checked Show choice without JavaScript': async () => {
    const services = await open({ javaScriptEnabled: false, path: SERVICES });
    assert.equal(await services.page.locator('[data-slot="dialog-trigger"]').count(), 1);
    const trace = await open({ javaScriptEnabled: false, path: `${TRACE}&filter=subagents` });
    assert.equal(
      await trace.page.locator('[role="radio"][aria-checked="true"]').textContent(),
      'Subagents',
    );
    assert.equal(
      await trace.page.locator('[role="radiogroup"]').getAttribute('aria-label'),
      'Show',
    );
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
