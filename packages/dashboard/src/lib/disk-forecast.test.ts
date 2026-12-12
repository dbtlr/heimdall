import { expect, test } from 'bun:test';

import { countdownWords, diskForecast, forecastWords } from './disk-forecast.ts';

const GIB = 1024 ** 3;
const BANDS = { alert: 90, note: 70, warning: 80 };
const disk = (usedGiB: number) => ({ mount: '/', totalBytes: 100 * GIB, usedBytes: usedGiB * GIB });
const growing = (gibPerDay: number) => ({ bytesPerDay: gibPerDay * GIB });

test('projects days to the next band above current use, then full, or full when bands are absent', () => {
  expect(diskForecast({ bands: BANDS, disk: disk(74), growth: growing(2) })).toEqual({
    bytesPerDay: 2 * GIB,
    days: 3,
    kind: 'growing',
    percent: 80,
  });
  expect(diskForecast({ bands: BANDS, disk: disk(85), growth: growing(1) })).toMatchObject({
    days: 5,
    percent: 90,
  });
  expect(diskForecast({ bands: BANDS, disk: disk(95), growth: growing(1) })).toMatchObject({
    days: 5,
    percent: 100,
  });
  expect(diskForecast({ bands: undefined, disk: disk(10), growth: growing(1) })).toMatchObject({
    days: 90,
    percent: 100,
  });
});

test('returns no forecast when growth is below 1 MiB/day or when no trend is available', () => {
  for (const bytesPerDay of [24_293, 0, -GIB]) {
    expect(diskForecast({ bands: BANDS, disk: disk(50), growth: { bytesPerDay } })).toEqual({
      kind: 'none',
      reason: 'not-growing',
    });
  }
  expect(diskForecast({ bands: BANDS, disk: disk(50), growth: undefined })).toEqual({
    kind: 'none',
    reason: 'few-readings',
  });
});

test('a zero-size mount reports unknown-size regardless of growth', () => {
  for (const growth of [undefined, growing(2), growing(0)]) {
    const forecast = diskForecast({ bands: BANDS, disk: { ...disk(0), totalBytes: 0 }, growth });
    expect(forecast).toEqual({ kind: 'none', reason: 'unknown-size' });
    expect(forecastWords(forecast)).toBe('Disk size is unknown or zero, so no forecast.');
  }
});

test('formats growing, full, not-growing, and few-readings forecasts', () => {
  const growth = diskForecast({ bands: BANDS, disk: disk(74), growth: growing(2) });
  expect(forecastWords(growth)).toBe('+2.0 GiB a day · 80% in about 3 days');
  expect(forecastWords(diskForecast({ bands: BANDS, disk: disk(100), growth: growing(1) }))).toBe(
    '+1.0 GiB a day · full now',
  );
  expect(forecastWords({ kind: 'none', reason: 'not-growing' }, false, 7 * 86_400_000)).toBe(
    'Not growing over the last 7 days, so no forecast.',
  );
  expect(forecastWords({ kind: 'none', reason: 'few-readings' })).toBe(
    'Under a day of readings, so no forecast.',
  );
});

test('quiet forecasts anchor countdowns, full state, and flat windows to the newest reading', () => {
  expect(
    forecastWords(diskForecast({ bands: BANDS, disk: disk(74), growth: growing(2) }), true),
  ).toBe('+2.0 GiB a day · 80% in about 3 days from the newest reading');
  expect(forecastWords({ kind: 'none', reason: 'not-growing' }, true, 7 * 86_400_000)).toBe(
    'Not growing over the 7 days to the newest reading, so no forecast.',
  );
  expect(forecastWords({ bytesPerDay: GIB, days: 0, kind: 'growing', percent: 100 }, true)).toBe(
    '+1.0 GiB a day · full at the newest reading',
  );
  expect(countdownWords(0, true)).toBe('at the newest reading');
  expect(countdownWords(0, false)).toBe('now');
});

test('size changes explain the shorter fitted interval', () => {
  expect(
    forecastWords(
      diskForecast({ bands: BANDS, disk: disk(50), growth: undefined, sizeChanged: true }),
    ),
  ).toBe('Under a day of readings since the size changed, so no forecast.');
  const flat = diskForecast({
    bands: BANDS,
    disk: disk(50),
    growth: growing(0),
    sizeChanged: true,
  });
  expect(forecastWords(flat, false, 3 * 86_400_000)).toBe(
    'Not growing over the last 3 days, so no forecast.',
  );
  expect(forecastWords(flat, true, 3 * 86_400_000)).toBe(
    'Not growing over the 3 days to the newest reading, so no forecast.',
  );
});
