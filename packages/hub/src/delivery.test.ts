import { expect, test } from 'bun:test';

import type { ConditionLevel } from '@heimdall/schema';

import { clear, raise, recordClosedOccurrence } from './conditions.ts';
import { clearFailingRun, clipBytes, deliverAlerts } from './delivery.ts';
import type { Message } from './delivery.ts';
import { failure, NOW, storeToken, unpair } from './testing/hub.ts';
import { migratedDatabase } from './testing/postgres.ts';

const DASHBOARD = new URL('https://dashboard.example/');

const at = (minutes: number) => NOW + minutes * 60_000;

// A database with server-1 and laptop-1 paired, and a delivery pass that sends
// to `sent` unless `channel.down` holds delivery.
const setup = async () => {
  const db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: NOW, system: 'server-1', token: 'server-token' });
  await storeToken(db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'laptop-token' });
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now()), ('laptop-1', now())`;
  const sent: Message[] = [];
  // `down` refuses every message, `refuses` only those of one priority.
  const channel: { down: boolean; refuses: Message['priority'] | undefined } = {
    down: false,
    refuses: undefined,
  };
  const pass = (minutes: number) =>
    deliverAlerts(db.sql, () =>
      Promise.resolve({
        dashboard: DASHBOARD,
        now: at(minutes),
        send: async (message) => {
          if (channel.down || channel.refuses === message.priority) {
            throw new Error('ntfy is unreachable');
          }
          sent.push(message);
        },
      }),
    );
  // Service down for nginx on server-1, raised (or cleared) at a minute.
  const down = (minutes: number, service = 'nginx', system = 'server-1') =>
    db.sql.begin((tx) =>
      raise(tx, {
        kind: 'service_down',
        now: new Date(at(minutes)),
        reason: `${service}: inactive (dead).`,
        subject: service,
        system,
      }),
    );
  const up = (minutes: number, service = 'nginx', system = 'server-1') =>
    db.sql.begin((tx) =>
      clear(tx, { kind: 'service_down', now: new Date(at(minutes)), subject: service, system }),
    );
  const disk = (minutes: number, level: ConditionLevel) =>
    db.sql.begin((tx) =>
      raise(tx, {
        kind: 'low_disk',
        level,
        now: new Date(at(minutes)),
        reason: `Disk at ${level}.`,
        subject: '/',
        system: 'server-1',
      }),
    );
  // Silences `system` until a minute, as `heimdall-hub silence` does.
  const silence = (until: number, system = 'server-1') =>
    db.sql`
      INSERT INTO silences (system, until, created_at) VALUES (${system}, ${new Date(at(until))}, ${new Date(NOW)})
      ON CONFLICT (system) DO UPDATE SET until = excluded.until
    `;
  const conditionId = async (kind: string) => {
    const [row]: { id: string }[] = await db.sql`
      SELECT id::text FROM conditions WHERE kind = ${kind} ORDER BY id DESC LIMIT 1
    `;
    return row?.id;
  };
  return {
    channel,
    conditionId,
    db,
    disk,
    down,
    pass,
    sent,
    silence,
    up,
    [Symbol.asyncDispose]: () => db[Symbol.asyncDispose](),
  };
};

test('pushes once on alert with its Condition link, ignores notes and warnings, and pushes on step up to alert', async () => {
  await using d = await setup();
  await d.disk(0, 'note');
  await d.pass(1);
  await d.disk(2, 'warning');
  await d.pass(3);
  expect(d.sent).toEqual([]);

  await d.down(4);
  await d.pass(4.5);
  await d.pass(5);
  await d.pass(30);
  expect(d.sent).toEqual([
    {
      click: `https://dashboard.example/systems/server-1/conditions/${String(await d.conditionId('service_down'))}`,
      message: 'nginx: inactive (dead). At alert for under a minute.',
      priority: 'high',
      title: 'Service down on server-1: nginx',
    },
  ]);

  await d.disk(31, 'alert');
  await d.pass(32);
  expect(d.sent.slice(1).map((m) => [m.title, m.message])).toEqual([
    ['Low disk on server-1: /', 'Disk at alert. At alert for 1 min.'],
  ]);
});

