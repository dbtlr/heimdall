import { expect, test } from 'bun:test';

import { groupActivity } from '../lib/activity.ts';
import type { ActivityEvent } from '../server/activity-types.ts';
import { ActivityListBody } from './activity-list.tsx';
import { renderInRouter } from './router-markup.tsx';

const ZONE = 'Europe/Berlin';
// Just after local midnight; the stop came before it, on the day before.
const NOW = Date.UTC(2026, 11, 18, 23, 10);
const STOP_AT = Date.UTC(2026, 11, 18, 22, 58);
const CLEARED_AT = Date.UTC(2026, 11, 18, 23, 5);

const EVENTS: ActivityEvent[] = [
  {
    at: STOP_AT,
    kind: 'stop',
    lasted: 60_000,
    ongoing: false,
    restarts: 1,
    service: 'api',
    system: 'server-1',
  },
  {
    action: 'cleared',
    at: CLEARED_AT,
    condition: 'service_down',
    conditionId: '42',
    kind: 'condition',
    level: 'alert',
    open: false,
    previousLevel: undefined,
    raisedAt: CLEARED_AT - 3_600_000,
    reason: 'api answers again',
    subject: 'api',
    system: 'laptop-1',
  },
];

const VIEW = {
  kind: undefined,
  pin: STOP_AT,
  pinOn: 'server-1',
  range: '24h' as const,
  system: undefined,
};

const html = () =>
  renderInRouter(
    <ActivityListBody
      lines={groupActivity(EVENTS)}
      now={NOW}
      onPick={() => undefined}
      pinned={{ at: STOP_AT, system: 'server-1' }}
      timeZone={ZONE}
      unpaired={new Set(['laptop-1'])}
      view={VIEW}
    />,
    '/activity?range=24h',
  );

test('a stop opens its Service with the stop selected and the Activity view to return to', async () => {
  const markup = await html();
  expect(markup).toContain(
    `href="/systems/server-1/services/api?from=activity&amp;pin=${String(STOP_AT)}&amp;pinOn=server-1&amp;range=24h&amp;stop=${String(STOP_AT)}"`,
  );
});

test('a Condition opens with the Activity view, and its System is a separate link', async () => {
  const markup = await html();
  expect(markup).toContain(
    `href="/systems/laptop-1/conditions/42?from=activity&amp;pin=${String(STOP_AT)}&amp;pinOn=server-1&amp;range=24h"`,
  );
  expect(markup).toMatch(/<a[^>]*href="\/systems\/laptop-1"[^>]*>laptop-1<\/a>/u);
});

test('the time that pins a change names its day when the change crossed midnight', async () => {
  const markup = await html();
  expect(markup).toContain('aria-label="Pin 18 Dec 23:58 on the axis"');
  expect(markup).toContain('aria-label="Pin Today 00:05 on the axis"');
});
