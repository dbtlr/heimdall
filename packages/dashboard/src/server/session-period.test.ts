import { expect, test } from 'bun:test';

import { startHub, timeline } from '@heimdall/hub/testing';

import { readAgentsOverview } from './agents-overview.ts';
import { readSessionPage } from './session-period.ts';

// Half past midnight, so a Session that began before midnight crosses Today's start.
const NOW = Date.UTC(2026, 9, 7, 0, 30);
const MILLION = 1_000_000;

const priced = (at: number) => ({
  at,
  inputTokens: MILLION,
  model: 'test-model',
  outputTokens: 0,
});

test('a Session crossing Today’s start counts the same requests on its page as in the Agents table', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO systems (name) VALUES ('server-1')`;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('test-model', '2020-01-01', 'bundled', 1, 0, 2000000)
  `;
  await timeline(NOW).addSession(h.db.sql, {
    id: 'late',
    requests: [
      // Yesterday: lifetime only.
      priced(-3600),
      priced(-600),
      // A model with no list price.
      { at: -300, model: 'unknown-model' },
      // Stamped two minutes ahead, within the clock tolerance.
      priced(120),
      // Stamped an hour ahead: no view counts it until then.
      priced(3600),
    ],
    system: 'server-1',
  });
  const key = {
    harness: 'claude-code',
    sessionId: 'late',
    source: 'claude-code',
    system: 'server-1',
  };
  const overview = await readAgentsOverview(h.db.sql, {
    now: NOW,
    range: 'today',
    timeZone: 'UTC',
  });
  const row = overview.table.sessions.find((session) => session.sessionId === 'late');
  const view = await readSessionPage(h.db.sql, {
    ...key,
    now: NOW,
    period: { range: 'today', timeZone: 'UTC' },
  });
  if (row === undefined || view === undefined) {
    throw new Error('The Session is missing from a read.');
  }

  const { period } = view;

  expect(period).toEqual({
    from: Date.UTC(2026, 9, 7),
    pricedCostUsd: row.pricedCostUsd,
    range: 'today',
    requests: row.requests,
    to: NOW + 5 * 60_000,
    unpricedRequests: row.unpricedRequests,
  });
  expect(period).toMatchObject({ pricedCostUsd: 2, requests: 3, unpricedRequests: 1 });
  expect(view.totals.pricedCostUsd).toBe(4);
  expect(view.running).toBe(true);

  // The last eligible request is now over five minutes old. The outlier
  // an hour ahead must not keep the page refreshing.
  const later = await readSessionPage(h.db.sql, {
    ...key,
    now: NOW + 7 * 60_000 + 1,
    period: undefined,
  });
  expect(later?.running).toBe(false);
});
