// Check the dialogs that change what the Hub holds, on the production build in front
// of a disposable Hub, in a real browser. Each task opens from its own button, takes
// some typing and is cancelled, at each review width and in both themes. The check
// fails if anything on the page moves, if the dialog has the wrong shape for the width
// or passes its edge, if a target is under 44 px, or if focus does not return to the
// button. Then each task is done for real, on a phone and on a desktop, and the check
// fails if focus is lost or the notice is cut off. Pass the dashboard's URL and an
// approval code for one browser. A directory as a third value keeps a picture of each.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';
import type { BrowserContext, BrowserContextOptions, Locator, Page } from 'playwright-core';

import { APPEARANCE_KEY } from '../src/lib/appearance.ts';

const [origin, code, pictures] = process.argv.slice(2);
assert(origin && code, 'Pass the URL of a seeded dashboard and an approval code.');

type Shape = 'center' | 'side';
type Task = {
  // The button that opens it, by its accessible name.
  button: RegExp;
  // What to do inside before it is cancelled.
  act?: (page: Page) => Promise<void>;
  path: string;
  shape: Shape;
};

const fill = (label: string | RegExp, text: string) => async (page: Page) =>
  page.getByRole('dialog').getByLabel(label).fill(text);

const tasks = ({ client, device }: { client: string; device: string }): Record<string, Task> => ({
  'add a client': {
    act: fill('Client name', 'second-agent'),
    button: /^Add client$/u,
    path: '/access',
    shape: 'center',
  },
  'change a price override': {
    act: retype('2026-12-01'),
    button: /^Change/u,
    path: '/hub/settings/prices?item=model~claude-opus-5-5',
    shape: 'side',
  },
  'change delivery': {
    act: retype('https://ntfy.example.com'),
    button: /^Change channel$/u,
    path: '/hub/settings/delivery?item=channel',
    shape: 'side',
  },
  'change disk limits': {
    act: retype('71'),
    button: /^Change disk limits$/u,
    path: '/hub/settings/limits?item=disk',
    shape: 'side',
  },
  'change grants': {
    // Put back, because a draft that is left may show on the page.
    act: async (page) => {
      const box = page.getByRole('dialog').getByRole('checkbox').first();
      await box.click();
      await box.click();
    },
    button: /^Change grants$/u,
    path: client,
    shape: 'side',
  },
  'change retention': {
    act: retype('30'),
    button: /^Change/u,
    path: '/hub/settings/retention?item=raw',
    shape: 'side',
  },
  'change the price source': {
    button: /^Change price source$/u,
    path: '/hub/settings/prices?item=source',
    shape: 'side',
  },
  'delete kept transcripts': {
    button: /^Delete its transcripts/u,
    path: '/collectors?system=laptop-0',
    shape: 'center',
  },
  'issue a code for a new System': {
    act: fill('System name', 'server-9'),
    button: /^Issue code for a new System$/u,
    path: '/collectors',
    shape: 'center',
  },
  'price another model': {
    act: fill('Model id', 'some-model'),
    button: /^Price another model$/u,
    path: '/hub/settings/prices',
    shape: 'center',
  },
  'purge a System': {
    act: (page) => page.getByRole('dialog').getByRole('checkbox').click(),
    button: /^Purge build-2/u,
    path: '/collectors?system=build-2',
    shape: 'center',
  },
  'rename a device': {
    act: fill('Name', 'Renamed browser'),
    button: /^Rename/u,
    path: device,
    shape: 'center',
  },
  'replace a token': { button: /^Replace token$/u, path: client, shape: 'center' },
  'revoke a client': { button: /^Revoke client$/u, path: client, shape: 'center' },
  'revoke a device': { button: /^Revoke (?!client)/u, path: device, shape: 'center' },
  'silence a System': {
    act: fill('Or another length', '45m'),
    button: /^(Silence alerts|Change silence)$/u,
    path: '/systems/server-1',
    shape: 'center',
  },
  'turn delivery off': {
    button: /^Turn delivery off$/u,
    path: '/hub/settings/delivery?item=channel',
    shape: 'center',
  },
  'unpair a System': {
    button: /^Unpair build-1$/u,
    path: '/collectors?system=build-1',
    shape: 'center',
  },
});

