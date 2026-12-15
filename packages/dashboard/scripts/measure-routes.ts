// Measure what each pilot route loads in a cold browser: scripts, stylesheets
// and fonts, as sent, decoded and gzipped at level 9 (the server may send them
// uncompressed), and any console warning or error the page logs while it
// hydrates.
import assert from 'node:assert/strict';

import { chromium } from 'playwright-core';

const origin = process.argv[2];
assert(origin, 'Pass the URL of a seeded dashboard build.');

// The routes the UI SDK pilot touches, and two it should leave alone.
const ROUTES = [
  '/services',
  '/services?status=down&system=server-1',
  '/systems/workstation-1/sessions/claude-code/claude-code/api-lanes?tab=trace',
  '/activity',
  '/agents',
  '/',
];
const KINDS = ['script', 'stylesheet', 'font'] as const;
type Kind = (typeof KINDS)[number];
type Cost = { count: number; decoded: number; gzipped: number; transferred: number };

const none = (): Cost => ({ count: 0, decoded: 0, gzipped: 0, transferred: 0 });

const browser = await chromium.launch();
const kib = (bytes: number) => (bytes / 1024).toFixed(1);

const measure = async (path: string) => {
  const context = await browser.newContext({ viewport: { height: 844, width: 1440 } });
  const page = await context.newPage();
  const messages: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') {
      messages.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => messages.push(`pageerror: ${error.message}`));
  const pending: Promise<void>[] = [];
  const costs: Record<Kind, Cost> = { font: none(), script: none(), stylesheet: none() };
  page.on('response', (response) => {
    const kind = KINDS.find((known) => known === response.request().resourceType());
    if (kind === undefined) {
      return;
    }
    pending.push(
      (async () => {
        const [sizes, body] = await Promise.all([response.request().sizes(), response.body()]);
        costs[kind].count += 1;
        costs[kind].transferred += sizes.responseBodySize;
        costs[kind].decoded += body.length;
        // oxlint-disable-next-line node/no-sync -- Bun's in-memory gzip, not a blocking file call.
        costs[kind].gzipped += Bun.gzipSync(new Uint8Array(body), { level: 9 }).length;
      })(),
    );
  });
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle' });
  await Promise.all(pending);
  await context.close();
  return { costs, messages };
};

try {
  console.log('route | scripts (n, KiB sent / decoded / gzip) | styles | fonts | warnings');
  for (const path of ROUTES) {
    // oxlint-disable-next-line no-await-in-loop -- one cold page at a time keeps timings apart.
    const { costs, messages } = await measure(path);
    const cells = KINDS.map(
      (kind) =>
        `${String(costs[kind].count)}, ${kib(costs[kind].transferred)} / ${kib(costs[kind].decoded)} / ${kib(costs[kind].gzipped)}`,
    );
    console.log(`${path} | ${cells.join(' | ')} | ${String(messages.length)}`);
    for (const message of messages) {
      console.log(`  ${message}`);
    }
  }
} finally {
  await browser.close();
}
