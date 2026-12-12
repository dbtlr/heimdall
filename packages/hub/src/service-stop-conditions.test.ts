import { describe, expect, test } from 'bun:test';

import type { SentServiceStop } from '@heimdall/schema';

import { evaluateConditions } from './evaluate-conditions.ts';
import { evaluateServiceStopConditions, judgeServiceStops } from './service-stop-conditions.ts';
import type { StopRun } from './service-stop-conditions.ts';
import { SYSTEM_CONDITION_THRESHOLDS } from './system-conditions.ts';
import { NOW, push, report, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { plainRows } from './testing/postgres.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STOP: SentServiceStop = {
  exitStatus: 0,
  ongoing: false,
  restarts: 0,
  result: 'success',
  service: 'web',
  startedAt: NOW - 30_000,
  stoppedAt: NOW - 60_000,
};

const send = async (h: Hub, stops: SentServiceStop[], sentAt = NOW, includeChecks = true) => {
  h.clock.now = sentAt;
  const response = await push(
    h.hub,
    {
      ...report('laptop-1', [sentAt]),
      ...(includeChecks ? { checks: { services: [] } } : {}),
      sentAt,
      serviceStops: { stops },
    },
    { token: 'laptop-token' },
  );
  expect(response.status).toBe(200);
};

const evaluate = async (h: Hub, now = NOW) => {
  await evaluateServiceStopConditions(h.db.sql, () => now);
  const rows: { kind: string; subject: string; level: string; reason: string }[] = await h.db
    .sql`SELECT kind, subject, level, latest_reason AS reason FROM conditions WHERE cleared_at IS NULL ORDER BY system, subject`;
  return rows.map(({ kind, level, reason, subject }) => ({ kind, level, reason, subject }));
};

test('raises a note on a stop (even without checks) and updates count/times on a second stop without another transition', async () => {
  await using h = await startHub();
  await send(h, [STOP], NOW, false);

  expect(await evaluate(h)).toEqual([
    {
      kind: 'service_restarted',
      level: 'note',
      reason: 'The Service stopped once at 2026-10-06 11:59 UTC. It last stopped cleanly.',
      subject: 'web',
    },
  ]);

  await send(
    h,
    [{ ...STOP, startedAt: NOW + HOUR + 30_000, stoppedAt: NOW + HOUR }],
    NOW + 2 * HOUR,
  );

  expect(await evaluate(h, NOW + 2 * HOUR)).toMatchObject([
    {
      level: 'note',
      reason:
        'The Service stopped 2 times, first at 2026-10-06 11:59 UTC and last at 2026-10-06 13:00 UTC. It last stopped cleanly.',
    },
  ]);
  expect(
    await plainRows(
      h.db.sql<Record<string, unknown>[]>`SELECT action, level FROM condition_transitions`,
    ),
  ).toEqual([{ action: 'raised', level: 'note' }]);
});

test('stores stops older than 24h without raising and clears an open note once only old stops remain', async () => {
  await using h = await startHub();
  await send(h, [{ ...STOP, service: 'proxy', stoppedAt: NOW - DAY - 1 }]);

  expect(await evaluate(h)).toEqual([]);
  expect(
    await plainRows(
      h.db.sql<Record<string, unknown>[]>`SELECT count(*)::integer AS count FROM service_stops`,
    ),
  ).toEqual([{ count: 1 }]);
  expect(
    await plainRows(h.db.sql<Record<string, unknown>[]>`SELECT action FROM condition_transitions`),
  ).toEqual([]);

  await send(h, [STOP]);
  expect(await evaluate(h)).toMatchObject([{ subject: 'web' }]);
  expect(await evaluate(h, NOW + DAY)).toEqual([]);
  expect(
    await plainRows(
      h.db.sql<Record<string, unknown>[]>`SELECT action FROM condition_transitions ORDER BY id`,
    ),
  ).toEqual([{ action: 'raised' }, { action: 'cleared' }]);
});

test('counts only the latest run, bridging 24-hour gaps and aggregating automatic restarts', async () => {
  await using h = await startHub();
  await send(h, [
    { ...STOP, stoppedAt: NOW - 4 * DAY },
    { ...STOP, restarts: 1, stoppedAt: NOW - 2 * DAY },
    { ...STOP, restarts: 2, stoppedAt: NOW - DAY },
    { ...STOP, exitStatus: 1, result: 'exit-code', stoppedAt: NOW },
  ]);

  expect(await evaluate(h)).toMatchObject([
    {
      reason:
        'The Service stopped 3 times, first at 2026-10-04 12:00 UTC and last at 2026-10-06 12:00 UTC. It last failed (exit-code, exit status 1), with 3 automatic restarts in total.',
    },
  ]);
});

