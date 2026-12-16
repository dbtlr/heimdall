import { SESSION_COSTS_MAX_MODELS, SESSION_COSTS_MAX_ROWS } from '@heimdall/schema';
import type { SessionCostsQuery, SessionCostsRead } from '@heimdall/schema';
import type { SQL } from 'bun';

import { breakdownTotals } from '../lib/agents-breakdown.ts';
import { validZone } from '../lib/agents-search.ts';
import { pageCount, sessionsPage } from '../lib/agents-sessions.ts';
import { isRunning } from '../lib/home-agents.ts';
import { NO_KEY } from './agents-overview-types.ts';
import type { AgentsSession, CostChart, KeyTotals, PeriodTotals } from './agents-overview-types.ts';
import { agentsPeriod, periodTotals, readPeriodCosts, sessionsPeriod } from './agents-overview.ts';
import type { Period } from './agents-overview.ts';
import { readSnapshot } from './snapshot.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const keyOf = (key: string | undefined) => (key === NO_KEY ? null : (key ?? null));

const amounts = ({ pricedCostUsd, requests, unpricedRequests }: PeriodTotals) => ({
  costUsd: unpricedRequests === 0 ? pricedCostUsd : null,
  pricedCostUsd,
  requests,
  unpricedRequests,
});

// Select the public fields explicitly. A Session's branch belongs only on the page.
const sessionOf = (session: AgentsSession, now: number) => ({
  ...amounts(session),
  firstRequestAt: iso(session.firstRequestAt),
  harness: session.harness,
  lastRequestAt: iso(session.lastRequestAt),
  models: session.models.slice(0, SESSION_COSTS_MAX_MODELS).map(keyOf),
  project: session.project ?? null,
  running: isRunning(session.lastRequestAt, now),
  sessionId: session.sessionId,
  source: session.source,
  system: session.system,
  topModel: keyOf(session.topModel),
});

const rowOf = (row: KeyTotals) => ({ ...amounts(row), key: keyOf(row.key) });

const compareRows = (left: KeyTotals, right: KeyTotals) => {
  if (left.pricedCostUsd !== right.pricedCostUsd) {
    return right.pricedCostUsd - left.pricedCostUsd;
  }
  if (left.key === right.key) {
    return 0;
  }
  if (left.key === NO_KEY || right.key === NO_KEY) {
    return left.key === NO_KEY ? 1 : -1;
  }
  return left.key < right.key ? -1 : 1;
};

// Show only the part of each local hour or day the chart actually read.
const bucketsOf = ({ buckets, cells }: CostChart, period: Period) => {
  const result = buckets.map(({ start, end }, i) => ({
    from: i === 0 ? period.from.toISOString() : iso(start),
    pricedCostUsd: 0,
    to: i === buckets.length - 1 ? period.to.toISOString() : iso(end),
    unpricedRequests: 0,
  }));
  for (const cell of cells) {
    const bucket = result[cell.bucket];
    if (bucket !== undefined) {
      bucket.pricedCostUsd += cell.pricedCostUsd;
      bucket.unpricedRequests += cell.unpricedRequests;
    }
  }
  return result;
};

export const readSessionCosts = async (
  sql: SQL,
  { now, query }: { now: number; query: SessionCostsQuery },
): Promise<SessionCostsRead | string> => {
  const { by = 'project', page = 1, range = 'today', sort = 'cost' } = query;
  const timeZone = validZone(query.timeZone ?? 'UTC');
  if (timeZone === undefined) {
    return `The dashboard does not know the time zone ${JSON.stringify(query.timeZone)}.`;
  }
  const input = { now, range, timeZone };
  const period = sessionsPeriod(
    { ...agentsPeriod(input), project: query.project, system: query.system },
    now,
  );
  const { chart, models, sessions } = await readSnapshot(sql, (tx) =>
    readPeriodCosts(tx, period, input),
  );
  const rows = breakdownTotals(sessions, models)[by].toSorted(compareRows);
  const pages = pageCount(sessions.length);
  const shown =
    page > pages
      ? []
      : sessionsPage(sessions, { by, dir: 'desc', page, pick: undefined, sort }, now).sessions;
  return {
    breakdown: {
      by,
      rows: rows.slice(0, SESSION_COSTS_MAX_ROWS).map(rowOf),
    },
    buckets: bucketsOf(chart, period),
    now: iso(now),
    omitted: {
      models: shown.reduce(
        (sum, s) => sum + Math.max(0, s.models.length - SESSION_COSTS_MAX_MODELS),
        0,
      ),
      rows: Math.max(0, rows.length - SESSION_COSTS_MAX_ROWS),
      sessions: sessions.length - shown.length,
    },
    page,
    pages,
    period: { from: period.from.toISOString(), range, timeZone, to: period.to.toISOString() },
    sessions: shown.map((session) => sessionOf(session, now)),
    sort,
    totals: {
      ...amounts(periodTotals(sessions)),
      sessions: sessions.length,
      systems: new Set(sessions.map((s) => s.system)).size,
    },
  };
};
