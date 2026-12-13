import { expect, test } from 'bun:test';

import { startHub } from '@heimdall/hub/testing';

import { readScale } from './scale.ts';

test('a missed check keeps the last confirmed warning, its original limits and the gap in daily history', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO scale_daily
    (day, statistic, observed_at, quality, value, unit, warning_limit, alert_limit, level,
     level_since, level_observed_at, changed_from) VALUES
    ('2026-12-01','max_requests','2026-12-02 01:00Z','complete',8000,'requests',7500,25000,
     'warning','2026-12-02 01:00Z','2026-12-02 01:00Z','clear'),
    ('2026-12-10','max_requests','2026-12-11 00:05Z','complete',12480,'requests',10000,30000,
     'warning','2026-12-02 01:00Z','2026-12-11 00:05Z',null),
    ('2026-12-12','max_requests','2026-12-13 00:05Z','unknown',null,'requests',10000,30000,
     'warning','2026-12-02 01:00Z','2026-12-11 00:05Z',null),
    ('2026-12-12','oldest_wait_ms','2026-12-13 00:05Z','lower_bound',90000,'ms',null,null,
     'unevaluated',null,null,null),
    ('2026-12-12','trailing','2026-12-13 00:05Z','complete',1,'passes',null,null,
     'unevaluated',null,null,null)`;
  const data = await readScale(sql, {
    now: Date.UTC(2026, 11, 13, 12),
    range: '30d',
    statistic: 'max_requests',
  });
  expect(data?.latest).toHaveLength(2);
  expect(data?.latest.find((s) => s.statistic === 'oldest_wait_ms')).toMatchObject({
    level: 'unevaluated',
    quality: 'lower_bound',
    value: 90000,
  });
  expect(data?.history.map((s) => s.day)).toEqual([1, 10, 12].map((d) => Date.UTC(2026, 11, d)));
  expect(data?.history[0]).toMatchObject({
    alertLimit: 25000,
    changedFrom: 'clear',
    warningLimit: 7500,
  });
  expect(data?.history.at(-1)).toMatchObject({
    level: 'warning',
    levelObservedAt: Date.UTC(2026, 11, 11, 0, 5),
    levelSince: Date.UTC(2026, 11, 2, 1),
    quality: 'unknown',
    value: null,
  });
  const week = await readScale(sql, {
    now: Date.UTC(2026, 11, 19, 12),
    range: '7d',
    statistic: 'max_requests',
  });
  expect(week?.history).toHaveLength(1);
  expect(week?.confirmed?.value).toBe(12480);
});

test('a missed point sample cannot move the whole page back to an older check', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO scale_daily (day,statistic,observed_at,value,quality) VALUES
    ('2026-12-09','success','2026-12-10 01:00Z',200,'complete'),
    ('2026-12-10','sessions','2026-12-11 01:00Z',50,'complete'),
    ('2026-12-11','success','2026-12-12 01:00Z',300,'complete')`;
  const data = await readScale(sql, {
    now: Date.UTC(2026, 11, 12, 12),
    range: '7d',
    statistic: 'success',
  });
  expect(data?.latest.at(-1)?.day).toBe(Date.UTC(2026, 11, 11));
});

test('the first hourly scale check can still publish after UTC midnight', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO scale_daily(day,statistic,observed_at,value,quality)
    VALUES ('2026-12-11','sessions','2026-12-12 00:45Z',21,'complete')`;
  const read = (hour: number, minute: number) =>
    readScale(sql, {
      now: Date.UTC(2026, 11, 13, hour, minute),
      range: '7d',
      statistic: 'sessions',
    });
  expect((await read(0, 30))?.to).toBe(Date.UTC(2026, 11, 11));
  expect((await read(1, 2))?.to).toBe(Date.UTC(2026, 11, 12));
  await sql`INSERT INTO scale_daily(day,statistic,observed_at,value,quality)
    VALUES ('2026-12-12','sessions','2026-12-13 00:45Z',23,'complete')`;
  expect((await read(0, 46))?.to).toBe(Date.UTC(2026, 11, 12));
});

test('a new archive starts at its first nightly observation, keeping gaps after that day', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO scale_daily(day,statistic,observed_at,value,quality)
    VALUES ('2026-12-09','sessions','2026-12-10 00:45Z',21,'complete'),
           ('2026-12-11','sessions','2026-12-12 00:45Z',22,'complete')`;
  const data = await readScale(sql, {
    now: Date.UTC(2026, 11, 13, 12),
    range: '1y',
    statistic: 'sessions',
  });
  expect(data?.from).toBe(Date.UTC(2026, 11, 9));
  expect(data?.to).toBe(Date.UTC(2026, 11, 12));
});
