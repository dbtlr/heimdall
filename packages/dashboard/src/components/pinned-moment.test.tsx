import { expect, test } from 'bun:test';

import type { ActivityEvent } from '../server/activity-types.ts';
import type { MomentRead } from './pinned-moment.tsx';
import { PinnedMomentBody } from './pinned-moment.tsx';
import { renderInRouter } from './router-markup.tsx';

const MINUTE = 60_000;
const SYSTEM = 'server-1';

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, ' ').replaceAll(/\s+/gu, ' ');

const render = (pinAt: number, events: ActivityEvent[], vitalsAt?: number) => {
  const read: MomentRead = {
    moment: {
      at: pinAt,
      sessions: [],
      system: SYSTEM,
      vitals: vitalsAt === undefined ? undefined : { cpu: 10, load: 0.5, memory: 40, t: vitalsAt },
    },
    state: 'ready',
  };
  return renderInRouter(
    <PinnedMomentBody
      events={events}
      now={pinAt + 60 * MINUTE}
      onClear={() => undefined}
      pin={{ at: pinAt, system: SYSTEM }}
      read={read}
      timeZone="UTC"
    />,
    '/activity',
  );
};

test('an alert pushed after midnight names its day beside a pin before it', async () => {
  const pinAt = Date.UTC(2026, 11, 18, 23, 58);
  const alert: ActivityEvent = {
    at: pinAt + 3 * MINUTE,
    condition: 'service_down',
    kind: 'alert',
    open: true,
    recoveredAt: undefined,
    subject: 'caddy',
    system: SYSTEM,
  };

  expect(text(await render(pinAt, [alert]))).toContain('Alert pushed at Sat 00:01');
});

test('a sample from before midnight names its day beside a pin after it', async () => {
  const pinAt = Date.UTC(2026, 11, 19, 0, 5);

  expect(text(await render(pinAt, [], pinAt - 10 * MINUTE))).toContain('Sample at Fri 23:55');
});
