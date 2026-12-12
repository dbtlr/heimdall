import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline, unpair } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

import { readActivity } from './activity.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const { addCondition, at } = timeline(NOW);
const ago = (ms: number) => -ms / 1000;

test('reads every event kind inside the window, carries stop durations, excludes notes/outside-window, and keeps escalated maintenance', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const { sql } = h.db;

  const raised = await addCondition(sql, {
    kind: 'service_down',
    raisedAt: ago(3 * HOUR),
    subject: 'caddy',
    system: 'server-1',
  });
  await addCondition(sql, {
    clearedAt: ago(HOUR),
    kind: 'drift',
    raisedAt: ago(2 * DAY),
    subject: '/etc/caddy/Caddyfile',
    system: 'laptop-1',
  });
  await addCondition(sql, { kind: 'low_disk', raisedAt: ago(9 * DAY), system: 'server-1' });
  await addCondition(sql, {
    kind: 'pending_update',
    level: 'note',
    raisedAt: ago(HOUR),
    subject: 'apt',
    system: 'server-1',
  });
  await addCondition(sql, {
    kind: 'reboot_required',
    level: 'warning',
    raisedAt: ago(5 * HOUR),
    system: 'server-1',
    transitions: [{ at: ago(HOUR), level: 'note' }],
  });
  await sql`
    INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
      ('server-1', 'ntfy', '2.11.0', NULL, ${at(ago(20 * DAY))}),
      ('server-1', 'ntfy', '2.12.0', NULL, ${at(ago(2 * HOUR))})
  `;
  await sql`
    INSERT INTO service_stops
      (system, service, stopped_at, started_at, ongoing, restarts, sent_at, received_at)
    VALUES
      ('server-1', 'web', ${at(ago(3 * HOUR))}, ${at(ago(3 * HOUR - 4 * 60_000))}, false, 2, ${at(0)}, ${at(0)}),
      ('server-1', 'ntfy', ${at(ago(2 * HOUR))}, NULL, false, 0, ${at(0)}, ${at(0)})
  `;
  await sql`
    INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at, closed_at, recovered_at)
    VALUES ('server-1', 'service_down', 'caddy', ${at(ago(3 * HOUR))}, ${at(ago(3 * HOUR))},
            ${at(ago(HOUR))}, ${at(ago(HOUR))})
  `;

  const activity = await readActivity(sql, { now: NOW, range: '7d' });
  expect(activity.systems).toEqual(['laptop-1', 'server-1']);
  expect(activity.events.find((e) => e.kind === 'alert')).toMatchObject({
    open: false,
    recoveredAt: NOW - HOUR,
  });
  expect(
    activity.events.find((e) => e.kind === 'condition' && e.conditionId === raised),
  ).toMatchObject({
    action: 'raised',
    level: 'alert',
    open: true,
  });
  expect(
    activity.events.flatMap((e) =>
      e.kind === 'condition' && e.condition === 'reboot_required' ? [[e.action, e.level]] : [],
    ),
  ).toEqual([
    ['raised', 'warning'],
    ['level_changed', 'note'],
  ]);
  expect(
    activity.events
      .filter((e) => e.kind === 'stop')
      .map(({ lasted, restarts, service }) => ({ lasted, restarts, service })),
  ).toEqual([
    { lasted: undefined, restarts: 0, service: 'ntfy' },
    { lasted: 4 * 60_000, restarts: 2, service: 'web' },
  ]);
  expect(
    activity.events.some((e) => e.kind === 'condition' && e.condition === 'pending_update'),
  ).toBe(false);
  expect(activity.events.some((e) => e.kind === 'condition' && e.condition === 'low_disk')).toBe(
    false,
  );
});

