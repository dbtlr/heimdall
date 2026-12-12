import { describe, expect, spyOn, test } from 'bun:test';

import { latestScheduledTime, nextScheduledTime, scheduledTimesBetween } from './schedule.ts';

const at = (iso: string) => Date.parse(iso);

const FAR_PAST = at('2020-01-01T00:00:00Z');

// The latest time `schedule` names at or before `atOrBefore`, read in `timeZone`.
const latestIn = (
  timeZone: string,
  schedule: Parameters<typeof latestScheduledTime>[0]['schedule'],
  atOrBefore: string,
  notBefore = FAR_PAST,
) => latestScheduledTime({ atOrBefore: at(atOrBefore), notBefore, schedule, timeZone });

describe('latestScheduledTime', () => {
  test('finds daily times in the System zone, including exact bounds, notBefore, and multiple entries', () => {
    expect(latestIn('America/New_York', [{ hour: 3, minute: 30 }], '2026-10-10T12:00:00Z')).toBe(
      at('2026-10-10T07:30:00Z'),
    );
    expect(latestIn('America/New_York', [{ hour: 3, minute: 30 }], '2026-10-10T07:00:00Z')).toBe(
      at('2026-10-09T07:30:00Z'),
    );
    expect(latestIn('America/New_York', [{ hour: 3, minute: 30 }], '2026-10-10T07:30:00Z')).toBe(
      at('2026-10-10T07:30:00Z'),
    );
    expect(
      latestIn(
        'America/New_York',
        [{ hour: 3, minute: 30 }],
        '2026-10-10T12:00:00Z',
        at('2026-10-10T08:00:00Z'),
      ),
    ).toBeUndefined();
    expect(
      latestIn(
        'America/New_York',
        [
          { hour: 3, minute: 30 },
          { hour: 6, minute: 0 },
        ],
        '2026-10-10T12:00:00Z',
      ),
    ).toBe(at('2026-10-10T10:00:00Z'));
  });

  test('handles day/weekday union, month filters, weekday 7, minute-only, and hour-only entries', () => {
    const dayOrWeekday = [{ day: 1, hour: 0, minute: 0, weekday: 0 }];
    expect(latestIn('America/New_York', dayOrWeekday, '2026-10-10T12:00:00Z')).toBe(
      at('2026-10-04T04:00:00Z'),
    );
    expect(latestIn('America/New_York', dayOrWeekday, '2026-10-03T12:00:00Z')).toBe(
      at('2026-10-01T04:00:00Z'),
    );
    expect(
      latestIn(
        'America/New_York',
        [{ hour: 0, minute: 0, month: 9, weekday: 0 }],
        '2026-10-10T12:00:00Z',
      ),
    ).toBe(at('2026-09-27T04:00:00Z'));
    expect(latestIn('UTC', [{ hour: 0, minute: 0, weekday: 7 }], '2026-10-10T12:00:00Z')).toBe(
      at('2026-10-04T00:00:00Z'),
    );
    expect(latestIn('UTC', [{ minute: 15 }], '2026-10-10T12:10:00Z')).toBe(
      at('2026-10-10T11:15:00Z'),
    );
    expect(latestIn('UTC', [{ hour: 3 }], '2026-10-10T12:00:00Z')).toBe(at('2026-10-10T03:59:00Z'));
    expect(latestIn('UTC', [{ hour: 3 }], '2026-10-10T03:20:30Z')).toBe(at('2026-10-10T03:20:00Z'));
  });

  test('resolves DST skipped times across 1h, 30m, midnight, and cross-day gaps', () => {
    // New York 1h skip: 02:30 falls at 03:30 EDT (after 03:15).
    expect(latestIn('America/New_York', [{ hour: 2, minute: 30 }], '2026-03-08T12:00:00Z')).toBe(
      at('2026-03-08T07:30:00Z'),
    );
    expect(latestIn('America/New_York', [{ hour: 2, minute: 30 }], '2026-03-08T07:10:00Z')).toBe(
      at('2026-03-07T07:30:00Z'),
    );
    expect(
      latestIn(
        'America/New_York',
        [
          { hour: 2, minute: 30 },
          { hour: 3, minute: 15 },
        ],
        '2026-03-08T07:45:00Z',
      ),
    ).toBe(at('2026-03-08T07:30:00Z'));
    // Lord Howe 30m skip.
    expect(
      latestIn(
        'Australia/Lord_Howe',
        [
          { hour: 2, minute: 15 },
          { hour: 2, minute: 40 },
        ],
        '2026-10-03T15:50:00Z',
      ),
    ).toBe(at('2026-10-03T15:45:00Z'));
    // Havana midnight skip.
    expect(
      latestIn(
        'America/Havana',
        [
          { hour: 0, minute: 30 },
          { hour: 1, minute: 10 },
        ],
        '2026-03-08T05:40:00Z',
      ),
    ).toBe(at('2026-03-08T05:30:00Z'));
    // Nuuk cross-day skip (23:00 -> 00:00).
    expect(
      latestIn(
        'America/Nuuk',
        [
          { hour: 23, minute: 30 },
          { hour: 0, minute: 10 },
        ],
        '2026-03-29T01:40:00Z',
      ),
    ).toBe(at('2026-03-29T01:30:00Z'));
    expect(
      latestIn(
        'America/Nuuk',
        [{ hour: 23, minute: 30 }],
        '2026-03-29T01:40:00Z',
        at('2026-03-29T01:20:00Z'),
      ),
    ).toBe(at('2026-03-29T01:30:00Z'));
  });

  test('resolves DST repeated hours to the first pass, including midnight crossings', () => {
    expect(latestIn('America/New_York', [{ hour: 1, minute: 30 }], '2026-11-01T12:00:00Z')).toBe(
      at('2026-11-01T05:30:00Z'),
    );
    expect(latestIn('America/New_York', [{ hour: 1, minute: 45 }], '2026-11-01T06:10:00Z')).toBe(
      at('2026-11-01T05:45:00Z'),
    );
    expect(latestIn('America/Havana', [{ hour: 0, minute: 45 }], '2026-11-01T05:10:00Z')).toBe(
      at('2026-11-01T04:45:00Z'),
    );
    expect(
      latestIn(
        'America/Goose_Bay',
        [{ hour: 0, minute: 0 }],
        '1988-10-30T03:30:00Z',
        at('1988-01-01T00:00:00Z'),
      ),
    ).toBe(at('1988-10-30T02:00:00Z'));
  });

  test('handles leap days, impossible dates, and unknown zones', () => {
    expect(
      latestIn('UTC', [{ day: 29, hour: 0, minute: 0, month: 2 }], '2026-10-10T12:00:00Z'),
    ).toBe(at('2024-02-29T00:00:00Z'));
    expect(latestIn('UTC', [{ day: 30, month: 2 }], '2026-10-10T12:00:00Z')).toBeUndefined();
    expect(() => latestIn('Mars/Olympus_Mons', [{ minute: 0 }], '2026-10-10T12:00:00Z')).toThrow(
      RangeError,
    );
  });
});