test('recovers after 10 minutes below alert, counting flaps without re-pushing, and reopens after recovery', async () => {
  await using d = await setup();
  await d.down(0);
  await d.pass(0.5);
  await d.up(2);
  await d.pass(3);
  await d.down(5);
  await d.pass(6);
  await d.up(7);
  await d.pass(16.9);
  await d.down(16.95);
  await d.up(17);
  await d.pass(26.9);
  expect(d.sent.map((m) => m.priority)).toEqual(['high']);

  await d.pass(27);
  await d.pass(40);
  expect(d.sent.slice(1)).toEqual([
    {
      click: `https://dashboard.example/systems/server-1/conditions/${String(await d.conditionId('service_down'))}`,
      message: 'Cleared. Reached alert 3 times.',
      priority: 'low',
      title: 'Recovered: Service down on server-1: nginx',
    },
  ]);
  expect(await d.db.sql`SELECT closed_at, recovered_at FROM deliveries`).toEqual([
    { closed_at: new Date(at(27)), recovered_at: new Date(at(27)) },
  ]);

  // Reaching alert again after recovery opens a new delivery.
  await d.down(45);
  await d.pass(45.5);
  expect(d.sent.map((m) => m.priority)).toEqual(['high', 'low', 'high']);
});

test('a step down from alert recovers after 10 minutes saying its new level, and a stepped-back return keeps delivery open', async () => {
  await using d = await setup();
  await d.disk(0, 'alert');
  await d.pass(0.5);
  await d.disk(2, 'warning');
  await d.pass(11.9);
  await d.disk(12, 'alert');
  await d.disk(13, 'warning');
  await d.pass(22.9);
  expect(d.sent).toHaveLength(1);

  await d.pass(23);
  expect(d.sent[1]).toMatchObject({
    message: 'Now at warning. Reached alert twice.',
    priority: 'low',
    title: 'Recovered: Low disk on server-1: /',
  });

  // A return stamped earlier by a clock stepped back still keeps the delivery open.
  await d.down(30);
  await d.pass(30.5);
  await d.up(35);
  await d.down(33);
  await d.pass(50);
  expect(d.sent.filter((m) => m.title.includes('nginx')).map((m) => m.priority)).toEqual(['high']);
});

test('while delivery is held, transient alerts send nothing and sustained alerts report duration on resume', async () => {
  await using d = await setup();
  d.channel.down = true;
  await d.down(0, 'transient');
  await d.down(0, 'nginx');
  expect(await failure(d.pass(0.5))).toEqual(new Error('ntfy is unreachable'));
  await d.up(3, 'transient');
  d.channel.down = false;

  await d.pass(75);
  await d.pass(76);

  expect(d.sent.map((m) => [m.title, m.message])).toEqual([
    ['Service down on server-1: nginx', 'nginx: inactive (dead). At alert for 1 h 15 min.'],
  ]);
});

test('a delivery recovered while held sends its recovered message on resume, ahead of a return push', async () => {
  await using d = await setup();
  await d.down(0, 'nginx');
  await d.down(0, 'postgres');
  await d.pass(0.5);
  await d.up(2, 'nginx');
  await d.up(2, 'postgres');
  d.channel.down = true;
  expect(await failure(d.pass(12))).toBeInstanceOf(Error);
  await d.down(20, 'nginx');
  d.channel.down = false;

  await d.pass(60);
  await d.pass(61);

  expect(d.sent.slice(1).map((m) => [m.title, m.message])).toEqual([
    [
      '2 recovered',
      [
        'Service down on server-1: nginx. Below alert for 10 minutes, now back at alert. Reached alert once.',
        'Service down on server-1: postgres. Cleared. Reached alert once.',
      ].join('\n'),
    ],
    ['Service down on server-1: nginx', 'nginx: inactive (dead). At alert for 40 min.'],
  ]);
});

