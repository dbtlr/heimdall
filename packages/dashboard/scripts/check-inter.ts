// Check the production build against the sample fleet in a cold browser context
// per visit, in Dusk and, with JavaScript, Daylight. Home gets the browser's
// zone up front to isolate the font swap.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const browser = await chromium.launch();

// Every element above `selector` that holds text of its own: its text, its
// height and how many lines its text breaks into. Comparing this before and
// after the swap names what moved.
type Block = { height: number; lines: number; text: string };
const blocksAbove = (selector: string): Block[] => {
  const target = document.querySelector(selector);
  if (target === null) {
    return [];
  }
  return [...document.body.querySelectorAll('*')]
    .filter(
      (element) =>
        element.compareDocumentPosition(target) === Node.DOCUMENT_POSITION_FOLLOWING &&
        [...element.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
        ),
    )
    .map((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      return {
        height: element.getBoundingClientRect().height,
        lines: tops.size,
        text: (element.textContent ?? '').replaceAll(/\s+/gu, ' ').trim().slice(0, 120),
      };
    });
};

// The blocks whose height or line count changed, as lines of a message.
const changed = (before: Block[], after: Block[]) =>
  before.flatMap((block, index) => {
    const now = after[index];
    return now === undefined || (now.height === block.height && now.lines === block.lines)
      ? []
      : [
          `"${block.text}": ${String(block.lines)} → ${String(now.lines)} lines, ${String(block.height)} → ${String(now.height)} px`,
        ];
  });

async function checkSwap(
  path: string,
  selector: string,
  javaScriptEnabled: boolean,
  theme: 'dark' | 'light',
) {
  const page = await browser.newPage({
    javaScriptEnabled,
    timezoneId: 'UTC',
    viewport: { height: 844, width: 390 },
  });
  // An earlier visit stored the theme; with nothing stored the page follows
  // the device. A JSON response loads no font.
  await page.goto(new URL('/api/health', origin).href);
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: APPEARANCE_KEY,
    value: theme,
  });
  const font = Promise.withResolvers<void>();
  const requests: string[] = [];
  await page.route('**/*.woff2', async (route) => {
    requests.push(route.request().url());
    await font.promise;
    await route.continue();
  });
  await page.goto(new URL(path, origin).href, { waitUntil: 'domcontentloaded' });
  const top = () =>
    page.locator(selector).evaluate((element) => element.getBoundingClientRect().top);
  // Hold the response through first paint, past the browser's block period.
  await page.waitForTimeout(500);
  const before = await top();
  const blocksBefore = await page.evaluate(blocksAbove, selector);
  assert.equal(await page.evaluate(() => document.fonts.status), 'loading');
  font.resolve();
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].some(
      (face) => face.family.includes('Inter Variable') && face.status === 'loaded',
    );
  });
  assert(loaded, 'Inter did not load');
  const preload = await page
    .locator('link[rel="preload"][as="font"]')
    .evaluate((link: HTMLLinkElement) => link.href);
  assert.equal(requests.filter((url) => url === preload).length, 1, 'Expected one font request');
  const after = await top();
  const label = `${path} in ${theme}${javaScriptEnabled ? '' : ' without JavaScript'}`;
  const moved = changed(blocksBefore, await page.evaluate(blocksAbove, selector));
  assert.equal(
    after,
    before,
    [`${label} moved ${String(after - before)} px when Inter loaded`, ...moved].join('\n  '),
  );
  assert.ok(
    await page.evaluate((name) => document.documentElement.classList.contains(name), theme),
    label,
  );
}

try {
  await Promise.all(
    // Without JavaScript the stored choice cannot apply, so the page is Dusk.
    (
      [
        [true, 'dark'],
        [true, 'light'],
        [false, 'dark'],
      ] as const
    ).flatMap(([js, theme]) => [
      checkSwap('/activity', 'section[aria-label="Shared time axis"]', js, theme),
      checkSwap('/?zone=UTC', 'section[aria-label="Systems"]', js, theme),
    ]),
  );
} finally {
  await browser.close();
}