describe('nextScheduledTime', () => {
  // Tuesday 2026-10-06 16:00 UTC.
  const NOW = Date.UTC(2026, 9, 6, 16, 0);

  test('finds the next daily, zoned, weekly, and earliest multi-entry time strictly after `after`', () => {
    expect(
      nextScheduledTime({ after: NOW, schedule: [{ hour: 17, minute: 30 }], timeZone: 'UTC' }),
    ).toBe(Date.UTC(2026, 9, 6, 17, 30));
    expect(
      nextScheduledTime({ after: NOW, schedule: [{ hour: 3, minute: 0 }], timeZone: 'UTC' }),
    ).toBe(Date.UTC(2026, 9, 7, 3, 0));
    // 17:30 in Berlin (UTC+2 in October) is 15:30 UTC, already past.
    expect(
      nextScheduledTime({
        after: NOW,
        schedule: [{ hour: 17, minute: 30 }],
        timeZone: 'Europe/Berlin',
      }),
    ).toBe(Date.UTC(2026, 9, 7, 15, 30));
    expect(
      nextScheduledTime({
        after: Date.UTC(2026, 9, 6, 3, 0),
        schedule: [{ hour: 3, minute: 0 }],
        timeZone: 'UTC',
      }),
    ).toBe(Date.UTC(2026, 9, 7, 3, 0));
    expect(
      nextScheduledTime({
        after: NOW,
        schedule: [
          { hour: 4, minute: 0, weekday: 0 },
          { hour: 4, minute: 0, weekday: 5 },
        ],
        timeZone: 'UTC',
      }),
    ).toBe(Date.UTC(2026, 9, 9, 4, 0));
    expect(
      nextScheduledTime({
        after: Date.UTC(2026, 9, 6, 1, 0),
        schedule: [
          { hour: 17, minute: 30 },
          { hour: 3, minute: 0 },
        ],
        timeZone: 'UTC',
      }),
    ).toBe(Date.UTC(2026, 9, 6, 3, 0));
  });

  test('returns undefined for an empty schedule or unknown zone', () => {
    expect(nextScheduledTime({ after: NOW, schedule: [], timeZone: 'UTC' })).toBeUndefined();
    expect(
      nextScheduledTime({ after: NOW, schedule: [{ minute: 0 }], timeZone: 'Nowhere/Else' }),
    ).toBeUndefined();
  });

  test('handles DST skipped times without hiding earlier instants or cross-midnight skips', () => {
    expect(
      nextScheduledTime({
        after: Date.UTC(2026, 2, 8, 6, 0),
        schedule: [
          { hour: 2, minute: 30 },
          { hour: 3, minute: 10 },
        ],
        timeZone: 'America/New_York',
      }),
    ).toBe(Date.UTC(2026, 2, 8, 7, 10));
    expect(
      nextScheduledTime({
        after: Date.UTC(2026, 9, 3, 15, 0),
        schedule: [
          { hour: 2, minute: 10 },
          { hour: 2, minute: 30 },
        ],
        timeZone: 'Australia/Lord_Howe',
      }),
    ).toBe(Date.UTC(2026, 9, 3, 15, 30));
    expect(
      nextScheduledTime({
        after: Date.UTC(2026, 2, 29, 1, 10),
        schedule: [{ hour: 23, minute: 30 }],
        timeZone: 'America/Nuuk',
      }),
    ).toBe(Date.UTC(2026, 2, 29, 1, 30));
  });

  test('fires repeated hours on the first pass only and avoids extra conversions on normal days', () => {
    const schedule = [{ hour: 1, minute: 30 }];
    const timeZone = 'America/New_York';
    expect(nextScheduledTime({ after: Date.UTC(2026, 10, 1, 5, 0), schedule, timeZone })).toBe(
      Date.UTC(2026, 10, 1, 5, 30),
    );
    expect(nextScheduledTime({ after: Date.UTC(2026, 10, 1, 5, 30), schedule, timeZone })).toBe(
      Date.UTC(2026, 10, 2, 6, 30),
    );
    expect(
      nextScheduledTime({ after: Date.UTC(2026, 10, 1, 5, 59), schedule: [{}], timeZone }),
    ).toBe(Date.UTC(2026, 10, 1, 7, 0));

    const conversions = spyOn(Temporal.PlainDateTime.prototype, 'toZonedDateTime');
    try {
      expect(
        nextScheduledTime({
          after: Date.UTC(2026, 5, 17, 10, 0),
          schedule: [{}],
          timeZone: 'Europe/Berlin',
        }),
      ).toBe(Date.UTC(2026, 5, 17, 10, 1));
      expect(conversions).toHaveBeenCalledTimes(12 * 60 + 2 + 3);
    } finally {
      conversions.mockRestore();
    }
  });
});