test('ending an ongoing stop updates reason without another transition, and evaluateConditions runs Service restarted', async () => {
  await using h = await startHub();
  await send(h, [{ ...STOP, exitStatus: null, ongoing: true, result: null, startedAt: null }]);
  await evaluateConditions(h.db.sql, () => NOW, SYSTEM_CONDITION_THRESHOLDS);
  expect(
    await plainRows(
      h.db.sql<
        Record<string, unknown>[]
      >`SELECT level, latest_reason AS reason FROM conditions WHERE kind = 'service_restarted'`,
    ),
  ).toMatchObject([{ level: 'note', reason: expect.stringContaining('still stopped') }]);

  await send(h, [STOP], NOW + 1000);
  expect(await evaluate(h, NOW + 1000)).toMatchObject([
    { level: 'note', reason: expect.not.stringContaining('still stopped') },
  ]);
  expect(
    await plainRows(h.db.sql<Record<string, unknown>[]>`SELECT action FROM condition_transitions`),
  ).toEqual([{ action: 'raised' }]);
});

const AT = new Date(NOW - 60_000);
const run = (changes: Partial<StopRun> = {}): StopRun => ({
  exit_status: 0,
  first_stopped_at: AT,
  ongoing: false,
  received_at: AT,
  restarts: 0,
  result: 'success',
  service: 'web',
  stopped_at: AT,
  stops: 1,
  ...changes,
});

const reasonOf = (changes: Partial<StopRun>) => {
  const judged = judgeServiceStops({ now: NOW, open: [], runs: [run(changes)] });
  return (judged.get('web') as { raise: string }).raise;
};

describe('judgeServiceStops', () => {
  test('formats clean, exit-code, signal, unknown, and ongoing stop reasons accurately', () => {
    const cases: { changes: Partial<StopRun>; words: string }[] = [
      { changes: {}, words: 'It last stopped cleanly.' },
      {
        changes: { exit_status: 1, result: 'exit-code' },
        words: 'It last failed (exit-code, exit status 1).',
      },
      {
        changes: { exit_status: null, result: 'signal' },
        words: 'It last failed (signal, exit status unknown).',
      },
      { changes: { exit_status: null, result: null }, words: 'The latest result is unknown.' },
      {
        changes: { exit_status: 1, ongoing: true, result: 'exit-code' },
        words: 'It last failed (exit-code, exit status 1); it is still stopped.',
      },
    ];
    for (const { changes, words } of cases) {
      expect(reasonOf(changes)).toBe(`The Service stopped once at 2026-10-06 11:59 UTC. ${words}`);
    }
  });

  test('counts multi-stop runs with first/last times and singular/plural automatic restarts', () => {
    const first = new Date(NOW - 2 * DAY);

    expect(reasonOf({ first_stopped_at: first, restarts: 3, stops: 3 })).toBe(
      'The Service stopped 3 times, first at 2026-10-04 12:00 UTC and last at 2026-10-06 11:59 UTC. It last stopped cleanly, with 3 automatic restarts in total.',
    );
    expect(reasonOf({ restarts: 1 })).toContain(', with 1 automatic restart in total.');
  });

  test('expires runs 24 hours after the earlier of stopped_at or received_at', () => {
    const stopped = run({ received_at: new Date(NOW - DAY), stopped_at: new Date(NOW - DAY) });
    const judge = (now: number) => judgeServiceStops({ now, open: ['web'], runs: [stopped] });
    expect(judge(NOW - 1).get('web')).toMatchObject({ raise: expect.any(String) });
    expect(judge(NOW).get('web')).toBe('clear');

    const ahead = run({ received_at: new Date(NOW), stopped_at: new Date(NOW + 5 * DAY) });
    expect(
      judgeServiceStops({ now: NOW + DAY - 1, open: [], runs: [ahead] }).get('web'),
    ).toMatchObject({ raise: expect.stringContaining('2026-10-11 12:00 UTC') });
    expect(judgeServiceStops({ now: NOW + DAY, open: [], runs: [ahead] }).size).toBe(0);
  });

  test('judges each Service independently, clears open Conditions without recent runs, and handles empty inputs', () => {
    const old = new Date(NOW - 2 * DAY);
    const judged = judgeServiceStops({
      now: NOW,
      open: ['web', 'proxy', 'gone'],
      runs: [run(), run({ received_at: old, service: 'proxy', stopped_at: old })],
    });

    expect(judged.get('web')).toMatchObject({ raise: expect.any(String) });
    expect(judged.get('proxy')).toBe('clear');
    expect(judged.get('gone')).toBe('clear');
    expect(judged.size).toBe(3);
    expect(judgeServiceStops({ now: NOW, open: [], runs: [] }).size).toBe(0);
  });
});