// Types over what the first field of the dialog on top holds, then puts it back,
// because a draft that is left may show on the page.
const retype = (text: string) => async (page: Page) => {
  const field = page.getByRole('dialog').getByRole('textbox').first();
  const held = await field.inputValue();
  await field.fill(text);
  await field.fill(held);
};

const WIDTHS = [390, 768, 1024, 1440];
const THEMES = ['dark', 'light'] as const;
const HEIGHT = 844;
// A phone's screen takes touch, which makes the dialog a sheet that can be swiped away.
const screenOf = (width: number) => ({
  viewport: { height: HEIGHT, width },
  ...(width < 640 && { hasTouch: true, isMobile: true }),
});

const browser = await chromium.launch();
const errors: string[] = [];
const newVisitor = async (options: BrowserContextOptions = {}) => {
  const visitor = await browser.newContext(options);
  visitor.setDefaultTimeout(8000);
  visitor.on('weberror', (error) => errors.push(error.error().message));
  return visitor;
};
const context = await newVisitor();

// Approves the browser of `context` and answers the path of its device.
const approveBrowser = async (visitor: BrowserContext, value: string, name: string) => {
  const page = await visitor.newPage();
  await page.goto(new URL('/access/approve', origin).href, { waitUntil: 'networkidle' });
  await page.getByLabel('Approval code').fill(value);
  await page.getByLabel('Name for this device').fill(name);
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await page.getByText('This browser is approved as').waitFor();
  await page.close();
};

// Where everything on the page stands, leaving out what lies over it.
const places = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main *, header *')]
      .filter(
        (each) =>
          each.closest('[role="dialog"], [data-slot^="dialog"], [data-slot^="toast"]') === null,
      )
      .map((each) => {
        const box = each.getBoundingClientRect();
        return `${each.tagName} ${[box.x, box.y, box.width, box.height].map(Math.round).join(' ')}`;
      }),
  );

const assertStill = async (page: Page, before: readonly string[], when: string) => {
  const after = await places(page);
  const moved = after.flatMap((place, index) =>
    place === before[index] ? [] : [`${before[index] ?? 'nothing'} -> ${place}`],
  );
  assert(
    before.length > 0 && moved.length === 0 && after.length === before.length,
    `${when} moves ${String(moved.length)} parts of the page: ${moved.slice(0, 4).join('; ')}`,
  );
};

const dialogTop = (page: Page) =>
  page.evaluate(() => document.querySelector('[role="dialog"]')?.getBoundingClientRect().top);

const atRest = async (page: Page, last?: number): Promise<void> => {
  await page.waitForTimeout(80);
  const now = await dialogTop(page);
  if (now !== last) {
    await atRest(page, now);
  }
};

// Waits for what moves by itself. A sheet's animations follow its scroll and never end,
// so for one it waits until the dialog holds still.
const settled = async (page: Page) => {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(({ timeline }) => timeline instanceof DocumentTimeline)
        .map((animation) => animation.finished),
    ),
  );
  await atRest(page);
};

const shapeOf = async (page: Page, width: number): Promise<Shape | 'sheet'> => {
  const box = await page.getByRole('dialog').boundingBox();
  assert(box, 'the dialog has a box');
  assert(box.x >= 0 && box.x + box.width <= width + 1, 'the dialog fits the width');
  assert(box.y >= 0 && box.y + box.height <= HEIGHT + 1, 'the dialog fits the height');
  if (box.width === width && Math.round(box.y + box.height) === HEIGHT) {
    return 'sheet';
  }
  return Math.round(box.x + box.width) === width && Math.round(box.height) === HEIGHT
    ? 'side'
    : 'center';
};

