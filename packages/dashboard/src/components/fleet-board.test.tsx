import { describe, expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';

import { axisBreaks } from '../lib/axis-breaks.ts';
import type { Actionable } from '../lib/home.ts';
import type {
  DiskOutlook,
  FleetAgents,
  FleetBoard,
  FleetJob,
  FleetSystemRow,
  ProjectCost,
  FleetView,
} from '../server/fleet-board-types.ts';
import type { Pin } from './activity-list.tsx';
import { AxisBreaks } from './axis-track.tsx';
import { FleetBoardView } from './fleet-board.tsx';
import type { BoardExpansion } from './fleet-board.tsx';
import { LABELS_OVER_MARKS } from './plot-scale.tsx';

const NOW = Date.UTC(2026, 11, 18, 14, 0);
const HOUR = 3_600_000;
const FROM = NOW - 6 * HOUR;

const cpu = Array.from({ length: 72 }, (_, index) => ({
  average: 20 + (index % 7),
  high: 40,
  low: 5,
  t: FROM + index * 300_000,
}));

const row = (name: string, more: Partial<FleetSystemRow> = {}): FleetSystemRow => ({
  asleep: false,
  cpu,
  cpuLimitPercent: undefined,
  disk: { mount: '/', totalBytes: 100, usedBytes: 40, usedPercent: 40 },
  gaps: [],
  jobs: { due: 0, failing: 0, ok: 1, overdue: 0, total: 1, unknown: 0 },
  lastSeenAt: NOW - 5000,
  latest: { cpuBusyPercent: 23, current: true, memoryUsedPercent: 51, t: NOW - 5000 },
  levels: {},
  memoryLimitPercent: undefined,
  name,
  open: { alert: 0, warning: 0 },
  projects: { names: [], omitted: 0 },
  services: { down: 0, lastKnown: 0, restarted: 0, total: 2, unknown: 0, up: 2 },
  silence: undefined,
  sleeps: false,
  status: 'up',
  stretches: undefined,
  ...more,
});

const failing = (system: string, subject: string): Actionable => ({
  checkedAt: NOW,
  conditionId: `${system}-${subject}`,
  evidence: 'current',
  firstDetected: NOW - HOUR,
  job: undefined,
  kind: 'job_failing',
  latestRun: undefined,
  level: 'alert',
  reason: 'exit 1',
  subject,
  system,
  unpaired: false,
});

const job = (system: string, name: string): FleetJob => ({
  at: NOW - HOUR,
  exitStatus: 0,
  lastRunAt: NOW - HOUR,
  lastSuccess: { at: NOW - HOUR, kind: 'at' },
  name,
  state: 'ok',
  system,
});

const project = (name: string, usd: number): ProjectCost => ({
  pricedCostUsd: usd,
  project: name,
  requests: 3,
  running: false,
  unpricedRequests: 0,
});

const outlook = (system: string, mount: string, more: Partial<DiskOutlook> = {}): DiskOutlook => ({
  asOf: NOW,
  forecast: { kind: 'none', reason: 'not-growing' },
  fromNewestReading: false,
  level: undefined,
  mount,
  spanMs: 7 * 24 * HOUR,
  system,
  totalBytes: 100,
  usedBytes: 50,
  usedPercent: 50,
  ...more,
});

const agents: FleetAgents = {
  latestRequestAt: NOW - HOUR,
  omitted: { projects: 0, totals: { pricedCostUsd: 0, requests: 0, unpricedRequests: 0 } },
  projects: [project('heimdall', 4.2)],
  running: 0,
  timeZone: 'UTC',
  today: { pricedCostUsd: 4.2, requests: 3, unpricedRequests: 0 },
  usualByNow: undefined,
};

const quiet = (more: Partial<FleetBoard> = {}): FleetBoard => ({
  agents,
  deliveryFailingSince: undefined,
  disks: { omitted: 0, outlook: [outlook('server-1', '/')], withoutForecast: 1 },
  exceptions: { omitted: 0, shown: [] },
  from: FROM,
  jobs: { omitted: 0, recent: [job('server-1', 'backup')] },
  now: NOW,
  summary: {
    jobs: { due: 0, failing: 0, ok: 1, overdue: 0, total: 1, unknown: 0 },
    open: { alert: 0, note: 2, warning: 0 },
    running: 0,
    services: { down: 0, lastKnown: 0, restarted: 3, total: 2, unknown: 0, up: 2 },
    systems: { asleep: 0, neverSeen: 0, paired: 1, reporting: 1, stale: 0 },
  },
  systems: [row('server-1')],
  unpaired: [],
  unpairedCount: 0,
  ...more,
});

const render = async (
  board: FleetBoard,
  expanded: BoardExpansion = { disks: false, exceptions: false },
  trends?: { pin: Pin | undefined; view: FleetView },
) => {
  const root = createRootRoute({ component: Outlet });
  const paths = [
    '/activity',
    '/agents',
    '/hub',
    '/jobs',
    '/projects/$name',
    '/systems/$name',
    '/systems/$name/conditions/$id',
    '/systems/$name/services/$service',
  ].map((path) => createRoute({ getParentRoute: () => root, path }));
  const page = createRoute({
    component: () => (
      <FleetBoardView
        board={board}
        expanded={expanded}
        footer={null}
        onPin={() => undefined}
        pin={trends?.pin}
        showUnpaired={false}
        view={trends?.view ?? 'systems'}
      />
    ),
    getParentRoute: () => root,
    path: '/',
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [trends?.view === 'trends' ? '/?view=trends' : '/'],
    }),
    routeTree: root.addChildren([page, ...paths]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const sparkOf = (html: string, name: string) => {
  const start = html.indexOf(`>${name}</a>`);
  const cell = html.slice(start, html.indexOf('</tr>', start));
  return {
    level: /data-cpu-level="([a-z]+)"/u.exec(cell)?.[1],
    strokes: [...cell.matchAll(/stroke="([^"]+)"/gu)].map(([, stroke]) => stroke),
  };
};

// The style of each element in `html` that carries `attribute`, in order.
const placed = (html: string, attribute: string) =>
  [...html.matchAll(new RegExp(`<div[^>]*${attribute}[^>]*>`, 'gu'))].map(
    ([tag]) => /style="([^"]*)"/u.exec(tag)?.[1],
  );

// The Trends lane of `name`: its markup up to the next lane.
const laneOf = (html: string, name: string) => {
  const start = html.indexOf(`data-trend-lane="${name}"`);
  const end = html.indexOf('data-trend-lane=', start + 1);
  return html.slice(start, end === -1 ? undefined : end);
};

// A board in Trends: a laptop asleep after missing Reports, a System never
// heard from, and one whose Session began before the six hours.
const trendsBoard = () =>
  quiet({
    exceptions: {
      omitted: 0,
      shown: [{ item: failing('server-1', 'backup'), lastSuccess: undefined }],
    },
    systems: [
      row('laptop-1', {
        asleep: true,
        gaps: [
          { from: NOW - 4 * HOUR, to: NOW - 3 * HOUR },
          { from: NOW - 2 * HOUR - 20 * 60_000, to: NOW - 5 * 60_000 },
        ],
        lastSeenAt: NOW - 2 * HOUR,
        latest: { cpuBusyPercent: 9, current: false, memoryUsedPercent: 30, t: NOW - 2 * HOUR },
        sleeps: true,
        status: 'asleep',
        stretches: [],
      }),
      row('mini-1', {
        cpu: [],
        gaps: [{ from: FROM, to: NOW }],
        lastSeenAt: undefined,
        latest: undefined,
        status: 'never_seen',
        stretches: [],
      }),
      row('server-1', {
        stretches: [
          // Began 20 minutes before the six hours, so it starts at the edge.
          { endedAt: FROM + HOUR / 3, harness: 'claude-code', startedAt: FROM - HOUR / 3 },
          { endedAt: NOW - HOUR, harness: 'codex', startedAt: NOW - 2 * HOUR },
        ],
      }),
    ],
  });

describe('FleetBoardView Trends', () => {
  test('the switch keeps the counts and exceptions and draws every System on one six-hour axis', async () => {
    const html = await render(trendsBoard(), undefined, { pin: undefined, view: 'trends' });
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/\?view=trends"/u);
    expect(html).toContain('href="/"');
    expect(html).toContain('1 of 1 System reporting');
    expect(html).toContain('Job failing backup on server-1');
    expect(html).not.toContain('<table');
    expect([...html.matchAll(/data-trend-lane="([^"]+)"/gu)].map(([, name]) => name)).toEqual([
      'laptop-1',
      'mini-1',
      'server-1',
    ]);
    const server = laneOf(html, 'server-1');
    const [crossing, inside] = placed(server, 'data-stretch=');
    expect(crossing).toContain(`left:0%;width:${String((20 / 360) * 100)}%`);
    expect(inside).toContain(`left:${String((4 / 6) * 100)}%`);
  });

  test('known sleep is shaded from the last contact, missing Reports before it stay hatched, and an empty lane says so', async () => {
    const html = await render(trendsBoard(), undefined, { pin: undefined, view: 'trends' });
    const laptop = laneOf(html, 'laptop-1');
    expect([...laptop.matchAll(/data-break="([a-z]+)"/gu)].map(([, kind]) => kind)).toEqual([
      'missing',
      'missing',
      'asleep',
    ]);
    expect(placed(laptop, 'data-break="asleep"')[0]).toContain(`left:${String((4 / 6) * 100)}%`);
    expect(laptop).toContain('Asleep');
    const mini = laneOf(html, 'mini-1');
    expect(mini).toContain('No Vitals yet');
  });

  test('overnight sleep fills the axis but names the last contact before the window', () => {
    const window = { from: FROM, to: NOW };
    const breaks = axisBreaks([window], { asleepSince: NOW - 20 * HOUR, window });
    const html = renderToStaticMarkup(
      <AxisBreaks breaks={breaks} timeZone="UTC" window={window} />,
    );
    expect(placed(html, 'data-break="asleep"')).toEqual(['left:0%;width:100%']);
    expect(html.replaceAll(/<[^>]+>/gu, '')).toContain('Asleep since Thu 18:00');
  });

  test('a sleep break too narrow for its start time names only the sleep and keeps the time for screen readers', () => {
    const window = { from: FROM, to: NOW };
    const breaks = axisBreaks([], { asleepSince: NOW - 2 * HOUR, window });
    const html = renderToStaticMarkup(
      <AxisBreaks breaks={breaks} timeZone="UTC" window={window} />,
    );
    // The break is a container, and the time shows only from 11rem wide.
    expect(html).toMatch(
      /data-break="asleep"[^>]*class="[^"]*@container|class="[^"]*@container[^"]*"[^>]*data-break="asleep"/u,
    );
    expect(html).toMatch(
      /Asleep<span class="sr-only @min-\[11rem\]:not-sr-only"> since [^<]+<\/span>/u,
    );
  });

  test('Trends dates a retained CPU reading by its sample even after a later contact', async () => {
    const latest = { cpuBusyPercent: 42, current: false, memoryUsedPercent: 30, t: NOW - 3 * HOUR };
    const board = quiet({ systems: [row('server-1', { latest })] });
    const html = await render(board, undefined, { pin: undefined, view: 'trends' });
    expect(laneOf(html, 'server-1')).toMatch(/42%<span[^>]*>3 h ago<\/span>/u);
  });

  test('a pin draws one line across every lane, empty ones included, and opens its moment', async () => {
    const pin = { at: NOW - 3 * HOUR, system: 'mini-1' };
    const html = await render(trendsBoard(), undefined, { pin, view: 'trends' });
    for (const name of ['laptop-1', 'mini-1', 'server-1']) {
      expect(placed(laneOf(html, name), 'data-pin-line')).toEqual(['left:50%']);
    }
    expect(html).toContain('aria-label="Pinned moment"');
  });

  test("a pin passes behind the plot's scale and limit labels, which sit on their backing above it", async () => {
    const board = trendsBoard();
    board.systems = board.systems.map((each) =>
      each.name === 'server-1' ? { ...each, cpuLimitPercent: 90 } : each,
    );
    const html = await render(board, undefined, {
      pin: { at: NOW - HOUR / 4, system: 'server-1' },
      view: 'trends',
    });
    const server = laneOf(html, 'server-1');
    const track = /<div[^>]*role="group"[^>]*>/u.exec(server)?.[0] ?? '';
    expect(track).toContain(LABELS_OVER_MARKS.replaceAll('&', '&amp;'));
    expect(server).toMatch(
      /data-limit-lines[^>]*data-plot-labels|data-plot-labels[^>]*data-limit-lines/u,
    );
    expect(server).toContain('90% limit');
    // The scale and the limits, each one layer.
    expect([...server.matchAll(/ data-plot-labels[ =>]/gu)]).toHaveLength(2);
  });

  test('the Systems view reads as before, with Trends one link away', async () => {
    const html = await render(quiet());
    expect(html).toContain('<table');
    expect(html).toContain('href="/?view=trends"');
    expect(html).not.toContain('data-trend-lane');
  });
});