// The times `schedule` names from `from` to `to`, read in `timeZone`, as ISO strings.
const between = (
  timeZone: string,
  schedule: Parameters<typeof scheduledTimesBetween>[0]['schedule'],
  from: string,
  to: string,
) =>
  scheduledTimesBetween({ from: at(from), schedule, timeZone, to: at(to) }).map((t) =>
    new Date(t).toISOString(),
  );

describe('scheduledTimesBetween', () => {
  test('lists every time in the span inclusive of both ends, empty for inverted span, and throws for unknown zone', () => {
    expect(
      between(
        'America/New_York',
        [
          { hour: 15, minute: 0 },
          { hour: 3, minute: 30 },
        ],
        '2026-10-10T07:30:00Z',
        '2026-10-11T07:30:00Z',
      ),
    ).toEqual(['2026-10-10T07:30:00.000Z', '2026-10-10T19:00:00.000Z', '2026-10-11T07:30:00.000Z']);
    expect(between('UTC', [{ minute: 0 }], '2026-10-10T12:00:00Z', '2026-10-10T11:00:00Z')).toEqual(
      [],
    );
    expect(() =>
      between('Mars/Olympus', [{ minute: 0 }], '2026-10-10T11:00:00Z', '2026-10-10T12:00:00Z'),
    ).toThrow(RangeError);
  });

  test('resolves DST skipped, repeated, and previous-day shifted times in span', () => {
    const schedule = [
      { hour: 2, minute: 30 },
      { hour: 3, minute: 30 },
      { hour: 1, minute: 30 },
    ];
    expect(
      between('America/New_York', schedule, '2026-03-08T00:00:00Z', '2026-03-08T23:59:00Z'),
    ).toEqual(['2026-03-08T06:30:00.000Z', '2026-03-08T07:30:00.000Z']);
    expect(
      between('America/New_York', schedule, '2026-11-01T00:00:00Z', '2026-11-01T23:59:00Z'),
    ).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T07:30:00.000Z', '2026-11-01T08:30:00.000Z']);
    expect(
      between(
        'America/Nuuk',
        [{ hour: 23, minute: 30 }],
        '2026-03-29T01:20:00Z',
        '2026-03-29T01:40:00Z',
      ),
    ).toEqual(['2026-03-29T01:30:00.000Z']);
  });

  test('converts each time on the days it spans once, however often the schedule fires', () => {
    const conversions = spyOn(Temporal.PlainDateTime.prototype, 'toZonedDateTime');
    try {
      const everyMinute = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday }));
      const listed = scheduledTimesBetween({
        from: at('2026-10-10T12:00:00Z'),
        schedule: everyMinute,
        timeZone: 'UTC',
        to: at('2026-10-10T12:13:00Z'),
      });
      expect(listed).toHaveLength(14);
      expect(conversions.mock.calls.length).toBeLessThanOrEqual(3 * 1440);
    } finally {
      conversions.mockRestore();
    }
  });
});