test('silencing holds one System only, drops transient alerts, and sends open/recovered items once expired', async () => {
  await using d = await setup();
  await d.down(0, 'pushed-then-up');
  await d.down(0, 'pushed-stays');
  await d.pass(0.5);

  await d.silence(60, 'server-1');
  await d.up(5, 'pushed-then-up');
  await d.down(5, 'transient');
  await d.down(0, 'during-silence');
  await d.down(0, 'sshd', 'laptop-1');
  await d.pass(6);
  await d.up(20, 'transient');
  await d.pass(59);

  // Only unsilenced laptop-1 went out during server-1's silence.
  expect(d.sent.slice(1).map((m) => m.title)).toEqual(['Service down on laptop-1: sshd']);

  await d.pass(60);
  await d.pass(61);
  expect(d.sent.slice(2).map((m) => [m.priority, m.title, m.message])).toEqual([
    ['low', 'Recovered: Service down on server-1: pushed-then-up', 'Cleared. Reached alert once.'],
    [
      'high',
      'Service down on server-1: during-silence',
      'during-silence: inactive (dead). At alert for 1 h.',
    ],
  ]);
});

test('batches due items per priority (recovered first, Fleet link) and ignores closed occurrences on first pass', async () => {
  await using d = await setup();
  await d.db.sql.begin((tx) =>
    recordClosedOccurrence(tx, {
      kind: 'service_down',
      now: new Date(at(-120)),
      steps: [{ level: 'alert', reason: 'cron: inactive (dead).' }],
      subject: 'cron',
      system: 'server-1',
    }),
  );
  await d.down(0, 'nginx');
  await d.down(0, 'postgres');
  await d.pass(0.5);
  await d.up(1, 'nginx');
  await d.up(1, 'postgres');
  await d.down(10, 'redis');
  await d.down(10, 'sshd', 'laptop-1');

  await d.pass(11);

  expect(d.sent).toEqual([
    {
      click: 'https://dashboard.example/',
      message: [
        'Service down on server-1: nginx. nginx: inactive (dead). At alert for under a minute.',
        'Service down on server-1: postgres. postgres: inactive (dead). At alert for under a minute.',
      ].join('\n'),
      priority: 'high',
      title: '2 alerts',
    },
    {
      click: 'https://dashboard.example/',
      message: [
        'Service down on server-1: nginx. Cleared. Reached alert once.',
        'Service down on server-1: postgres. Cleared. Reached alert once.',
      ].join('\n'),
      priority: 'low',
      title: '2 recovered',
    },
    {
      click: 'https://dashboard.example/',
      message: [
        'Service down on laptop-1: sshd. sshd: inactive (dead). At alert for 1 min.',
        'Service down on server-1: redis. redis: inactive (dead). At alert for 1 min.',
      ].join('\n'),
      priority: 'high',
      title: '2 alerts',
    },
  ]);
});

test('batches cap at ten lines within 4,096 bytes and clipBytes cuts at whole characters', async () => {
  expect(clipBytes('short', 10)).toBe('short');
  expect(clipBytes('ééééé', 7)).toBe('éé…');

  await using d = await setup();
  for (let i = 0; i < 12; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- raised in order.
    await d.db.sql.begin((tx) =>
      raise(tx, {
        kind: 'service_down',
        now: new Date(at(0)),
        reason: `Unhealthy: ${'é'.repeat(2000)}.`,
        subject: `svc-${String(i).padStart(2, '0')}`,
        system: 'server-1',
      }),
    );
  }

  await d.pass(0.5);

  const lines = d.sent[0]?.message.split('\n') ?? [];
  expect(d.sent[0]?.title).toBe('12 alerts');
  expect(lines).toHaveLength(11);
  expect(lines.at(-1)).toBe('And 2 more.');
  expect(new TextEncoder().encode(d.sent[0]?.message).length).toBeLessThanOrEqual(4096);
});

test('Hub clock skew names whose clock is wrong', async () => {
  await using d = await setup();
  await d.db.sql.begin((tx) =>
    raise(tx, {
      kind: 'clock_skew',
      level: 'alert',
      now: new Date(at(0)),
      reason: "The Hub's clock is 6 min behind.",
      subject: 'hub',
      system: 'server-1',
    }),
  );

  await d.pass(1);

  expect(d.sent[0]?.title).toBe("Clock skew on server-1: Hub's clock");
});