describe('FleetBoardView', () => {
  test('a quiet day has no exception band, its counts in context, and notes and restarts left out', async () => {
    const html = await render(quiet());
    expect(html).not.toContain('fleet-exceptions');
    expect(html).toContain('1 of 1 System reporting');
    expect(html).toContain('All 2 Services up');
    expect(html).not.toMatch(/restart|note/iu);
  });

  test('a job-only failure marks the System and its jobs while its CPU trace stays neutral', async () => {
    const html = await render(
      quiet({
        exceptions: {
          omitted: 0,
          shown: [
            {
              item: failing('server-1', 'backup'),
              lastSuccess: { at: NOW - 26 * HOUR, kind: 'at' },
            },
          ],
        },
        systems: [
          row('server-1', {
            jobs: { due: 0, failing: 1, ok: 0, overdue: 0, total: 1, unknown: 0 },
            open: { alert: 1, warning: 0 },
          }),
          row('server-2', { levels: { cpu: 'warning' } }),
        ],
      }),
    );
    const failed = sparkOf(html, 'server-1');
    expect(failed.level).toBeUndefined();
    expect(new Set(failed.strokes)).toEqual(new Set(['var(--plot)']));
    expect(html).toMatch(/>server-1<\/a>[\s\S]*?1 alert[\s\S]*?1 failed/u);
    const hot = sparkOf(html, 'server-2');
    expect(hot.level).toBe('warning');
    expect(hot.strokes).toContain('var(--status-serious)');
  });

  test("a mount's outlook takes its own Low disk level, as its row's meter does", async () => {
    const html = await render(
      quiet({
        disks: {
          omitted: 0,
          outlook: [outlook('server-1', '/backup', { level: 'alert', usedPercent: 97 })],
          withoutForecast: 1,
        },
      }),
    );
    expect(html).toContain('aria-valuetext="Disk /backup 97%, alert"');
  });

  test("a stale row dims only its traces and bars, never its readings' text", async () => {
    const html = await render(
      quiet({
        systems: [
          row('server-1', {
            latest: { cpuBusyPercent: 23, current: false, memoryUsedPercent: 51, t: NOW - HOUR },
          }),
        ],
      }),
    );
    const start = html.indexOf('>server-1</a>');
    const cells = html.slice(start, html.indexOf('</tr>', start));
    const dimmed = [...cells.matchAll(/class="[^"]*\bopacity-60\b[^"]*"[^>]*>([^<]*)/gu)];
    expect(dimmed.length).toBeGreaterThan(0);
    expect(dimmed.map(([, text]) => text).join('')).not.toMatch(/\d/u);
    expect(cells).not.toMatch(/<td class="[^"]*\bopacity-60\b/u);
  });

  test('a failure leads to its evidence, naming its last success', async () => {
    const html = await render(
      quiet({
        exceptions: {
          omitted: 0,
          shown: [{ item: failing('server-1', 'backup'), lastSuccess: { kind: 'unreported' } }],
        },
      }),
    );
    const band =
      /<section aria-labelledby="fleet-exceptions"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
    expect(band).toContain('href="/jobs?job=backup&amp;system=server-1"');
    expect(band).toMatch(
      /Alert[\s\S]*Job failing backup on server-1[\s\S]*Last success unavailable[\s\S]*View runs/u,
    );
  });

  test('a job whose latest run was dropped is never due or red for an earlier failure', async () => {
    const dropped = { at: undefined, exitStatus: undefined, lastRunAt: undefined };
    const unreported = { kind: 'unreported' as const };
    const html = await render(
      quiet({
        jobs: {
          omitted: 0,
          recent: [
            {
              ...job('server-1', 'scan'),
              ...dropped,
              at: NOW - HOUR,
              lastSuccess: unreported,
              state: 'overdue',
            },
            { ...job('server-1', 'copy'), exitStatus: 1, state: 'unknown' },
            { ...job('server-1', 'mail'), ...dropped, lastSuccess: unreported, state: 'unknown' },
          ],
        },
      }),
    );
    const card = /<section aria-labelledby="fleet-runs"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
    const [, scan = '', copy = '', mail = ''] = card
      .split('<li')
      .map((item) => item.replaceAll(/<[^>]*>/gu, ' '));
    expect(scan).toMatch(/Overdue\s+Run unavailable/u);
    expect(copy).toContain('Failed');
    expect(copy).not.toContain('unavailable');
    expect(mail).toMatch(/Unavailable\s+Run unavailable/u);
    expect(card).not.toContain('Due');
    expect(card).not.toContain('data-level="alert"');
  });

  test('each capped list counts what it left out and links to all of it', async () => {
    const shown = Array.from({ length: 8 }, (_, index) => ({
      item: failing('server-1', `job-${String(index)}`),
      lastSuccess: { kind: 'never' as const },
    }));
    const board = quiet({
      agents: {
        ...agents,
        omitted: { projects: 2, totals: { pricedCostUsd: 1.5, requests: 4, unpricedRequests: 1 } },
      },
      disks: { omitted: 4, outlook: [outlook('server-1', '/')], withoutForecast: 1 },
      exceptions: { omitted: 3, shown },
      jobs: { omitted: 5, recent: [job('server-1', 'backup')] },
    });
    const html = await render(board);
    expect(html).toContain('3 more alerts and warnings.');
    expect(html).toMatch(/href="\/\?exceptions=all"[^>]*>Show all 11</u);
    expect(html).toContain('4 more mounts.');
    expect(html).toMatch(/href="\/\?disks=all"[^>]*>Show all 5</u);
    expect(html).toMatch(/5 more jobs\.[\s\S]*?href="\/jobs"[^>]*>Show all jobs</u);
    expect(html).toContain('2 more projects, At least $1.50');
    expect(html).toMatch(/href="\/agents"[^>]*>All agent work</u);

    const all = await render(
      { ...board, exceptions: { omitted: 0, shown } },
      { disks: false, exceptions: true },
    );
    expect(all).not.toContain('more alerts and warnings');
    expect(all).toMatch(/href="\/"[^>]*>Show the first few</u);
  });

  test('a long System name stays whole and wraps instead of widening its column', async () => {
    const long = `server-${'a'.repeat(56)}`;
    const html = await render(quiet({ systems: [row(long)] }));
    expect(html).toMatch(
      new RegExp(`<a class="[^"]*wrap-anywhere[^"]*"[^>]*href="/systems/${long}">${long}</a>`, 'u'),
    );
    expect(html).toContain('table-fixed');
  });
});
