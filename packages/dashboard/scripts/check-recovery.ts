// Check how the dashboard rides out a server that stops answering, in a real
// browser against the sample fleet. On each page that refreshes, the next
// refresh after the server's reads begin to fail keeps the readings and the
// navigation, adds the plain line with the last update and Retry, and Retry
// replaces both once the server answers. Following a link while the reads fail
// shows the keeper's full-page error inside the layout, and so does opening
// another System or range on the same page, which the router loads as a stay.
// Try again opens the page once the reads work, and leaves focus on a title
// whether or not they do. A refresh whose header reads alone fail keeps the
// header and dates it, and the line gives the time of the oldest readings on
// screen. A page read again after the outage shows no line. Crossing 1024 px
// on the landing page during the outage shows the load failure for the layout
// never read. An unknown address gets the keeper's 404 page.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

import { chromium } from 'playwright-core';
import type { Page, Request, Response } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');
const READS = '**/_serverFn/**';
const REFRESHED = 'text=Couldn’t refresh this page';
const LOAD_FAILED = 'text=Couldn’t load this page';
const browser = await chromium.launch();

// The server reads each page has open, and when the last one began or ended.
const reads = new WeakMap<Page, { ended: number; open: number }>();
const readsOf = (page: Page) => reads.get(page) ?? { ended: 0, open: 0 };
const countReads = (page: Page) => {
  const count = (change: number) => (request: Request) => {
    if (request.url().includes('/_serverFn/')) {
      reads.set(page, { ended: Date.now(), open: readsOf(page).open + change });
    }
  };
  page.on('request', count(1));
  page.on('requestfinished', count(-1));
  page.on('requestfailed', count(-1));
};

// A page in its own context. With `at`, the page's clock starts there, in UTC,
// so a case can move it on and name the times the page shows.
const open = async (path: string, width: number, theme: 'dark' | 'light', at?: number) => {
  const context = await browser.newContext({
    viewport: { height: 900, width },
    ...(at === undefined ? {} : { timezoneId: 'UTC' }),
  });
  if (at !== undefined) {
    await context.clock.install({ time: at });
  }
  await context.addInitScript(
    ({ key, value }) => {
      localStorage.setItem(key, value);
    },
    { key: APPEARANCE_KEY, value: theme },
  );
  const page = await context.newPage();
  countReads(page);
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
  return page;
};

// Waits for the page a link, Back or Try again opens: its title matches `title`, and no
// read is open or has just ended, so a background read has landed too. The browser's own
// network idle is reached once, by the first page, and is not waited for again.
const QUIET_MS = 400;
const opened = async (page: Page, title: RegExp) => {
  await page.locator('h1').filter({ hasText: title }).waitFor();
  const isQuiet = () => {
    const { ended, open: reading } = readsOf(page);
    return reading === 0 && Date.now() - ended >= QUIET_MS;
  };
  while (!isQuiet()) {
    // oxlint-disable-next-line no-await-in-loop -- the wait is for time to pass.
    await sleep(50);
  }
};

// Makes every server read fail, as a database outage does, until `restore`.
const outage = async (page: Page) => {
  await page.route(READS, (route) => route.fulfill({ body: 'Failed to connect', status: 500 }));
  return { restore: () => page.unroute(READS) };
};

// Hides or shows the tab, in the order `states` lists. Showing it refreshes
// the page at once, and a hidden tab has no refresh ticks.
const setHidden = async (page: Page, states: readonly boolean[]) => {
  await page.evaluate((hiddenStates) => {
    for (const hidden of hiddenStates) {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  }, states);
};
const refreshNow = (page: Page) => setHidden(page, [true, false]);
const stopRefreshing = (page: Page) => setHidden(page, [true]);

const mainText = async (page: Page) => (await page.locator('main').last().textContent()) ?? '';

const focusedTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? 'none');