const expected = (shape: Shape, width: number) => {
  if (width < 640) {
    return 'sheet';
  }
  return shape === 'side' && width >= 1024 ? 'side' : 'center';
};

const keepPicture = async (page: Page, name: string) => {
  if (pictures !== undefined) {
    await page.screenshot({ path: `${pictures}/${name.replaceAll(' ', '-')}.png` });
  }
};

const check = async (name: string, task: Task, width: number, theme: string) => {
  // A visitor of its own, since pages of one visitor share the stored appearance.
  const visitor = await newVisitor({
    storageState: await context.storageState(),
    ...screenOf(width),
  });
  await visitor.addInitScript(
    ({ key, value }) => {
      // The blank first document of a page has no storage.
      if (location.protocol.startsWith('http')) {
        localStorage.setItem(key, value);
      }
    },
    { key: APPEARANCE_KEY, value: theme },
  );
  const page = await visitor.newPage();
  await page.goto(new URL(task.path, origin).href, { waitUntil: 'networkidle' });
  const button = page.getByRole('button', { name: task.button }).and(page.locator(':visible'));
  await button.first().scrollIntoViewIfNeeded();
  const before = await places(page);

  await button.first().press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await settled(page);
  await assertStill(page, before, 'opening');
  assert.equal(await shapeOf(page, width), expected(task.shape, width));
  await task.act?.(page);
  await assertStill(page, before, 'typing');
  await keepPicture(page, `${name} ${String(width)} ${theme}`);
  const small = await dialog
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons
        .filter((each) => each.getBoundingClientRect().height < 44)
        .map((each) => each.textContent),
    );
  assert.deepEqual(small, [], 'every button in the dialog is 44 px tall');

  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await settled(page);
  await assertStill(page, before, 'cancelling');
  assert(
    await button.first().evaluate((each) => each === document.activeElement),
    'focus returns to the button',
  );
  await visitor.close();
};

// After a change is done: its notice is whole on the screen, and focus stands on
// something the person can see, named in the answer.
const landed = async (page: Page, notice: RegExp | undefined) => {
  // A question can stand over the dialog that asked it, and both close.
  await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);
  if (notice !== undefined) {
    const told = page.locator('[data-slot="toast"]').filter({ hasText: notice });
    await told.waitFor();
    await settled(page);
    const box = await told.boundingBox();
    const { height, width } = page.viewportSize()!;
    assert(
      box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `the notice ${String(notice)} is whole on the screen`,
    );
  }
  await settled(page);
  const at = await page.evaluate(() => {
    const element = document.activeElement;
    return element === null || element === document.body || !element.checkVisibility()
      ? undefined
      : `${element.tagName} ${element.textContent}`;
  });
  assert(at, `focus is kept after ${String(notice)}`);
  return at;
};