test('unpairing suppresses delivery and closes open deliveries without recovery so re-pairing starts fresh', async () => {
  await using d = await setup();
  await d.down(0, 'sshd', 'laptop-1');
  await d.pass(0.5);
  await d.down(0.6, 'cron', 'laptop-1');
  await unpair(d.db.sql, 'laptop-1');
  await d.pass(1);
  // cron was never delivered while unpaired; clear both before re-pairing.
  expect(d.sent.map((m) => m.title)).toEqual(['Service down on laptop-1: sshd']);
  await d.up(2, 'sshd', 'laptop-1');
  await d.up(2, 'cron', 'laptop-1');
  await d.pass(30);
  await storeToken(d.db.sql, { pairedAt: at(40), system: 'laptop-1', token: 'laptop-token-2' });
  await d.down(41, 'sshd', 'laptop-1');
  await d.pass(41.5);

  expect(d.sent.map((m) => m.title)).toEqual([
    'Service down on laptop-1: sshd',
    'Service down on laptop-1: sshd',
  ]);
  expect(
    await d.db
      .sql`SELECT closed_at, recovered_at FROM deliveries WHERE subject = 'sshd' ORDER BY id`,
  ).toEqual([
    { closed_at: new Date(NOW), recovered_at: null },
    { closed_at: null, recovered_at: null },
  ]);
});

// When the current run of failed sends began, none when delivery is not failing.
const failingSince = async (d: Awaited<ReturnType<typeof setup>>) => {
  const rows: { failing_since: Date | null }[] = await d.db.sql`
    SELECT failing_since FROM delivery_status
  `;
  return rows.map((row) => row.failing_since?.getTime() ?? null);
};

test('a refused recovered message does not block pushes, retries later, and clears failing_since when a push gets through', async () => {
  await using d = await setup();
  await d.down(0, 'nginx');
  await d.pass(0.5);
  await d.up(1, 'nginx');
  await d.down(11, 'postgres');
  d.channel.refuses = 'low';

  expect(await failure(d.pass(11.5))).toEqual(new Error('ntfy is unreachable'));
  // The recovered message failed first, then the push got through and ended the run.
  expect(await failingSince(d)).toEqual([null]);

  d.channel.refuses = undefined;
  await d.pass(12);

  expect(d.sent.map((m) => m.title)).toEqual([
    'Service down on server-1: nginx',
    'Service down on server-1: postgres',
    'Recovered: Service down on server-1: nginx',
  ]);
});

test('two Hubs sharing a database send a push once', async () => {
  await using d = await setup();
  await d.down(0);
  const sent: Message[] = [];
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const { promise: sending, resolve: startSending } = Promise.withResolvers<void>();
  const slow = deliverAlerts(d.db.sql, () =>
    Promise.resolve({
      dashboard: DASHBOARD,
      now: at(0.5),
      send: async (message) => {
        startSending();
        await held;
        sent.push(message);
      },
    }),
  );
  // The second Hub's pass finds the first one's running and sends nothing.
  await sending;
  await d.pass(0.5);
  release();
  await slow;
  await d.pass(1);

  expect([...sent, ...d.sent].map((m) => m.title)).toEqual(['Service down on server-1: nginx']);
});

test('failing_since tracks the first failure, persists across retries and idle passes, resets on success, and restarts on next failure', async () => {
  await using d = await setup();
  await d.down(0);
  d.channel.down = true;

  await failure(d.pass(1));
  expect(await failingSince(d)).toEqual([at(1)]);

  await failure(d.pass(5));
  expect(await failingSince(d)).toEqual([at(1)]);

  // A pass with nothing due leaves the run as it was.
  await d.up(5.5);
  await d.pass(6);
  expect(await failingSince(d)).toEqual([at(1)]);

  await d.down(7, 'postgres');
  d.channel.down = false;
  await d.pass(8);
  expect(await failingSince(d)).toEqual([null]);

  await d.down(9, 'redis');
  d.channel.down = true;
  await failure(d.pass(10));
  expect(await failingSince(d)).toEqual([at(10)]);
});

test('clearing the run, as serve does with delivery off, leaves no status behind', async () => {
  await using d = await setup();
  await d.down(0);
  d.channel.down = true;
  await failure(d.pass(1));

  await clearFailingRun(d.db.sql);

  expect(await failingSince(d)).toEqual([null]);
});