// The page's readings and its navigation through a failed refresh, Retry
// while it still fails, and Retry from the keyboard once the server answers
// again, which leaves focus on the page's title.
const rideOutRefresh = async (path: string, width: number) => {
  const page = await open(path, width, 'dark');
  const before = await mainText(page);
  // The header's counts and the bottom bar, with the Services badge.
  const bars = async () =>
    `${(await page.locator('header').first().textContent()) ?? ''} | ${(await page.locator('nav').last().textContent()) ?? ''}`;
  const barsBefore = await bars();
  assert(before.trim() !== '', `${path} shows readings before the outage`);
  // A mark on the page's main element, which a remount would lose.
  await page
    .locator('main')
    .last()
    .evaluate((main) => {
      main.dataset.kept = 'yes';
    });
  const { restore } = await outage(page);
  await refreshNow(page);
  await page.waitForSelector(REFRESHED);
  assert.equal(
    await page.locator('main').last().getAttribute('data-kept'),
    'yes',
    `${path} stays mounted`,
  );
  assert.equal(await mainText(page), before, `${path} keeps its readings`);
  assert(await page.getByText(/Last updated at \S/u).isVisible(), `${path} dates the readings`);
  assert.equal(await bars(), barsBefore, `${path} keeps the header's counts and navigation`);
  assert.equal(await page.locator(LOAD_FAILED).count(), 0, `${path} is not a full-page error`);
  const retry = page.getByRole('button', { name: 'Retry' });
  await retry.click();
  await page.getByRole('button', { name: 'Retry' }).waitFor();
  assert(await page.locator(REFRESHED).isVisible(), `${path} still says the refresh failed`);
  await restore();
  await page.getByRole('button', { name: 'Retry' }).press('Enter');
  await page.locator(REFRESHED).waitFor({ state: 'detached' });
  assert((await mainText(page)).trim() !== '', `${path} shows readings after Retry`);
  const focused = await focusedTag(page);
  assert(['H1', 'MAIN'].includes(focused), `${path} leaves focus on the page, not ${focused}`);
  await page.context().close();
};

