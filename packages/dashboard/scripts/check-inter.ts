// Check the production build against the sample fleet in a cold browser context
// per visit. Home gets the browser's zone up front to isolate the font swap.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const browser = await chromium.launch();

async function checkSwap(path: string, selector: string, javaScriptEnabled: boolean) {
  const page = await browser.newPage({
    javaScriptEnabled,
    timezoneId: 'UTC',
    viewport: { height: 844, width: 390 },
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
  assert.equal(after, before, `${path} moved ${String(after - before)} px when Inter loaded`);
}

try {
  await Promise.all(
    [true, false].flatMap((js) => [
      checkSwap('/activity', 'section[aria-label="Shared time axis"]', js),
      checkSwap('/?zone=UTC', 'section[aria-label="Systems"]', js),
    ]),
  );
} finally {
  await browser.close();
}
