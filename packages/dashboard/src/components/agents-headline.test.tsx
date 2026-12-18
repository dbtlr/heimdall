import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { AgentsFigures } from './agents-headline.tsx';

test('a period whose requests have no list price says so in the headline rather than $0.00', () => {
  const unpriced = { pricedCostUsd: 0, requests: 3, unpricedRequests: 3 };
  const overview = {
    range: '7d' as const,
    today: unpriced,
    totals: unpriced,
    usualByNow: undefined,
  };
  const text = renderToStaticMarkup(<AgentsFigures overview={overview} />).replaceAll(
    /<[^>]+>/gu,
    '|',
  );
  expect(text).not.toContain('$0.00');
  expect(text).toMatch(/Today\|+No list price/u);
  expect(text).toMatch(/Last 7 days\|+No list price\|+3 unpriced/u);
});
