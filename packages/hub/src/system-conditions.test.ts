import { describe, expect, test } from 'bun:test';

import { sample } from '@heimdall/schema/testing';
import type { SQL } from 'bun';

import { recordListening } from './listening.ts';
import {
  evaluateSystem,
  evaluateSystemConditions,
  judgeSystemConditions,
  SYSTEM_CONDITION_THRESHOLDS,
} from './system-conditions.ts';
import type { SystemConditionFacts, SystemConditionThresholds } from './system-conditions.ts';
import {
  listSystems,
  lockWaits,
  NOW,
  openGeneration,
  previewPurge,
  purgeSystem,
  push,
  report,
  startHub,
  unpair,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { storeToken } from './tokens.ts';
import { storeUpload } from './uploads.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const GIB = 2 ** 30;

// laptop-1 and server-1 were paired at NOW; this reads laptop-1 unless told otherwise.
const tokenOf = (system: string) => (system === 'laptop-1' ? 'laptop-token' : 'server-token');

// A disk of `totalGib` GiB with `freePercent` of it free.
const disk = (mount: string, freePercent: number, totalGib = 100) => ({
  mount,
  totalBytes: totalGib * GIB,
  usedBytes: Math.round(totalGib * GIB * (1 - freePercent / 100)),
});

// Sends a Report received at `time` with one sample carrying `disks`, and
// `sleeps` when given.
const send = async (
  h: Hub,
  time: number,
  {
    disks = [disk('/', 50)],
    sampleAt = time,
    sleeps,
    system = 'laptop-1',
  }: {
    disks?: ReturnType<typeof disk>[];
    sampleAt?: number;
    sleeps?: boolean | string;
    system?: string;
  } = {},
) => {
  h.clock.now = time;
  const base = report(system, [sampleAt]);
  const body = {
    ...base,
    samples: [{ ...sample(sampleAt), disks }],
    sentAt: time,
    ...(sleeps === undefined ? {} : { sleeps }),
  };
  expect((await push(h.hub, body, { token: tokenOf(system) })).status).toBe(200);
};

// A Report the Hub rejects, received at `time`.
const sendRejected = async (h: Hub, time: number, system = 'laptop-1') => {
  h.clock.now = time;
  expect((await push(h.hub, { system }, { token: tokenOf(system) })).status).toBe(422);
};

const evaluate = (
  h: Hub,
  time: number,
  thresholds: SystemConditionThresholds = SYSTEM_CONDITION_THRESHOLDS,
) => {
  h.clock.now = time;
  return evaluateSystemConditions(h.db.sql, () => h.clock.now, thresholds);
};

// The Hub records that it is listening every 30 seconds from `from` through `to`.
const listen = async (h: Hub, from: number, to: number) => {
  for (let at = from; at <= to; at += 30 * SECOND) {
    // oxlint-disable-next-line no-await-in-loop -- one moment after another.
    await recordListening(h.db.sql, at);
  }
};

// A System's open Conditions and Timeline.
const conditionsOf = async (h: Hub, system = 'laptop-1') => {
  const found = (await listSystems(h.db.sql)).find((s) => s.name === system);
  return { open: found?.conditions ?? [], timeline: found?.timeline ?? [] };
};

const kinds = (conditions: { kind: string }[]) => conditions.map((c) => c.kind);

// `sql`, whose transactions run `pause` once they have read whether a System is paired.
const pausedOncePairingIsRead = (sql: SQL, pause: () => Promise<void>): SQL =>
  new Proxy(sql, {
    get: (target, property) => {
      if (property === 'begin') {
        return (work: (tx: SQL) => Promise<unknown>) =>
          target.begin((tx) =>
            work(
              new Proxy(tx, {
                apply: (query, receiver, args: [TemplateStringsArray, ...unknown[]]) => {
                  const running: unknown = Reflect.apply(query, receiver, args);
                  const paused = async () => {
                    const rows = await running;
                    await pause();
                    return rows;
                  };
                  return args[0].join('').includes('FROM paired_systems') ? paused() : running;
                },
              }),
            ),
          );
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

// Judges `system` 11 minutes on, and meanwhile, once the pass has read that it is paired,
// unpairs it and runs `purge`. Answers how the purge ended and what is left.
const purgedWhileJudged = async (h: Hub, system: string, purge: typeof purgeSystem) => {
  const read = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  const judged = evaluateSystem(
    pausedOncePairingIsRead(h.db.sql, async () => {
      read.resolve(undefined);
      await resume.promise;
    }),
    system,
    () => NOW + 11 * MINUTE,
    SYSTEM_CONDITION_THRESHOLDS,
  );
  await read.promise;
  await unpair(h.db.sql, system);
  const purged = purge(h.db.sql, { system, transcripts: true });
  // The purge waits for the pass, or else ends before the pass goes on.
  await Promise.race([purged, lockWaits(h.db.sql, 1)]);
  resume.resolve(undefined);
  await judged;
  const { kind } = await purged;
  const [left]: { conditions: number; settings: number; systems: number }[] = await h.db.sql`
    SELECT (SELECT count(*)::int FROM conditions WHERE system = ${system}) AS conditions,
      (SELECT count(*)::int FROM hub_settings WHERE system = ${system}) AS settings,
      (SELECT count(*)::int FROM systems WHERE name = ${system}) AS systems
  `;
  return { kind, left };
};

const systemFacts = (overrides: Partial<SystemConditionFacts> = {}): SystemConditionFacts => ({
  diskLimits: SYSTEM_CONDITION_THRESHOLDS.disk,
  lastSeenAt: NOW,
  latest: undefined,
  listeningSince: undefined,
  open: [],
  pairedAt: NOW,
  sleeps: false,
  ...overrides,
});

const judge = (facts = systemFacts(), now = NOW, thresholds = SYSTEM_CONDITION_THRESHOLDS) =>
  judgeSystemConditions(facts, now, thresholds);

describe('stale System', () => {
  test('enforces 10-minute, 7-day sleeping, custom, never-seen, and outage-grace thresholds', () => {
    const awake = systemFacts({ lastSeenAt: NOW + MINUTE });
    expect(judge(awake, NOW + 11 * MINUTE).stale).toBe('clear');
    expect(judge(awake, NOW + 11 * MINUTE + SECOND).stale).toEqual({
      raise: 'Not heard from since 2026-10-06 12:01 UTC, more than 10 minutes ago.',
    });

    const sleeping = systemFacts({ lastSeenAt: NOW + MINUTE, sleeps: true });
    expect(judge(sleeping, NOW + MINUTE + 7 * DAY).stale).toBe('clear');
    expect(judge(sleeping, NOW + MINUTE + 7 * DAY + SECOND).stale).toEqual({
      raise: 'Not heard from since 2026-10-06 12:01 UTC, more than 7 days ago.',
    });

    const patient = { ...SYSTEM_CONDITION_THRESHOLDS, staleAfterMs: 2 * DAY };
    expect(judge(systemFacts(), NOW + DAY, patient).stale).toBe('clear');
    expect(judge(systemFacts(), NOW + 3 * DAY, patient).stale).toEqual({
      raise: 'Not heard from since 2026-10-06 12:00 UTC, more than 2 days ago.',
    });

    const outage = systemFacts({ listeningSince: NOW + DAY });
    expect(judge(outage, NOW + DAY + 10 * MINUTE).stale).toBe('hold');
    expect(judge(outage, NOW + DAY + 10 * MINUTE + 1).stale).toHaveProperty('raise');
    expect(judge({ ...outage, lastSeenAt: NOW + DAY }, NOW + DAY + MINUTE).stale).toBe('clear');

    const neverSeen = systemFacts({
      lastSeenAt: undefined,
      open: [{ level: 'alert', subject: '/' }],
    });
    expect(judge(neverSeen, NOW + 11 * MINUTE)).toEqual({
      disks: new Map(),
      stale: {
        raise:
          'Not heard from since it was paired at 2026-10-06 12:00 UTC, more than 10 minutes ago.',
      },
    });
  });

  test('stays one Condition while silent, clears on report, rejected report, or transcript upload, and raises anew later', async () => {
    await using h = await startHub();
    await send(h, NOW);
    await evaluate(h, NOW + 11 * MINUTE);
    await evaluate(h, NOW + 12 * MINUTE);
    expect((await conditionsOf(h)).timeline).toHaveLength(1);

    // Cleared by normal Report, Timeline keeps both, later silence raises new occurrence.
    await send(h, NOW + 13 * MINUTE);
    await evaluate(h, NOW + 14 * MINUTE);
    const cleared = await conditionsOf(h);
    expect(cleared.open).toEqual([]);
    expect(cleared.timeline).toEqual([
      { at: NOW + 14 * MINUTE, condition: 'system_stale', kind: 'cleared', subject: '' },
      expect.objectContaining({ at: NOW + 11 * MINUTE, condition: 'system_stale', kind: 'raised' }),
    ]);

    await evaluate(h, NOW + 24 * MINUTE);
    expect((await conditionsOf(h)).open).toEqual([
      expect.objectContaining({ raisedAt: NOW + 24 * MINUTE }),
    ]);

    // Cleared by transcript upload.
    h.clock.now = NOW + 25 * MINUTE;
    const opened = await openGeneration(
      h.hub,
      { path: 'my-project/0b1c.jsonl', source: 'claude-code' },
      { token: 'laptop-token' },
    );
    expect(opened.status).toBe(201);
    await evaluate(h, NOW + 26 * MINUTE);
    expect((await conditionsOf(h)).open).toEqual([]);

    // Cleared by rejected Report (leaving only reports_rejected).
    await evaluate(h, NOW + 37 * MINUTE);
    await sendRejected(h, NOW + 38 * MINUTE);
    await evaluate(h, NOW + 39 * MINUTE);
    expect(kinds((await conditionsOf(h)).open)).toEqual(['reports_rejected']);
  });

  test('withholds stale during Hub outages (including 10-minute grace for sleeping Systems) and ignores short restarts', async () => {
    await using h = await startHub();
    await send(h, NOW, { system: 'laptop-1' });
    await send(h, NOW, { sleeps: true, system: 'server-1' });
    await listen(h, NOW, NOW + 5 * MINUTE);

    // Judgment before listening resumes raises nothing.
    await evaluate(h, NOW + 8 * DAY);
    expect((await conditionsOf(h, 'laptop-1')).open).toEqual([]);
    expect((await conditionsOf(h, 'server-1')).open).toEqual([]);

    // Both wait 10 minutes of post-outage listening, then raise at 10m + 1s.
    await listen(h, NOW + 8 * DAY + SECOND, NOW + 8 * DAY + 10 * MINUTE + SECOND);
    await evaluate(h, NOW + 8 * DAY + 10 * MINUTE + SECOND);
    expect((await conditionsOf(h, 'laptop-1')).open).toEqual([]);
    expect((await conditionsOf(h, 'server-1')).open).toEqual([]);

    await listen(
      h,
      NOW + 8 * DAY + 10 * MINUTE + 2 * SECOND,
      NOW + 8 * DAY + 10 * MINUTE + 2 * SECOND,
    );
    await evaluate(h, NOW + 8 * DAY + 10 * MINUTE + 2 * SECOND);
    expect(kinds((await conditionsOf(h, 'laptop-1')).open)).toEqual(['system_stale']);
    expect(kinds((await conditionsOf(h, 'server-1')).open)).toEqual(['system_stale']);

    // A gap <= 2 minutes does not restart the count.
    await using restart = await startHub();
    await send(restart, NOW);
    await listen(restart, NOW, NOW + 5 * MINUTE);
    await listen(restart, NOW + 7 * MINUTE, NOW + 11 * MINUTE);
    await evaluate(restart, NOW + 11 * MINUTE);
    expect(kinds((await conditionsOf(restart)).open)).toEqual(['system_stale']);
  });

  test('recovers from an ahead Hub clock within 10 minutes, stays open across outages, and isolates paired Systems', async () => {
    await using h = await startHub();
    await send(h, NOW, { system: 'laptop-1' });
    await send(h, NOW, { system: 'server-1' });
    await listen(h, NOW, NOW + MINUTE);
    await recordListening(h.db.sql, NOW + DAY);

    await send(h, NOW + 11 * MINUTE, { system: 'server-1' });
    await listen(h, NOW + MINUTE + 30 * SECOND, NOW + 12 * MINUTE);
    await evaluate(h, NOW + 12 * MINUTE);
    expect(kinds((await conditionsOf(h, 'laptop-1')).open)).toEqual(['system_stale']);
    expect((await conditionsOf(h, 'server-1')).open).toEqual([]);

    // Open stale stays open across a later outage and clears only when heard from.
    await listen(h, NOW + 3 * 60 * MINUTE, NOW + 3 * 60 * MINUTE);
    await evaluate(h, NOW + 3 * 60 * MINUTE);
    expect((await conditionsOf(h, 'laptop-1')).open).toEqual([
      expect.objectContaining({ raisedAt: NOW + 12 * MINUTE }),
    ]);
    await send(h, NOW + 3 * 60 * MINUTE + MINUTE, { system: 'laptop-1' });
    await evaluate(h, NOW + 3 * 60 * MINUTE + 2 * MINUTE);
    expect((await conditionsOf(h, 'laptop-1')).open).toEqual([]);
  });

  test('tracks never-seen Systems from pairing or re-pairing, and keeps already-stale Systems stale across re-pairing', async () => {
    await using h = await startHub();
    // Re-pairing a never-seen System resets its pairing clock.
    await storeToken(h.db.sql, { pairedAt: NOW + DAY, system: 'server-1', token: 'new-server' });

    await evaluate(h, NOW + 10 * MINUTE);
    expect(await listSystems(h.db.sql)).toEqual([]);

    await evaluate(h, NOW + 10 * MINUTE + SECOND);
    const [laptop] = await listSystems(h.db.sql);
    expect(laptop?.name).toBe('laptop-1');
    expect(laptop?.lastSeenAt).toBeUndefined();
    expect(laptop?.conditions).toEqual([
      expect.objectContaining({
        kind: 'system_stale',
        reason:
          'Not heard from since it was paired at 2026-10-06 12:00 UTC, more than 10 minutes ago.',
      }),
    ]);

    // First Report sets real lastSeenAt and clears; later silence stays stale across re-pairing.
    await send(h, NOW + 12 * MINUTE);
    await evaluate(h, NOW + 13 * MINUTE);
    expect((await listSystems(h.db.sql)).find((s) => s.name === 'laptop-1')?.lastSeenAt).toBe(
      NOW + 12 * MINUTE,
    );
    expect((await conditionsOf(h)).open).toEqual([]);

    await evaluate(h, NOW + 23 * MINUTE);
    await storeToken(h.db.sql, {
      pairedAt: NOW + 24 * MINUTE,
      system: 'laptop-1',
      token: 'laptop-token',
    });
    await evaluate(h, NOW + 25 * MINUTE);
    expect(kinds((await conditionsOf(h)).open)).toEqual(['system_stale']);
  });

  test('judges a System while an upload of it is being stored', async () => {
    await using h = await startHub();
    await send(h, NOW);
    const storing = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const stored = storeUpload(h.db.sql, { system: 'laptop-1', token: 'laptop-token' }, () => {
      storing.resolve(undefined);
      return finish.promise;
    });
    await storing.promise;

    await evaluate(h, NOW + 11 * MINUTE);

    expect(kinds((await conditionsOf(h)).open)).toEqual(['system_stale']);
    finish.resolve(undefined);
    await stored;
  });

  test('preserves sleeps when omitted or non-boolean, and updates it when a boolean is sent', async () => {
    await using h = await startHub();
    await send(h, NOW, { sleeps: true });
    await send(h, NOW + DAY);
    await send(h, NOW + 2 * DAY, { sleeps: 'sometimes' });

    await evaluate(h, NOW + 4 * DAY);
    expect((await conditionsOf(h)).open).toEqual([]);

    await send(h, NOW + 5 * DAY, { sleeps: false });
    await evaluate(h, NOW + 5 * DAY + 11 * MINUTE);
    expect(kinds((await conditionsOf(h)).open)).toEqual(['system_stale']);
  });
});

describe('a System that is no longer paired', () => {
  test('clears stale System and low disk without touching other kinds, and stops judging', async () => {
    await using h = await startHub();
    await send(h, NOW, { disks: [disk('/', 2)] });
    await sendRejected(h, NOW + MINUTE);
    await evaluate(h, NOW + 12 * MINUTE);
    expect(kinds((await conditionsOf(h)).open).toSorted()).toEqual([
      'low_disk',
      'reports_rejected',
      'system_stale',
    ]);

    await unpair(h.db.sql, 'laptop-1');
    await evaluate(h, NOW + 13 * MINUTE);

    const { open, timeline } = await conditionsOf(h);
    expect(kinds(open)).toEqual(['reports_rejected']);
    expect(timeline.filter((entry) => entry.kind === 'cleared')).toEqual([
      { at: NOW + 13 * MINUTE, condition: 'low_disk', kind: 'cleared', subject: '/' },
      { at: NOW + 13 * MINUTE, condition: 'system_stale', kind: 'cleared', subject: '' },
    ]);

    await evaluate(h, NOW + 30 * MINUTE);
    expect(kinds((await conditionsOf(h)).open)).toEqual(['reports_rejected']);
  });

  test('direct evaluateSystem clears an unpaired System and leaves unknown Systems alone', async () => {
    await using h = await startHub();
    await send(h, NOW);
    await evaluate(h, NOW + 11 * MINUTE);
    await unpair(h.db.sql, 'laptop-1');

    for (const system of ['laptop-1', 'ghost']) {
      // oxlint-disable-next-line no-await-in-loop -- one System after the other.
      await evaluateSystem(h.db.sql, system, () => NOW + 12 * MINUTE, SYSTEM_CONDITION_THRESHOLDS);
    }

    expect((await conditionsOf(h)).open).toEqual([]);
    expect((await listSystems(h.db.sql)).map((s) => s.name)).not.toContain('ghost');
  });

  test('a System unpaired and purged while it is judged as paired is not brought back', async () => {
    await using h = await startHub();
    await send(h, NOW);

    expect(await purgedWhileJudged(h, 'laptop-1', purgeSystem)).toEqual({
      kind: 'purged',
      left: { conditions: 0, settings: 0, systems: 0 },
    });
  });

  test('a reviewed purge still stands when the pass it waited for wrote the first row of the System', async () => {
    await using h = await startHub();
    await storeToken(h.db.sql, { pairedAt: NOW, system: 'ghost', token: 'ghost-token' });
    await h.db.sql`
      INSERT INTO hub_settings (area, system, field, value, origin, set_at)
      VALUES ('conditions', 'ghost', 'disk.alert', '95', 'imported', now())
    `;

    const ended = await purgedWhileJudged(h, 'ghost', async (sql, purge) => {
      const { review } = await previewPurge(sql, { now: NOW, system: purge.system });
      return purgeSystem(sql, { ...purge, review });
    });

    expect(ended).toEqual({ kind: 'purged', left: { conditions: 0, settings: 0, systems: 0 } });
  });
});

describe('low disk', () => {
  test('grades each boundary through hysteresis, direct jumps, and custom thresholds', () => {
    let open: SystemConditionFacts['open'] = [];
    const observed = [69, 70, 79, 80, 89, 90, 85, 84, 75, 74, 65, 64, 92, 72, 64].map((used) => {
      const verdict = judge(
        systemFacts({
          latest: { disks: [{ mount: '/', totalBytes: 1000, usedBytes: used * 10 }], old: false },
          open,
        }),
      ).disks.get('/');
      if (verdict === undefined || verdict === 'hold') {
        throw new Error('Expected a disk judgment.');
      }
      open = verdict === 'clear' ? [] : [{ level: verdict.level, subject: '/' }];
      return verdict === 'clear' ? null : verdict.level;
    });
    expect(observed).toEqual([
      null,
      'note',
      'note',
      'warning',
      'warning',
      'alert',
      'alert',
      'warning',
      'warning',
      'note',
      'note',
      null,
      'alert',
      'note',
      null,
    ]);

    expect(
      judge(
        systemFacts({
          diskLimits: { alert: 90, hysteresis: 5, note: 60, warning: 75 },
          latest: { disks: [disk('/', 30)], old: false },
        }),
      ).disks.get('/'),
    ).toMatchObject({ level: 'note' });
  });

  test('old Vitals hold open levels and missing mounts while still allowing escalation', () => {
    expect(
      judge(
        systemFacts({
          latest: { disks: [disk('/', 50)], old: true },
          open: [
            { level: 'alert', subject: '/' },
            { level: 'alert', subject: '/data' },
          ],
        }),
      ).disks,
    ).toEqual(new Map());
    expect(
      judge(
        systemFacts({
          latest: { disks: [disk('/', 5)], old: true },
          open: [{ level: 'note', subject: '/' }],
        }),
      ).disks.get('/'),
    ).toEqual({ level: 'alert', raise: '5.0 GiB free of 100.0 GiB (5.0%).' });
  });

  test('judges per mount, handles zero-size and over-used mounts, and takes the tightest duplicate', () => {
    expect(
      judge(
        systemFacts({
          latest: { disks: [disk('/', 50), disk('/data', 3), disk('/boot', 8, 1)], old: false },
        }),
      ).disks,
    ).toEqual(
      new Map<string, 'clear' | { level: 'alert'; raise: string }>([
        ['/', 'clear'],
        ['/data', { level: 'alert', raise: '3.0 GiB free of 100.0 GiB (3.0%).' }],
        ['/boot', { level: 'alert', raise: '81.9 MiB free of 1.0 GiB (8.0%).' }],
      ]),
    );

    const zeroLatest = { disks: [{ mount: '/data', totalBytes: 0, usedBytes: 0 }], old: false };
    expect(
      judge(
        systemFacts({
          latest: zeroLatest,
          open: [
            { level: 'alert', subject: '/' },
            { level: 'alert', subject: '/data' },
          ],
        }),
      ).disks,
    ).toEqual(
      new Map([
        ['/data', 'hold'],
        ['/', 'clear'],
      ]),
    );

    expect(
      judge(
        systemFacts({
          latest: { disks: [{ mount: '/', totalBytes: 100, usedBytes: 120 }], old: false },
        }),
      ).disks.get('/'),
    ).toEqual({ level: 'alert', raise: '0 B free of 100 B (0.0%).' });

    const tight = disk('/', 5);
    const loose = disk('/', 50);
    const sizeless = { mount: '/', totalBytes: 0, usedBytes: 0 };
    for (const disks of [
      [tight, loose],
      [loose, tight],
      [sizeless, tight],
      [tight, sizeless],
      [disk('/', 5, 50), tight],
      [tight, disk('/', 5, 50)],
    ]) {
      const verdict = judge(systemFacts({ latest: { disks, old: false } })).disks.get('/');
      expect(verdict).toEqual({
        level: 'alert',
        raise: disks.some((d) => d.totalBytes === 50 * GIB)
          ? '2.5 GiB free of 50.0 GiB (5.0%).'
          : '5.0 GiB free of 100.0 GiB (5.0%).',
      });
    }
  });

  test('raises below 10% free, updates reason in place, and clears when a mount disappears', async () => {
    await using h = await startHub();
    await send(h, NOW, { disks: [disk('/', 9.9), disk('/data', 3)] });
    await evaluate(h, NOW + MINUTE);
    expect((await conditionsOf(h)).open).toEqual([
      {
        kind: 'low_disk',
        raisedAt: NOW + MINUTE,
        reason: '9.9 GiB free of 100.0 GiB (9.9%).',
        subject: '/',
      },
      {
        kind: 'low_disk',
        raisedAt: NOW + MINUTE,
        reason: '3.0 GiB free of 100.0 GiB (3.0%).',
        subject: '/data',
      },
    ]);

    await send(h, NOW + 2 * MINUTE, { disks: [disk('/', 4)] });
    await evaluate(h, NOW + 3 * MINUTE);
    const { open, timeline } = await conditionsOf(h);
    expect(open).toEqual([
      expect.objectContaining({
        raisedAt: NOW + MINUTE,
        reason: '4.0 GiB free of 100.0 GiB (4.0%).',
        subject: '/',
      }),
    ]);
    expect(timeline[0]).toEqual({
      at: NOW + 3 * MINUTE,
      condition: 'low_disk',
      kind: 'cleared',
      subject: '/data',
    });
  });

  test('uses samples within 5 minutes ahead of the Hub clock and ignores far-future samples', async () => {
    await using h = await startHub();
    await send(h, NOW, { disks: [disk('/', 5)], sampleAt: NOW + DAY });
    await send(h, NOW + MINUTE, { disks: [disk('/', 5)], sampleAt: NOW + 4 * MINUTE });
    await evaluate(h, NOW + 2 * MINUTE);
    expect(kinds((await conditionsOf(h)).open)).toEqual(['low_disk']);

    await send(h, NOW + 5 * MINUTE, { disks: [disk('/', 50)] });
    await evaluate(h, NOW + 6 * MINUTE);
    expect((await conditionsOf(h)).open).toEqual([]);
  });

  test('a System with no samples left holds open low_disk', async () => {
    await using h = await startHub();
    await send(h, NOW, { disks: [disk('/', 1)] });
    await evaluate(h, NOW + MINUTE);
    await h.db.sql`DELETE FROM vitals_samples`;

    await evaluate(h, NOW + 2 * MINUTE);

    expect(kinds((await conditionsOf(h)).open)).toEqual(['low_disk']);
  });
});