// Agents, a project picked there, its page, then a Session, each opened by its
// link; then another Session, never read in this tab, while the server fails,
// which shows the keeper mending the bridge. Try again from the keyboard while
// it still fails leaves focus on the scene's title, and once it answers, on the
// Session's.
const agentsToSession = async (width: number) => {
  const page = await open('/agents?range=30d', width, 'light');
  await page.locator('a[href*="pick="]').first().click();
  await page.locator('a[href^="/projects/"]').first().click();
  await page.waitForURL(/\/projects\//u);
  const name = new URL(page.url()).pathname.split('/')[2] ?? '';
  const project = new RegExp(`^${decodeURIComponent(name)}$`, 'u');
  await opened(page, project);
  // A Session's row link, not its lane bar, which a neighboring bar can cover.
  const session = page.locator('a[href*="/sessions/"]:not([data-lane-row])').first();
  const href = await session.getAttribute('href');
  assert(href !== null, 'a project lists a Session');
  const other = page
    .locator(`a[href*="/sessions/"]:not([data-lane-row], [href="${href}"])`)
    .first();
  await session.click();
  await page.waitForURL(/\/sessions\//u);
  await opened(page, /^Agents \//u);
  assert((await mainText(page)).trim() !== '', 'the Session opens');
  await page.goBack();
  await page.waitForURL(/\/projects\//u);
  // Back reloads the project in the background; let it land before the outage.
  await opened(page, project);
  const { restore } = await outage(page);
  await other.click();
  await opened(page, /^Couldn’t load this page$/u);
  assert(await page.getByRole('navigation').first().isVisible(), 'the layout stays up');
  const tryAgain = page.getByRole('button', { name: 'Try again' });
  await tryAgain.press('Enter');
  await opened(page, /^Couldn’t load this page$/u);
  assert.equal(await focusedTag(page), 'H1', 'a Try again that fails leaves focus on its title');
  await restore();
  await tryAgain.press('Enter');
  await opened(page, /^Agents \//u);
  assert((await mainText(page)).trim() !== '', 'Try again opens the Session');
  const focused = await focusedTag(page);
  assert(['H1', 'MAIN'].includes(focused), `Try again leaves focus on the page, not ${focused}`);
  await page.context().close();
};

// Jobs, read before the outage and opened again from the bar during it. The router can
// draw the earlier readings until its read fails, and the failure that replaces them has
// to take the focus over from their title.
const reopenDuringOutage = async (width: number) => {
  const page = await open('/services', width, 'dark');
  const go = async (path: string, title: RegExp) => {
    await page.evaluate((to) => {
      const link = document.querySelector<HTMLAnchorElement>(`a[href="${to}"]`);
      link?.focus();
      link?.click();
    }, path);
    await opened(page, title);
  };
  const elsewhere = width < 1024 ? '/agents' : '/jobs';
  const title = width < 1024 ? /^Agents$/u : /^Jobs$/u;
  await go(elsewhere, title);
  await page.goBack();
  await opened(page, /^Services$/u);
  await outage(page);
  await go(elsewhere, /^Couldn’t load this page$/u);
  assert.equal(
    await focusedTag(page),
    'H1',
    'the failure takes the focus from the page it replaced',
  );
  await page.context().close();
};

// Another System, or another range, opened from a page's own links while the
// server fails. The router calls this load a stay, but the address is another
// one, never read in this tab, so no readings belong to it: the page must show
// the load failure, never the last address's readings under the new one.
const stayElsewhere = async (path: string, link: string, width: number) => {
  const page = await open(path, width, 'dark');
  const before = await mainText(page);
  const { restore } = await outage(page);
  const target = page.locator(link).first();
  const href = await target.getAttribute('href');
  assert(href !== null, `${path} links ${link}`);
  const from = page.url();
  await target.click();
  await page.waitForURL((url) => url.href !== from);
  await page.waitForSelector(`${LOAD_FAILED}, ${REFRESHED}`, { timeout: 15_000 }).catch(() => {});
  const loadFailed = (await page.locator(LOAD_FAILED).count()) > 0;
  const shown = loadFailed ? '' : await mainText(page);
  const heading = (await page.locator('h1').allTextContents()).join(' ');
  const named = decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');
  assert(
    loadFailed || (path.startsWith('/systems/') && heading === named),
    `${path} → ${href} shows the load failure or readings for ${href}, not ${path}'s (heading "${heading}", ${shown === before ? 'same readings as before' : 'other readings'})`,
  );
  await restore();
  await page.context().close();
};

// The header's reads that carry no payload, the Services count and the Hub
// version, fail while every read with a payload succeeds, including the page's
// and the header's fleet glance. The header keeps its counts, and the refresh
// line dates them; Retry once they answer removes it.
const headerOutage = async (path: string, width: number) => {
  const page = await open(path, width, 'dark');
  const header = async () => (await page.locator('header').first().textContent()) ?? '';
  const before = await header();
  await page.route(READS, (route) =>
    new URL(route.request().url()).searchParams.has('payload')
      ? route.fallback()
      : route.fulfill({ body: 'canceling statement due to statement timeout', status: 500 }),
  );
  await refreshNow(page);
  await page.waitForSelector(REFRESHED);
  assert.equal(await header(), before, `${path} keeps the header's counts`);
  assert(await page.getByText(/Last updated at \S/u).isVisible(), `${path} dates the header`);
  await page.unroute(READS);
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.locator(REFRESHED).waitFor({ state: 'detached' });
  await page.context().close();
};

// Resolves once the router has no read running: no load, and no match
// reloading in the background.
const readsDone = (page: Page) =>
  page.waitForFunction(() => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- TanStack Router keeps its router there, with this state.
    const { __TSR_ROUTER__: router } = globalThis as unknown as {
      __TSR_ROUTER__?: {
        state: { isLoading: boolean; matches: readonly { isFetching: false | string }[] };
      };
    };
    return (
      router !== undefined &&
      !router.state.isLoading &&
      router.state.matches.every((match) => match.isFetching === false)
    );
  });

// A page whose refresh failed, left during the outage and opened again by
// Back once the server answers: the reads that open it succeed, so it shows
// no refresh line. The tab stops its refresh ticks, so only those reads can
// take the line away.
const returnAfterRecovery = async () => {
  const page = await open('/jobs', 1440, 'dark');
  const { restore } = await outage(page);
  await refreshNow(page);
  await page.waitForSelector(REFRESHED);
  await stopRefreshing(page);
  await page.locator('header a[href^="/services"]').first().click();
  await page.waitForSelector(LOAD_FAILED);
  await readsDone(page);
  await restore();
  await page.goBack();
  await page.waitForURL(/\/jobs/u);
  await page
    .locator(REFRESHED)
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {
      throw new Error('/jobs read again still shows the refresh line');
    });
  await page.context().close();
};

// The landing page reads only the layout its width shows. Crossing 1024 px
// during the outage needs the other layout, never read: the page shows the
// load failure, not an empty page, and Try again opens it once reads answer.
const crossLayout = async (from: number, to: number) => {
  const page = await open('/', from, 'dark');
  assert((await mainText(page)).trim() !== '', `/ at ${String(from)} px shows readings`);
  const { restore } = await outage(page);
  await page.setViewportSize({ height: 900, width: to });
  await page.waitForSelector(LOAD_FAILED, { timeout: 15_000 });
  await restore();
  await page.getByRole('button', { name: 'Try again' }).press('Enter');
  await page.locator(LOAD_FAILED).waitFor({ state: 'detached' });
  const title = to >= 1024 ? 'Fleet' : 'Home';
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
  await page.context().close();
};

// Resolves once the page has had `count` answers to its server reads.
const answers = (page: Page, count: number) =>
  // oxlint-disable-next-line promise/avoid-new -- counts responses as they arrive.
  new Promise<void>((resolve) => {
    let seen = 0;
    const onResponse = (response: Response) => {
      if (response.url().includes('/_serverFn/')) {
        seen += 1;
        if (seen === count) {
          page.off('response', onResponse);
          resolve();
        }
      }
    };
    page.on('response', onResponse);
  });

// A range read in the browser, then another read and refreshed three minutes
// later, whose next refresh fails. Back to the first range during the outage
// shows its cached readings, so the line gives their time, not the newer
// header's. The page's clock runs ahead of the server's, so the times the
// server rendered come before every time it sets.
const datedCachedReadings = async () => {
  const MINUTE = 60_000;
  // The page's own read and the header's three.
  const REFRESH_READS = 4;
  const start = (Math.floor(Date.now() / MINUTE) + 5) * MINUTE + 5000;
  const page = await open('/activity?range=7d', 1440, 'dark', start);
  for (const range of ['24h', '30d']) {
    const read = answers(page, 1);
    // oxlint-disable-next-line no-await-in-loop -- each range opens from the last.
    await page.locator(`a[href*="range=${range}"]`).first().click();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await read;
  }
  await page.clock.setSystemTime(start + 3 * MINUTE);
  const refreshed = answers(page, REFRESH_READS);
  await refreshNow(page);
  await refreshed;
  const { restore } = await outage(page);
  await refreshNow(page);
  await page.waitForSelector(REFRESHED);
  await page.goBack();
  await page.waitForURL(/range=24h/u);
  // The 24h readings show from the router's cache while their read fails.
  const readAt = new Date(start).toISOString().slice(11, 16);
  await page
    .getByText(`Last updated at ${readAt}`)
    .waitFor({ timeout: 5000 })
    .catch(async () => {
      const shown = await page.getByText(/Last updated at \S/u).textContent();
      throw new Error(`the line dates the 24h readings, read at ${readAt}, as "${shown ?? ''}"`);
    });
  assert.equal(await page.locator(LOAD_FAILED).count(), 0, 'the 24h readings stay on screen');
  await restore();
  await page.context().close();
};

// An address no page answers: the keeper's 404 with a way to the overview.
const unknownAddress = async () => {
  const page = await open('/servcies', 1440, 'dark');
  assert(await page.getByRole('heading', { name: 'Page not found' }).isVisible());
  await page.getByRole('link', { name: 'Go to overview' }).click();
  await page.waitForURL(new URL('/', origin).href.replace(/\/$/u, '/**'));
  await page.context().close();
};

// The first open Condition the Activity list links to.
const conditionPath = async () => {
  const page = await open('/activity', 1440, 'dark');
  const href = await page.locator('a[href*="/conditions/"]').first().getAttribute('href');
  await page.context().close();
  assert(href !== null, 'Activity links a Condition');
  return href;
};

const condition = await conditionPath();
const cases: Record<string, () => Promise<void>> = {
  'A refresh whose header reads alone fail on /jobs at 1440 px': () => headerOutage('/jobs', 1440),
  'Agents, a project and a Session, and Try again after a failed open': () => agentsToSession(1440),
  'An unknown address': unknownAddress,
  'Back to a cached range during the outage dates its own readings': datedCachedReadings,
  'Back to a page read again after the outage ends, at 1440 px': returnAfterRecovery,
  'Crossing 1024 px down during the outage on /': () => crossLayout(1180, 820),
  'Crossing 1024 px up during the outage on /': () => crossLayout(768, 1024),
};
for (const width of [390, 1440]) {
  cases[`A page read before the outage and opened again during it at ${String(width)} px`] = () =>
    reopenDuringOutage(width);
  cases[`Another System opened from a System during the outage at ${String(width)} px`] = () =>
    stayElsewhere('/systems/server-1', 'a[href^="/systems/gateway-1"]', width);
  cases[`Another range on Activity during the outage at ${String(width)} px`] = () =>
    stayElsewhere('/activity?range=24h', 'a[href*="range=30d"]', width);
}
for (const width of [390, 1440]) {
  for (const path of ['/', '/jobs', '/services', '/activity', '/systems/server-1', condition]) {
    cases[`A failed refresh on ${path} at ${String(width)} px`] = () => rideOutRefresh(path, width);
  }
}

let failed = 0;
try {
  for (const [name, check] of Object.entries(cases)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one browser page at a time keeps the server's load even.
      await check();
      console.log(`✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`✗ ${name}\n  ${String(error).replaceAll('\n', '\n  ')}`);
    }
  }
} finally {
  await browser.close();
}
process.exitCode = failed === 0 ? 0 : 1;