test('tracks Condition raises, level changes, and clears, marking only the latest transition of an open Condition as open', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await addCondition(h.db.sql, {
    kind: 'low_disk',
    level: 'note',
    raisedAt: ago(5 * HOUR),
    subject: '/',
    system: 'server-1',
    transitions: [{ at: ago(HOUR), level: 'alert' }],
  });
  await addCondition(h.db.sql, {
    clearedAt: ago(HOUR),
    kind: 'low_disk',
    level: 'warning',
    raisedAt: ago(3 * DAY),
    subject: '/data',
    system: 'server-1',
    transitions: [{ at: ago(2 * HOUR), level: 'alert' }],
  });

  const full = await readActivity(h.db.sql, { now: NOW, range: '24h' });
  expect(
    full.events
      .flatMap((e) =>
        e.kind === 'condition'
          ? [[e.subject, e.action, e.previousLevel, e.level, e.open, e.at]]
          : [],
      )
      .toSorted((a, b) => Number(a[5]) - Number(b[5]) || String(a[0]).localeCompare(String(b[0]))),
  ).toEqual([
    ['/', 'raised', undefined, 'note', false, NOW - 5 * HOUR],
    ['/data', 'level_changed', 'warning', 'alert', false, NOW - 2 * HOUR],
    ['/', 'level_changed', 'note', 'alert', true, NOW - HOUR],
    ['/data', 'cleared', undefined, 'alert', false, NOW - HOUR],
  ]);

  // Earlier transition stays closed when latest transition falls after the queried window.
  const earlier = await readActivity(h.db.sql, { now: NOW - 3 * HOUR, range: '24h' });
  expect(
    earlier.events.flatMap((e) => (e.kind === 'condition' ? [[e.subject, e.action, e.open]] : [])),
  ).toEqual([['/', 'raised', false]]);
});

test('scopes Activity to a single System when requested', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await addCondition(h.db.sql, { kind: 'low_disk', raisedAt: ago(HOUR), system: 'server-1' });
  await addCondition(h.db.sql, { kind: 'low_disk', raisedAt: ago(HOUR), system: 'laptop-1' });

  const activity = await readActivity(h.db.sql, { now: NOW, range: '7d', system: 'laptop-1' });
  expect(activity.events.map((e) => e.system)).toEqual(['laptop-1']);
  expect(activity.systems).toEqual(['laptop-1']);
});

test('retains Condition history and alert recoveries for unpaired Systems, labelled unpaired', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await addCondition(h.db.sql, {
    kind: 'low_disk',
    raisedAt: ago(HOUR),
    subject: '/',
    system: 'laptop-1',
  });
  await h.db.sql`
    INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at, closed_at, recovered_at)
    VALUES
      ('server-1', 'service_down', 'a', ${at(ago(3 * HOUR))}, ${at(ago(3 * HOUR))}, ${at(ago(2 * HOUR))}, NULL),
      ('laptop-1', 'service_down', 'b', ${at(ago(3 * HOUR))}, ${at(ago(3 * HOUR))}, ${at(ago(2 * HOUR))}, ${at(ago(2 * HOUR))})
  `;
  await unpair(h.db.sql, 'laptop-1');

  const activity = await readActivity(h.db.sql, { now: NOW, range: '24h' });
  expect(activity.unpaired).toEqual(['laptop-1']);
  expect(
    activity.events.flatMap((e) => (e.kind === 'alert' ? [[e.subject, e.recoveredAt]] : [])),
  ).toEqual(
    expect.arrayContaining([
      ['a', undefined],
      ['b', NOW - 2 * HOUR],
    ]),
  );
  expect(activity.events.some((e) => e.kind === 'condition' && e.system === 'laptop-1')).toBe(true);
});

const windowPlan = (sql: SQL, table: string, column: string) =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL enable_seqscan = off`;
    const rows: { 'QUERY PLAN': string }[] = await tx.unsafe(
      `EXPLAIN SELECT * FROM ${table} WHERE ${column} >= $1 AND ${column} <= $2`,
      [new Date(NOW - DAY), new Date(NOW)],
    );
    return rows.map((row) => row['QUERY PLAN']).join('\n');
  });

const timeIndexes = async (sql: SQL, table: string, column: string): Promise<string[]> => {
  const rows: { name: string }[] = await sql`
    SELECT i.relname AS name
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = x.indkey[0]
    WHERE x.indrelid = ${table}::regclass AND a.attname = ${column} AND x.indpred IS NULL
  `;
  return rows.map((row) => row.name);
};

test('every time window Activity reads uses a full leading index on its timestamp column', async () => {
  await using h = await startHub();
  for (const [table, column] of [
    ['condition_transitions', 'at'],
    ['deliveries', 'pushed_at'],
    ['service_stops', 'stopped_at'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three EXPLAIN checks on one DB.
    const [index] = await timeIndexes(h.db.sql, table, column);
    expect(index).toBeDefined();
    // oxlint-disable-next-line no-await-in-loop -- three EXPLAIN checks on one DB.
    expect(await windowPlan(h.db.sql, table, column)).toMatch(new RegExp(String.raw`\b${index}\b`));
  }
});
