import { expect, test } from 'bun:test';

import { ConditionDeliveryBody } from './condition-delivery.tsx';
import { renderInRouter } from './router-markup.tsx';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 18, 12);

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, '');

test('a cleared failure keeps its alert and recovery, the silence in force, and failed delivery under Hub status', async () => {
  const html = await renderInRouter(
    <ConditionDeliveryBody
      delivery={{
        alerts: [
          { pushedAt: NOW - 3 * HOUR, recoveredAt: NOW - HOUR },
          { pushedAt: NOW - 20 * MINUTE, recoveredAt: undefined },
        ],
        failingSince: NOW - 30 * MINUTE,
        silence: {
          id: '1',
          setAt: NOW,
          setBy: { id: null, kind: 'cli', name: null },
          until: NOW + 2 * HOUR,
        },
      }}
      now={NOW}
      system="server-1"
      timeZone="UTC"
    />,
    '/systems/server-1/conditions/1',
  );

  expect(text(html)).toContain('Alert pushed Today 09:00, recovery sent Today 11:00');
  expect(text(html)).toContain('Alert pushed Today 11:40, no recovery sent');
  expect(text(html)).toContain(
    'Silenced until Today 14:00. The silence holds delivery for server-1. The Condition stays visible.',
  );
  expect(text(html)).toContain('Alert delivery failing since Today 11:30');
  expect(html).toContain('href="/hub"');
});

test('a delivery failure too new to show and no alert say nothing', async () => {
  const html = await renderInRouter(
    <ConditionDeliveryBody
      delivery={{ alerts: [], failingSince: NOW - MINUTE, silence: undefined }}
      now={NOW}
      system="server-1"
      timeZone="UTC"
    />,
    '/systems/server-1/conditions/1',
  );

  expect(html).toBe('');
});
