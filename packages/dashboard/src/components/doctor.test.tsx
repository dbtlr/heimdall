import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { DAY_MS } from '../server/scale-types.ts';
import type { ScaleReading } from '../server/scale-types.ts';
import { Measurement } from './doctor.tsx';

const day = Date.UTC(2026, 11, 11);
const confirmed: ScaleReading = {
  alertLimit: 30000,
  changedFrom: 'clear',
  day,
  level: 'warning',
  levelObservedAt: day + DAY_MS + 300000,
  levelSince: day + DAY_MS + 300000,
  observedAt: day + DAY_MS + 300000,
  quality: 'complete',
  statistic: 'max_requests',
  unit: 'requests',
  value: 12480,
  warningLimit: 10000,
};
test('Doctor dates the request chart by check and separates the held warning from the missing reading', () => {
  const missed: ScaleReading = {
    ...confirmed,
    changedFrom: null,
    day: day + DAY_MS,
    observedAt: confirmed.observedAt + DAY_MS,
    quality: 'unknown',
    value: null,
  };
  const html = renderToStaticMarkup(
    <Measurement
      statistic="max_requests"
      data={{
        confirmed,
        from: day - 5 * DAY_MS,
        history: [confirmed, missed],
        latest: [missed],
        to: day + DAY_MS,
      }}
    />,
  );
  expect(html).toContain('12,480');
  expect(html).toContain('Confirmed 12 Dec');
  expect(html).toContain('13 Dec · Missed');
  expect(html).toContain('The warning stays open');
  expect(html).toContain('10,000 warning');
  expect(html).toContain('30,000 alert');
  expect(html).toContain('Unknown');
});

test('a day with nobody set aside has no applicable wait and cannot look like a missed check', () => {
  const wait: ScaleReading = {
    ...confirmed,
    alertLimit: null,
    changedFrom: null,
    level: 'unevaluated',
    levelObservedAt: null,
    levelSince: null,
    quality: 'inapplicable',
    statistic: 'oldest_wait_ms',
    unit: 'ms',
    value: null,
    warningLimit: null,
  };
  const html = renderToStaticMarkup(
    <Measurement
      statistic="oldest_wait_ms"
      data={{
        confirmed: undefined,
        from: day - 6 * DAY_MS,
        history: [wait],
        latest: [wait],
        to: day,
      }}
    />,
  );
  expect(html).toContain('Not applicable');
  expect(html).not.toContain('Confirmed');
  expect(html).not.toContain('Level changes');
});

test('a held alert still shows both applicable limits when all readings in the range are missing', () => {
  const alert: ScaleReading = {
    ...confirmed,
    changedFrom: null,
    day: day + DAY_MS,
    level: 'alert',
    observedAt: confirmed.observedAt + DAY_MS,
    quality: 'unknown',
    value: null,
  };
  const html = renderToStaticMarkup(
    <Measurement
      statistic="max_requests"
      data={{
        confirmed: undefined,
        from: day - 5 * DAY_MS,
        history: [alert],
        latest: [alert],
        to: day + DAY_MS,
      }}
    />,
  );
  expect(html).toContain('10,000 warning');
  expect(html).toContain('30,000 alert');
  expect(html).toContain('The alert stays open');
  expect(html).not.toContain('>Confirmed ');
});

test('one recorded night draws one dated point with a finite scale', () => {
  const html = renderToStaticMarkup(
    <Measurement
      statistic="max_requests"
      data={{
        confirmed,
        from: day,
        history: [confirmed],
        latest: [confirmed],
        to: day,
      }}
    />,
  );
  expect(html).not.toContain('NaN');
  expect(html).not.toContain('No sample');
});
