// The Session page's search parameters: the open tab, the request selected
// across tabs, how the Trace is narrowed, and the Agents period the page was
// opened from.

import { AGENTS_RANGES } from '../server/agents-overview-types.ts';
import type { AgentsRange } from '../server/agents-overview-types.ts';
import { validZone } from './agents-search.ts';
import type { TraceFilter } from './session.ts';

export const TABS = ['timeline', 'cost', 'trace'] as const;
export type Tab = (typeof TABS)[number];

const FILTERS: readonly TraceFilter[] = ['everything', 'main', 'subagents', 'tools'];

// The main conversation's key where an agent id is asked for.
export const MAIN = 'main';

export type SessionSearch = {
  // The agent the Trace lists alone: an agent id, or MAIN.
  agent: string | undefined;
  filter: TraceFilter;
  // The lane the Timeline points out, by agent id.
  lane: string | undefined;
  // The Agents or project period a link carried, and the zone that dates its
  // start, so the page states the Session's share of it beside its lifetime.
  range: AgentsRange | undefined;
  request: string | undefined;
  tab: Tab;
  zone: string | undefined;
};

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);

// Reads the search, dropping anything it does not know: the page opens on
// the Timeline, with the whole Trace.
export const sessionSearch = (search: Record<string, unknown>): SessionSearch => ({
  agent: text(search.agent),
  filter: FILTERS.find((filter) => filter === search.filter) ?? 'everything',
  lane: text(search.lane),
  range: AGENTS_RANGES.find((range) => range === search.range),
  request: text(search.request),
  tab: TABS.find((tab) => tab === search.tab) ?? 'timeline',
  zone: validZone(search.zone),
});
