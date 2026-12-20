import { expect, test } from 'bun:test';

import { groupActivity } from '../lib/activity.ts';
import type { AxisLane } from '../server/activity-types.ts';
import { ActivityAxisBody } from './activity-axis.tsx';
import { renderInRouter } from './router-markup.tsx';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const WINDOW = { from: NOW - 24 * HOUR, to: NOW };

const lane = (system: string, more: Partial<AxisLane>): AxisLane => ({
  asleepSince: undefined,
  buckets: [{ average: 10, high: 12, low: 8, t: NOW - 20 * HOUR }],
  cpuLimit: undefined,
  gaps: [],
  stretches: [],
  system,
  unpaired: false,
  ...more,
});

const render = (lanes: AxisLane[], lines = groupActivity([])) =>
  renderInRouter(
    <ActivityAxisBody
      bucketMs={10 * 60_000}
      lanes={lanes}
      lines={lines}
      onPin={() => undefined}
      pin={undefined}
      range="24h"
      timeZone="UTC"
      window={WINDOW}
    />,
    '/activity',
  );

const breaksOf = (html: string, system: string) =>
  [
    ...(html.split(`data-lane="${system}"`)[1]?.split('data-lane=')[0] ?? '').matchAll(
      /data-break="(\w+)"/gu,
    ),
  ].map(([, kind]) => kind);

test('missing Reports draw as hatched breaks, and only the quiet time of a System asleep now is shaded as sleep', async () => {
  const html = await render([
    lane('laptop-1', {
      asleepSince: NOW - 3 * HOUR,
      gaps: [
        { from: NOW - 14 * HOUR, to: NOW - 10 * HOUR },
        { from: NOW - 3 * HOUR, to: NOW - HOUR },
      ],
    }),
    lane('server-1', { gaps: [{ from: NOW - 6 * HOUR, to: NOW - 5 * HOUR }] }),
  ]);

  expect(breaksOf(html, 'laptop-1')).toEqual(['missing', 'asleep']);
  expect(breaksOf(html, 'server-1')).toEqual(['missing']);
});

test('each lane names its System and the window it pins in', async () => {
  const html = await render([lane('server-1', {})]);

  expect(html).toContain(
    'aria-label="server-1 over the last 24 hours: drag or use the arrow keys to pin a moment"',
  );
});

test('an Activity marker names the day as well as the time across midnight', async () => {
  const system = 'server-1';
  const lines = groupActivity([
    {
      at: NOW - 13 * HOUR,
      kind: 'stop',
      lasted: 60_000,
      ongoing: false,
      restarts: 1,
      service: 'api',
      system,
    },
  ]);
  const html = await render([lane(system, {})], lines);

  expect(html).toContain('aria-label="17 Dec 23:00 api stopped');
});