// One person's work from start to end at one width, each change sent to the Hub.
const work = async (width: number) => {
  const visitor = await newVisitor({
    storageState: await context.storageState(),
    ...screenOf(width),
  });
  const page = await visitor.newPage();
  const visit = (path: string) =>
    page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
  const press = (name: RegExp | string, within: Locator | Page = page) =>
    within.getByRole('button', { name }).and(page.locator(':visible')).first().press('Enter');
  const dialog = page.getByRole('dialog').last();
  const steps: string[] = [];
  const step = async (name: string, notice?: RegExp) => {
    steps.push(`  ${name}: focus on ${await landed(page, notice)}`);
    await keepPicture(page, `after ${name} ${String(width)}`);
  };
  const client = `agent-${String(width)}-${code.slice(0, 4).toLowerCase()}`;

  await visit('/access');
  await press('Add client');
  await dialog.getByLabel('Client name').fill(client);
  await press('Add client', dialog);
  await press('Done', dialog);
  await step('adding a client');

  // Adding a client opens it.
  await press('Change grants');
  await dialog.getByRole('checkbox').first().click();
  await press('Save grants', dialog);
  await step('changing grants', /Grants of/u);
  await press('Replace token');
  await press('Replace token', dialog);
  await page.getByText('Put it in the client’s configuration').waitFor();
  await press('Done', dialog);
  await step('replacing a token');
  await press('Revoke client');
  await press('Revoke client', dialog);
  await step('revoking a client', /revoked\./u);

  await visit('/access');
  await press('Approve another device');
  await press('Withdraw code', dialog);
  await dialog.getByText('Withdraw this code?').waitFor();
  await press('Withdraw code', dialog);
  await step('withdrawing a code', /withdrawn/u);

  await press('Approve another device');
  const value = await dialog
    .getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/u)
    .first()
    .textContent();
  const other = await newVisitor();
  const name = `Other ${client}`;
  await approveBrowser(other, value ?? '', name);
  await other.close();
  await press('Done', dialog);
  await step('approving another device');
  await visit('/access');
  if (width < 1024) {
    await page.getByRole('link', { name: new RegExp(name, 'u') }).click();
    await press('Revoke device');
  } else {
    await press(`Revoke ${name}`);
  }
  await press('Revoke device', dialog);
  await step('revoking a device', /revoked\./u);

  await visit(`/systems/${width < 1024 ? 'server-1' : 'workstation-1'}`);
  await press('Silence alerts');
  await press(/^Silence for/u, dialog);
  await step('silencing a System', /is silent until/u);
  await press('Change silence');
  await press('Clear silence now', dialog);
  await dialog.getByText('Clear the silence on').waitFor();
  await press('Clear silence', dialog);
  await step('clearing a silence', /Silence cleared/u);
  await visitor.close();
  return steps;
};

await approveBrowser(context, code, `Dialog check ${code}`);
const setUp = await context.newPage();
await setUp.goto(new URL('/access', origin).href, { waitUntil: 'networkidle' });
await setUp.getByRole('button', { name: 'Add client' }).click();
await setUp.getByLabel('Client name').fill(`agent-${code.toLowerCase()}`);
await setUp.getByRole('dialog').getByRole('button', { name: 'Add client' }).click();
await setUp.getByRole('button', { name: 'Done' }).click();
const pathOf = async (page: Page, name: string, kind: string) => {
  const href = await page
    .locator(`a[href*="/access/${kind}/"]`)
    .filter({ hasText: name })
    .first()
    .getAttribute('href');
  assert(href, `the page links ${name}`);
  return href;
};
const TASKS = tasks({
  client: await pathOf(setUp, `agent-${code.toLowerCase()}`, 'clients'),
  device: await pathOf(setUp, `Dialog check ${code}`, 'devices'),
});
await setUp.close();

// The runs only read and cancel, so one task's widths and themes run together.
const RUNS = WIDTHS.flatMap((width) => THEMES.map((theme) => ({ theme, width })));
let failed = 0;
const waiting = Object.entries(TASKS);
const checkWaiting = async (): Promise<void> => {
  const [name, task] = waiting.shift() ?? [];
  if (name === undefined || task === undefined) {
    return;
  }
  const results = await Promise.allSettled(
    RUNS.map(({ theme, width }) => check(name, task, width, theme)),
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failed += 1;
      const { theme, width } = RUNS[index]!;
      console.error(
        `FAIL ${name}, ${String(width)} px, ${theme}: ${String(result.reason).split('\n').slice(0, 4).join(' ').slice(0, 500)}`,
      );
    }
  });
  console.log(`checked: ${name}`);
  await checkWaiting();
};
// Two tasks at a time, so a slow machine keeps up.
await Promise.all([checkWaiting(), checkWaiting()]);
for (const width of [390, 1440]) {
  try {
    // oxlint-disable-next-line no-await-in-loop -- both would change the same lists.
    console.log([`done for real at ${String(width)} px`, ...(await work(width))].join('\n'));
  } catch (error) {
    failed += 1;
    console.error(`FAIL done for real at ${String(width)} px: ${String(error).slice(0, 900)}`);
  }
}
assert.deepEqual(errors, [], 'no page threw');
await browser.close();
process.exit(failed === 0 ? 0 : 1);
