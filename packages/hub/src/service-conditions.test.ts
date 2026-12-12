import { describe, expect, test } from 'bun:test';

import type { ServiceCheck, ServiceRecord } from '@heimdall/schema';

import { evaluateServiceConditions, judgeServiceDown } from './service-conditions.ts';
import type { ServiceDownFacts } from './service-conditions.ts';
import { listSystems, push, report, sampleTimes, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

// Times are on 10 October 2026.
const at = (time: string) => Date.parse(`2026-10-10T${time}Z`);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const WEB: ServiceRecord = { name: 'web', supervisor: 'systemd', unit: 'web.service' };
const DB: ServiceRecord = { name: 'db', supervisor: 'systemd-user', unit: 'db.service' };

// A record set holding the given Service records, as a Collector sends it.
const set = (...records: ServiceRecord[]) => ({
  records: records.map((record) => ({ kind: 'service', name: record.name, record })),
  unreadable: [],
});

// A Service check as a Collector sends it, in the state it has held since
// `since` on the Collector's clock.
const check = (
  service: string,
  state: string,
  since: number,
  detail = state === 'up' ? 'ActiveState=active' : 'ActiveState=failed',
) => ({ check: 'supervisor', detail, service, since, state });

// A sample every 15 seconds from `from` until before `to` on the System's
// clock, which `skew` sets apart from the Hub's: the span the System was awake.
const awake = (from: string, to: string, skew = 0) => sampleTimes(at(from) + skew, at(to) + skew);

// Sends laptop-1's Report at `time` on the Hub's clock (a time on 10 October,
// or epoch milliseconds) with the given sections and the System's awake
// `samples`, a sample at `time` unless it says otherwise.
const send = async (
  h: Hub,
  time: string | number,
  sections: { checks?: unknown; records?: unknown; samples?: number[] },
) => {
  h.clock.now = typeof time === 'number' ? time : at(time);
  const response = await push(
    h.hub,
    {
      ...report('laptop-1', sections.samples ?? [h.clock.now]),
      sentAt: h.clock.now,
      ...(sections.records === undefined ? {} : { records: sections.records }),
      ...(sections.checks === undefined ? {} : { checks: sections.checks }),
    },
    { token: 'laptop-token' },
  );
  expect(response.status).toBe(200);
};

// Evaluates Service down at `time`, then answers laptop-1's open Conditions and Timeline.
const evaluate = async (h: Hub, time: string | number) => {
  h.clock.now = typeof time === 'number' ? time : at(time);
  await evaluateServiceConditions(h.db.sql, () => h.clock.now);
  const found = (await listSystems(h.db.sql)).find((s) => s.name === 'laptop-1');
  return { open: found?.conditions ?? [], timeline: found?.timeline ?? [] };
};

// Service down raised for web at 08:03, for the tests that start from an open Condition.
const downAndEvaluated = async (h: Hub) => {
  await send(h, '08:00:00', {
    checks: { services: [check('web', 'stopped', at('07:55:00'))] },
    records: set(WEB),
    samples: awake('07:55:00', '08:00:00'),
  });
  await evaluate(h, '08:03:00');
};

const subjects = (open: { subject: string }[]) => open.map((c) => c.subject);

// A health check of a Service as a Collector sends it.
const health = (service: string, state: string, since: number, detail = 'HTTP 503') => ({
  check: 'health',
  detail,
  service,
  since,
  state,
});

describe('Service down wiring', () => {
  test('raises after 2 minutes on supervisor or health failure, and clears in the Timeline when passing', async () => {
    await using h = await startHub();
    await send(h, '08:02:30', {
      checks: {
        services: [
          check('web', 'stopped', at('08:00:30')),
          check('db', 'up', at('07:00:00')),
          health('db', 'unhealthy', at('08:00:30')),
        ],
      },
      records: set(WEB, DB),
      samples: awake('08:00:45', '08:02:45'),
    });

    const raised = await evaluate(h, '08:02:30');
    expect(raised.open).toEqual([
      {
        kind: 'service_down',
        raisedAt: at('08:02:30'),
        reason: 'Unhealthy: HTTP 503.',
        subject: 'db',
      },
      {
        kind: 'service_down',
        raisedAt: at('08:02:30'),
        reason: 'Stopped: ActiveState=failed.',
        subject: 'web',
      },
    ]);

    await send(h, '08:04:00', {
      checks: {
        services: [
          check('web', 'up', at('08:03:30')),
          check('db', 'up', at('07:00:00')),
          health('db', 'up', at('08:03:30'), 'HTTP 200'),
        ],
      },
    });
    const cleared = await evaluate(h, '08:05:00');
    expect(cleared.open).toEqual([]);
    expect(cleared.timeline.filter((e) => e.subject === 'web')).toMatchObject([
      { at: at('08:05:00'), condition: 'service_down', kind: 'cleared', subject: 'web' },
      { at: at('08:02:30'), condition: 'service_down', kind: 'raised', subject: 'web' },
    ]);
    expect(cleared.timeline.filter((e) => e.subject === 'db')).toMatchObject([
      { at: at('08:05:00'), condition: 'service_down', kind: 'cleared', subject: 'db' },
      { at: at('08:02:30'), condition: 'service_down', kind: 'raised', subject: 'db' },
    ]);
  });

  test("counts exactly 8 awake samples strictly after check start on the System's own clock, isolating other Systems", async () => {
    await using h = await startHub();
    // 8 samples starting AT 08:00:00 only gives 7 strictly after 08:00:00.
    await send(h, '08:01:45', {
      checks: { services: [check('web', 'stopped', at('08:00:00'))] },
      records: set(WEB),
      samples: awake('08:00:00', '08:02:00'),
    });
    // server-1 taking 8 samples does not help laptop-1.
    h.clock.now = at('08:02:00');
    expect(
      (
        await push(h.hub, report('server-1', awake('08:00:15', '08:02:15')), {
          token: 'server-token',
        })
      ).status,
    ).toBe(200);
    expect((await evaluate(h, '08:01:45')).open).toEqual([]);

    await send(h, '08:02:00', { samples: [at('08:02:00')] });
    expect(subjects((await evaluate(h, '08:02:00')).open)).toEqual(['web']);

    // Counts on the System's own skewed clock when ahead of the Hub.
    await using skewed = await startHub();
    const skew = 3 * HOUR;
    await send(skewed, '08:02:15', {
      checks: { services: [check('web', 'stopped', at('08:00:30') + skew)] },
      records: set(WEB),
      samples: awake('08:00:45', '08:02:30', skew),
    });
    expect((await evaluate(skewed, '08:02:15')).open).toEqual([]);
    await send(skewed, '08:02:30', { samples: [at('08:02:30') + skew] });
    expect(subjects((await evaluate(skewed, '08:02:30')).open)).toEqual(['web']);
  });

  test('counts neither silence nor sleep time toward the 2-minute failure window', async () => {
    await using silent = await startHub();
    await send(silent, '08:00:00', {
      checks: { services: [check('web', 'stopped', at('07:59:30'))] },
      records: set(WEB),
      samples: awake('07:59:30', '08:00:00'),
    });
    expect((await evaluate(silent, '08:03:00')).open).toEqual([]);
    expect((await evaluate(silent, at('08:00:00') + 3 * DAY)).open).toEqual([]);

    await using sleeper = await startHub();
    await send(sleeper, '08:01:00', {
      checks: { services: [check('web', 'stopped', at('08:00:00'))] },
      records: set(WEB),
      samples: awake('08:00:15', '08:01:15'),
    });
    const wake = at('08:00:00') + 2 * DAY;
    await send(sleeper, wake + 45_000, { samples: sampleTimes(wake, wake + 45_000) });
    expect((await evaluate(sleeper, wake + 45_000)).open).toEqual([]);
    await send(sleeper, wake + 60_000, { samples: sampleTimes(wake + 45_000, wake + 60_000) });
    expect(subjects((await evaluate(sleeper, wake + 60_000)).open)).toEqual(['web']);
  });

  test('ignores unmirrored Services and still judges Services when the files part is over budget', async () => {
    await using noRecords = await startHub();
    await send(noRecords, '08:00:00', {
      checks: { services: [check('web', 'stopped', at('07:55:00'))] },
    });
    expect((await evaluate(noRecords, '08:05:00')).open).toEqual([]);

    await using h = await startHub();
    await send(h, '08:00:00', {
      checks: {
        overBudget: { files: { bytes: 2_000_000 } },
        services: [check('web', 'stopped', at('07:55:00')), check('db', 'stopped', at('07:55:00'))],
      },
      records: set(WEB),
      samples: awake('07:55:00', '08:00:00'),
    });
    expect(subjects((await evaluate(h, '08:05:00')).open)).toEqual(['web']);
  });

  test('holds open Service down across missing, partial, or over-budget checks and over-budget records', async () => {
    await using neverChecks = await startHub();
    await send(neverChecks, '08:00:00', { records: set(WEB) });
    expect(await evaluate(neverChecks, '09:00:00')).toEqual({ open: [], timeline: [] });

    await using h = await startHub();
    await downAndEvaluated(h);
    const holdSteps: [string, { checks?: unknown; records?: unknown; samples?: number[] }][] = [
      ['08:04:00', {}],
      ['08:05:00', { checks: { files: [] } }],
      ['08:06:00', { checks: { overBudget: { services: { bytes: 2_000_000 } } } }],
      [
        '08:07:00',
        {
          checks: { services: [check('web', 'up', at('08:06:30'))] },
          records: { overBudget: { bytes: 9e6 } },
        },
      ],
    ];
    for (const [time, sections] of holdSteps) {
      // oxlint-disable-next-line no-await-in-loop -- sequential state transitions on one Hub.
      await send(h, time, sections);
      // oxlint-disable-next-line no-await-in-loop -- sequential state transitions on one Hub.
      expect((await evaluate(h, time)).open).toMatchObject([
        { raisedAt: at('08:03:00'), subject: 'web' },
      ]);
    }
  });

  test('clears a forgotten Service even when services checks are over budget or another record kind is unreadable', async () => {
    await using h = await startHub();
    await downAndEvaluated(h);
    await send(h, '08:04:00', {
      checks: { overBudget: { services: { bytes: 2_000_000 } } },
      records: set(DB),
    });
    const cleared = await evaluate(h, '08:05:00');
    expect(cleared.open).toEqual([]);
    expect(cleared.timeline).toMatchObject([
      { condition: 'service_down', kind: 'cleared', subject: 'web' },
      {},
    ]);

    await using otherUnreadable = await startHub();
    await downAndEvaluated(otherUnreadable);
    await send(otherUnreadable, '08:04:00', {
      records: { records: [], unreadable: [{ kind: 'file', name: 'web' }] },
    });
    expect((await evaluate(otherUnreadable, '08:05:00')).open).toEqual([]);
  });

  test('does not clear a forgotten Service while any service record is unreadable or has an unknown shape', async () => {
    await using h = await startHub();
    await downAndEvaluated(h);

    await send(h, '08:04:00', {
      records: { records: [], unreadable: [{ kind: 'service', name: 'web' }] },
    });
    expect((await evaluate(h, '08:05:00')).open).toMatchObject([{ subject: 'web' }]);

    await send(h, '08:06:00', {
      records: {
        records: [
          { kind: 'service', name: 'cache', record: { name: 'cache', supervisor: 'runit' } },
        ],
        unreadable: [],
      },
    });
    expect((await evaluate(h, '08:07:00')).open).toMatchObject([{ subject: 'web' }]);
  });
});

const UP = 1000;
const CUTOFF = 5000;

// A stored Service check of the supervisor kind, unless `kind` says health.
const stored = (
  service: string,
  state: ServiceCheck['state'],
  since: number,
  { detail, kind = 'supervisor' }: { detail?: string; kind?: ServiceCheck['check'] } = {},
): ServiceCheck => ({
  check: kind,
  detail: detail ?? (state === 'up' ? 'ActiveState=active' : 'ActiveState=failed'),
  service,
  since,
  state,
});

const FAILED = 4000;
const RECENT = CUTOFF;

const judge = (changes: Partial<ServiceDownFacts> = {}) =>
  judgeServiceDown({
    checks: [],
    mirrored: ['web'],
    open: [],
    recordsOverBudget: false,
    sampleCutoff: CUTOFF,
    unreadable: false,
    ...changes,
  });

const plain = (judged: ReturnType<typeof judgeServiceDown>) => Object.fromEntries(judged);

describe('judgeServiceDown', () => {
  test('raises checks strictly before the cutoff per mirrored Service, and ignores unmirrored or insufficient samples', () => {
    expect(judge({ checks: [stored('web', 'stopped', CUTOFF - 1)] })).toEqual(
      new Map([['web', { raise: 'Stopped: ActiveState=failed.' }]]),
    );
    expect(
      judge({
        checks: [stored('web', 'unhealthy', FAILED, { detail: 'HTTP 503', kind: 'health' })],
      }),
    ).toEqual(new Map([['web', { raise: 'Unhealthy: HTTP 503.' }]]));
    expect(judge({ checks: [stored('web', 'stopped', CUTOFF)] }).size).toBe(0);
    expect(judge({ checks: [stored('web', 'stopped', 0)], sampleCutoff: undefined }).size).toBe(0);
    expect(judge({ checks: [stored('web', 'stopped', FAILED)], mirrored: [] }).size).toBe(0);

    const multi = judge({
      checks: [
        stored('web', 'stopped', FAILED),
        stored('db', 'stopped', FAILED),
        stored('cache', 'up', UP),
      ],
      mirrored: ['web', 'db', 'cache'],
    });
    expect(plain(multi)).toEqual({
      cache: 'clear',
      db: { raise: 'Stopped: ActiveState=failed.' },
      web: { raise: 'Stopped: ActiveState=failed.' },
    });
  });

  test('prioritizes supervisor over health when both exceed cutoff, and falls back to health when supervisor is recent or unknown', () => {
    expect(
      judge({
        checks: [
          stored('web', 'unhealthy', FAILED, { kind: 'health' }),
          stored('web', 'stopped', FAILED - 1000),
        ],
      }).get('web'),
    ).toEqual({ raise: 'Stopped: ActiveState=failed.' });

    const unhealthy = stored('web', 'unhealthy', FAILED, { detail: 'HTTP 503', kind: 'health' });
    expect(judge({ checks: [stored('web', 'stopped', RECENT), unhealthy] }).get('web')).toEqual({
      raise: 'Unhealthy: HTTP 503.',
    });
    expect(judge({ checks: [unhealthy] }).get('web')).toEqual({ raise: 'Unhealthy: HTTP 503.' });
    expect(judge({ checks: [stored('web', 'unknown', FAILED), unhealthy] }).get('web')).toEqual({
      raise: 'Unhealthy: HTTP 503.',
    });
  });

  test('clears a Service when every check made passes, even with an unchecked supervisor', () => {
    expect(
      judge({
        checks: [stored('web', 'up', UP), stored('web', 'up', UP, { kind: 'health' })],
      }).get('web'),
    ).toBe('clear');
    expect(
      judge({
        checks: [stored('web', 'unchecked', UP), stored('web', 'up', UP, { kind: 'health' })],
      }).get('web'),
    ).toBe('clear');
  });

  test('holds while any check is unknown, unchecked, recent, failing, or absent', () => {
    const unhealthyRecent = stored('web', 'unhealthy', RECENT, { kind: 'health' });
    const cases = [
      [stored('web', 'unknown', FAILED)],
      [stored('web', 'unchecked', FAILED)],
      [stored('web', 'unknown', FAILED), stored('web', 'up', UP, { kind: 'health' })],
      [stored('web', 'stopped', RECENT)],
      [stored('web', 'up', UP), unhealthyRecent],
      [],
    ];

    for (const checks of cases) {
      expect(judge({ checks, open: ['web'] }).size).toBe(0);
    }
  });

  test('judges nothing while records are over budget, not even forgotten Services', () => {
    expect(
      judge({
        checks: [stored('web', 'up', UP)],
        mirrored: ['web'],
        open: ['web', 'gone'],
        recordsOverBudget: true,
      }).size,
    ).toBe(0);
  });

  test('clears a forgotten Service without checks unless a service record is unreadable', () => {
    expect(judge({ mirrored: ['db'], open: ['web'] })).toEqual(new Map([['web', 'clear']]));
    expect(judge({ mirrored: [], open: ['web'], unreadable: true }).size).toBe(0);
  });

  test('still raises and clears mirrored Services while another service record is unreadable', () => {
    const judged = judge({
      checks: [stored('web', 'stopped', FAILED), stored('db', 'up', UP)],
      mirrored: ['web', 'db'],
      open: ['db'],
      unreadable: true,
    });

    expect(plain(judged)).toEqual({ db: 'clear', web: { raise: 'Stopped: ActiveState=failed.' } });
  });
});
