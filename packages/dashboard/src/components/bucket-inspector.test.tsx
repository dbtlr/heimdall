import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { BucketInspection } from '../server/system-detail-types.ts';
import { BucketInspector } from './bucket-inspector.tsx';

const HOUR = 3_600_000;
const T = Date.UTC(2026, 9, 6);

const bucket = (costs: Partial<BucketInspection>): BucketInspection => ({
  bucketMs: 3 * HOUR,
  conditions: [],
  costUsd: 0,
  cpu: undefined,
  day: undefined,
  end: T + 3 * HOUR,
  load1: undefined,
  memory: undefined,
  processes: [],
  rebootedAt: undefined,
  requests: 0,
  rollups: 36,
  samplesPruned: false,
  sessions: 1,
  t: T,
  unpricedRequests: 0,
  ...costs,
});

test('a bucket and its day state missing prices as the cost bar over them does', () => {
  const html = renderToStaticMarkup(
    <BucketInspector
      bucket={bucket({
        // One request priced at $0 beside an unpriced one, and none priced in the bucket.
        day: { costUsd: 0, end: T + 24 * HOUR, requests: 2, start: T, unpricedRequests: 1 },
        requests: 1,
        unpricedRequests: 1,
      })}
      failed={false}
    />,
  );
  const text = html.replaceAll(/<[^>]*>/gu, '');
  expect(text).toContain('Agent costNo list price in this bucket');
  expect(text).toContain('at least $0.00 that day, as its cost bar shows');
});
