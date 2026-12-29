import { describe, expect, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { ChartGroup, ChartLayout } from '../lib/system-search.ts';
import { shownLayouts } from '../routes/systems.$name.tsx';
import type { Attention } from '../server/attention-types.ts';
import type { ProcessSeries, SystemDetail } from '../server/system-detail-types.ts';
import {
  BUCKET,
  cpuWarning,
  detail,
  FROM,
  HOUR,
  MINUTE,
  MISSING,
  NOW,
  PEAK,
  processes,
} from './system-charts.fixture.ts';
import { SystemCharts } from './system-charts.tsx';
import { SystemNavigationHeader } from './system-navigation.tsx';
import { SystemOverview } from './system-overview.tsx';

const RECORDED = { applications: [], files: [], jobs: [], services: [] };
const DEFAULTS: Record<ChartGroup, ChartLayout> = { cpuMemory: 'overlay', harnesses: 'separate' };

const inRouter = async (node: () => ReactNode) => {
  const root = createRootRoute({ component: Outlet });
  const paths = [
    '/activity',
    '/jobs',
    '/systems/$name/conditions/$id',
    '/systems/$name/services/$service',
    '/systems/$name/sessions/$harness/$source/$sessionId',
  ].map((path) => createRoute({ getParentRoute: () => root, path }));
  const page = createRoute({ component: node, getParentRoute: () => root, path: '/systems/$name' });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/systems/laptop-1'] }),
    routeTree: root.addChildren([page, ...paths]),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const overview = (
  shown: SystemDetail,
  {
    at = PEAK + MINUTE,
    attention = [],
    layouts = DEFAULTS,
  }: { at?: number; attention?: Attention[]; layouts?: Record<ChartGroup, ChartLayout> } = {},
) =>
  inRouter(() => (
    <SystemOverview
      at={at}
      attention={attention}
      bucket={null}
      detail={shown}
      failed={false}
      layouts={layouts}
      loading={false}
      onLayout={() => undefined}
      onSelect={() => undefined}
      recorded={RECORDED}
      sample={null}
    />
  ));

// The markup of one chart group, by its data-chart-group name.
const group = (html: string, name: string) => {
  const start = html.indexOf(`data-chart-group="${name}"`);
  return start === -1 ? '' : html.slice(start, html.indexOf('</section>', start));
};

const readings = (html: string) =>
  [...html.matchAll(/data-reading="true">([^<]*)</gu)].map((match) => match[1]);

// A Session with one stretch.
const stretch = (sessionId: string, from: number, to: number) => ({
  branch: undefined,
  costUsd: undefined,
  harness: 'codex',
  project: 'web',
  sessionId,
  source: 'codex',
  stretches: [{ endedAt: to, link: 'linked' as const, startedAt: from }],
});

// A process at the peak: Codex's sampled only once there, too seldom to
// measure, and opencode's with no point there.
const atPeak = (series: ProcessSeries): ProcessSeries => {
  if (series.harness === 'codex') {
    const points = series.points.map((point) =>
      point.t === PEAK ? { cores: null, t: point.t } : point,
    );
    return { ...series, points };
  }
  return series.harness === 'opencode'
    ? { ...series, points: series.points.filter((point) => point.t !== PEAK) }
    : series;
};

describe('the System chart groups', () => {
  test('CPU and memory start on one percent plot, each with its own limit, while the Harnesses start in a lane each', async () => {
    const html = await overview(detail());
    const cpuMemory = group(html, 'cpu-memory');
    expect(cpuMemory).toContain('data-layout="overlay"');
    expect(cpuMemory.match(/role="img"/gu)).toHaveLength(1);
    expect(cpuMemory).toContain('CPU busy and memory used, percent');
    expect(cpuMemory).toContain('CPU 90% limit');
    expect(cpuMemory).toContain('Memory 85% limit');
    expect(cpuMemory).toContain('data-scale-tick="100"');
    expect(group(html, 'harnesses')).toContain('data-layout="separate"');
  });

  test('Separate keeps CPU in percent and memory in GiB on plots of their own', async () => {
    const html = await overview(detail(), {
      layouts: { cpuMemory: 'separate', harnesses: 'separate' },
    });
    const cpuMemory = group(html, 'cpu-memory');
    expect(cpuMemory.match(/role="img"/gu)).toHaveLength(2);
    expect(cpuMemory).toContain('64.0 GiB');
    expect(cpuMemory).toContain('>100%</span>');
    expect(cpuMemory).toContain('90% limit');
    expect(cpuMemory).toContain('85% limit');
  });

  test('a peak whose high crosses the limit reads its mean below it, beside memory in GiB', async () => {
    const html = await overview(detail());
    expect(readings(group(html, 'cpu-memory'))).toEqual([
      '72% avg · 55–96% low–high',
      '60% avg · 38.4 / 64.0 GiB',
    ]);
  });

  test('only the CPU trace takes the CPU Condition’s color; memory keeps its own', async () => {
    const html = await overview(detail(), { attention: [cpuWarning] });
    const cpuMemory = group(html, 'cpu-memory');
    expect(cpuMemory).toContain('stroke="var(--status-serious)"');
    expect(cpuMemory).toContain('stroke="var(--series-1)"');
  });

  test('each Harness has a named lane on one scale in cores, overlapping processes summed and an unknown one in gray', async () => {
    const html = await overview(detail());
    const harnesses = group(html, 'harnesses');
    expect([...harnesses.matchAll(/data-harness-lane="([^"]+)"/gu)].map((m) => m[1])).toEqual([
      'claude-code',
      'codex',
      'opencode',
    ]);
    // The busiest process tree, 1.5 cores at the peak, tops every lane's scale.
    const tops = [...harnesses.matchAll(/data-scale-tick="([\d.]+)"/gu)].map((m) => Number(m[1]));
    expect(Math.max(...tops)).toBe(1.6);
    expect(harnesses.match(/data-scale-tick="1.6"/gu)).toHaveLength(3);
    expect(harnesses).toContain('stroke="var(--harness-other)"');
    expect(readings(harnesses)).toEqual(['2.3 cores · 2 processes', '1.3 cores', '0.5 cores']);
  });

  test('the overlay draws every Harness on one plot, its key telling them apart by dashes as well as color', async () => {
    const html = await overview(detail(), {
      layouts: { cpuMemory: 'overlay', harnesses: 'overlay' },
    });
    const harnesses = group(html, 'harnesses');
    expect(harnesses.match(/role="img"/gu)).toHaveLength(1);
    expect(
      [...harnesses.matchAll(/<line ([^>]*)>/gu)].map(
        (m) => m[1]?.match(/dasharray="([^"]+)"/u)?.[1],
      ),
    ).toEqual([undefined, '7 3', '4 2 1 2']);
  });

  test('known sleep starts at the last contact, missing Reports before it stay hatched, and a pin in either says why it has no reading', async () => {
    const html = await overview(detail(), { at: MISSING.from + MINUTE });
    expect(html).toContain('data-break="missing"');
    expect(html).toContain('data-break="asleep"');
    expect(readings(group(html, 'cpu-memory'))).toEqual(['No Reports', 'No Reports']);
    const asleep = await overview(detail(), { at: NOW });
    expect(readings(group(asleep, 'cpu-memory'))).toEqual(['Asleep', 'Asleep']);
  });

  test('a System that does not sleep shows its quiet time as missing Reports, not sleep', async () => {
    const html = await overview(detail({ sleeps: false, status: 'up' }));
    expect(html).toContain('data-break="missing"');
    expect(html).not.toContain('data-break="asleep"');
  });

  test('unpaired history shows a break after the last contact even on a laptop that sleeps', async () => {
    const html = await overview(detail({ paired: false, status: 'unpaired' }), { at: NOW });
    expect(html).not.toContain('data-break="asleep"');
    expect(readings(group(html, 'cpu-memory'))).toEqual(['No Reports', 'No Reports']);
  });

  test('the Sessions chart counts the Sessions with a stretch at the pin', async () => {
    const html = await overview(
      detail({
        sessions: [
          stretch('a', PEAK - HOUR, PEAK + HOUR),
          stretch('b', PEAK - MINUTE, PEAK + 10 * MINUTE),
          stretch('c', FROM, FROM + HOUR),
        ],
      }),
    );
    expect(html).toContain('data-reading="true">2 in these 5 minutes<');
  });

  test('the Sessions reading counts a single request and a stretch that ended earlier in the pinned bucket', async () => {
    const html = await overview(
      detail({ sessions: [stretch('a', PEAK, PEAK), stretch('b', PEAK + MINUTE, PEAK + MINUTE)] }),
      { at: PEAK + 4 * MINUTE },
    );
    expect(html).toContain('data-reading="true">2 in these 5 minutes<');
    const none = await overview(detail({ sessions: [stretch('a', PEAK, PEAK)] }), {
      at: PEAK + BUCKET,
    });
    expect(none).toContain('data-reading="true">None in these 5 minutes<');
  });

  test('a Harness measured too few times in the bucket reads no reading, apart from one with no process there', async () => {
    const shown = detail({ processes: processes.map(atPeak) });
    const harnesses = group(await overview(shown), 'harnesses');
    expect(readings(harnesses)).toEqual(['2.3 cores · 2 processes', 'No reading', 'No process']);
    expect(harnesses).toContain('text-muted-foreground" data-reading="true">No reading<');
  });

  test('after a release in a gap, the line and the axis chip stay at the pinned time the readings describe', async () => {
    const at = MISSING.from + 10 * MINUTE;
    const sample = {
      bucket: undefined,
      cpuBusyPercent: 30,
      load1: 1,
      memoryHolders: undefined,
      memoryTotalBytes: 64,
      memoryUsedBytes: 38,
      processes: [],
      t: MISSING.from - 15_000,
      unlinked: [],
    };
    const html = await inRouter(() => (
      <SystemOverview
        at={at}
        attention={[]}
        bucket={null}
        detail={detail()}
        failed={false}
        layouts={DEFAULTS}
        loading={false}
        onLayout={() => undefined}
        onSelect={() => undefined}
        recorded={RECORDED}
        sample={sample}
      />
    ));
    expect(readings(group(html, 'cpu-memory'))).toEqual(['No Reports', 'No Reports']);
    const pinned = String(((at - FROM) / (NOW - FROM)) * 100);
    const marks = [...html.matchAll(/bg-select[^"]*" style="left:([\d.]+)%"/gu)].map((m) => m[1]);
    expect(marks.length).toBeGreaterThan(1);
    expect(new Set(marks)).toEqual(new Set([pinned]));
  });

  test('an empty range says so instead of drawing zero', async () => {
    const html = await overview(
      detail({
        cpu: [],
        gaps: [{ from: FROM, to: NOW }],
        latest: undefined,
        memory: [],
        processes: [],
      }),
    );
    expect(group(html, 'cpu-memory')).toContain('No Vitals in this range');
    expect(group(html, 'harnesses')).toContain('No Harness process in this range');
  });

  test('over a long range the readings come from the rollup bucket holding the pin', async () => {
    const DAY = 24 * HOUR;
    const edges = Array.from({ length: 31 }, (_, index) => NOW - 30 * DAY + index * DAY);
    const html = await overview(
      detail({
        bucketMs: DAY,
        cpu: edges
          .slice(0, -1)
          .map((t, index) => ({ average: index, high: index + 10, low: 0, t })),
        edges,
        from: NOW - 30 * DAY,
        gaps: [],
        long: { changeEdges: edges, costs: [], dayEdges: edges, reboots: [], sessions: 0 },
        range: '30d',
        sleeps: false,
        status: 'up',
      }),
      { at: NOW - 30 * DAY + 4 * DAY + HOUR },
    );
    expect(group(html, 'cpu-memory')).toContain('1-day buckets, from 5-minute rollups');
    expect(readings(group(html, 'cpu-memory'))[0]).toBe('4% avg · 0–14% low–high');
  });

  test('a day’s cost bar names its Harnesses and states missing prices as the Agents bars do', async () => {
    const DAY = 24 * HOUR;
    const edges = Array.from({ length: 31 }, (_, index) => NOW - 30 * DAY + index * DAY);
    const cost = (
      day: number,
      harness: string,
      costUsd: number,
      requests: number,
      unpriced: number,
    ) => ({ costUsd, harness, requests, t: edges[day] ?? 0, unpriced });
    const html = await overview(
      detail({
        bucketMs: DAY,
        edges,
        from: NOW - 30 * DAY,
        gaps: [],
        long: {
          changeEdges: edges,
          costs: [
            cost(1, 'codex', 0, 2, 2),
            // Two requests priced at $0 beside an unpriced one.
            cost(2, 'claude-code', 0, 2, 0),
            cost(2, 'codex', 0, 1, 1),
            cost(3, 'claude-code', 1.5, 2, 1),
            cost(4, 'claude-code', 2, 1, 0),
          ],
          dayEdges: edges,
          reboots: [],
          sessions: 1,
        },
        range: '30d',
        sleeps: false,
        status: 'up',
      }),
    );
    const bars = html.slice(html.indexOf('aria-label="Agent cost per bucket"'));
    expect([...bars.matchAll(/ title="([^"]*)"/gu)].slice(0, 4).map(([, title]) => title)).toEqual([
      'No list price',
      'At least $0.00: Claude Code $0.00, Codex No list price',
      'At least $1.50: Claude Code At least $1.50',
      'Claude Code $2.00',
    ]);
  });

  test('the phone tabs carry the same groups and readings, in the rows’ label column', async () => {
    const vitals = await inRouter(() => (
      <SystemCharts
        at={PEAK + MINUTE}
        attention={[]}
        bucket={null}
        detail={detail()}
        layouts={DEFAULTS}
        onLayout={() => undefined}
        onSelect={() => undefined}
        sample={null}
        view="vitals"
      />
    ));
    expect(readings(group(vitals, 'cpu-memory'))[0]).toBe('72% avg · 55–96% low–high');
    expect(vitals).toContain('role="slider"');
    const sessions = await inRouter(() => (
      <SystemCharts
        at={PEAK + MINUTE}
        attention={[]}
        bucket={null}
        detail={detail()}
        layouts={{ cpuMemory: 'overlay', harnesses: 'overlay' }}
        onLayout={() => undefined}
        onSelect={() => undefined}
        sample={null}
        view="sessions"
      />
    ));
    expect(group(sessions, 'harnesses')).toContain('data-layout="overlay"');
    for (const tab of [vitals, sessions]) {
      const visible = tab.replaceAll(/<span class="sr-only">[^<]*<\/span>/gu, '');
      expect(visible).toContain('No Reports');
      expect(visible).toContain('Asleep');
    }
  });

  test('switching Systems keeps both layouts with the tab and range', async () => {
    const html = await inRouter(() => (
      <SystemNavigationHeader
        current="laptop-1"
        layouts={{ cpuMemory: 'separate', harnesses: 'overlay' }}
        range="6h"
        systems={[
          { level: undefined, name: 'laptop-1', status: 'asleep' },
          { level: undefined, name: 'server-1', status: 'up' },
        ]}
        tab="vitals"
      />
    ));
    expect(html).toContain(
      'href="/systems/server-1?range=6h&amp;tab=vitals&amp;cpuMemory=separate&amp;harnesses=overlay"',
    );
  });
});

describe('the layouts a System page renders', () => {
  test('are both until the width is known, then only the one the window shows', () => {
    expect(shownLayouts(undefined)).toEqual({ phone: true, wide: true });
    expect(shownLayouts(true)).toEqual({ phone: false, wide: true });
    expect(shownLayouts(false)).toEqual({ phone: true, wide: false });
  });
});
