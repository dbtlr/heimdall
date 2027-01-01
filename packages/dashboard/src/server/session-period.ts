import type { SQL } from 'bun';

import { validZone } from '../lib/agents-search.ts';
import { isRunning } from '../lib/home-agents.ts';
import { AGENTS_RANGES } from './agents-overview-types.ts';
import type { AgentsRange, PeriodTotals } from './agents-overview-types.ts';
import { agentsPeriod, periodEnd, sessionsPeriod } from './agents-overview.ts';
import type {
  SessionKey,
  SessionPage,
  SessionPeriod,
  SessionRequest,
} from './session-view-types.ts';
import { parseSessionInput, readSessionView } from './session-view.ts';

type PeriodInput = { range: AgentsRange; timeZone: string };

// The Session page's read input: the Session's key, and the Agents period
// when the input names a known range and zone. Without one, or with an
// unknown one, the page shows the Session's lifetime alone.
export const parseSessionPageInput = (
  input: unknown,
): SessionKey & { period: PeriodInput | undefined } => {
  const key = parseSessionInput(input);
  const field = (name: string): unknown =>
    typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
  const known = AGENTS_RANGES.find((candidate) => candidate === field('range'));
  const zone = validZone(field('timeZone'));
  return {
    ...key,
    period:
      known === undefined || zone === undefined ? undefined : { range: known, timeZone: zone },
  };
};

// What a Session's requests in an Agents period cost: the requests from the
// period's start through the clock tolerance past `now`, the bounds the
// Agents table reads, so the page and the table's row agree on a Session
// that crosses the period's start.
export const sessionPeriod = (
  requests: readonly Pick<SessionRequest, 'at' | 'costUsd'>[],
  input: { now: number; range: AgentsRange; timeZone: string },
): SessionPeriod => {
  const { from, to } = sessionsPeriod(agentsPeriod(input), input.now);
  const totals: PeriodTotals = { pricedCostUsd: 0, requests: 0, unpricedRequests: 0 };
  for (const { at, costUsd } of requests) {
    if (at >= from.getTime() && at <= to.getTime()) {
      totals.requests += 1;
      if (costUsd === undefined) {
        totals.unpricedRequests += 1;
      } else {
        totals.pricedCostUsd += costUsd;
      }
    }
  }
  return { ...totals, from: from.getTime(), range: input.range, to: to.getTime() };
};

// The Session page's read: the Session, and its share of the period the page
// was opened from, counted from the requests the Session read already holds.
// Undefined for a Session the Hub does not hold.
export const readSessionPage = async (
  sql: SQL,
  { now, period, ...key }: ReturnType<typeof parseSessionPageInput> & { now: number },
): Promise<SessionPage | undefined> => {
  const view = await readSessionView(sql, key);
  if (view === undefined) {
    return undefined;
  }
  // Use the same clock and request window as Agents, even across midnight.
  const through = periodEnd(now).getTime();
  return {
    ...view,
    period: period === undefined ? undefined : sessionPeriod(view.requests, { ...period, now }),
    running: view.requests.some(({ at }) => at <= through && isRunning(at, now)),
  };
};
