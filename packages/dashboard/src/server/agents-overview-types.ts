import type { MissedTags, RoleSplit } from './role-split-types.ts';
import type { SessionKey } from './session-view-types.ts';

export const AGENTS_RANGES = ['today', '7d', '30d'] as const;
export type AgentsRange = (typeof AGENTS_RANGES)[number];

export const AGENTS_BREAKDOWNS = ['project', 'system', 'model', 'harness'] as const;
export type AgentsBreakdown = (typeof AGENTS_BREAKDOWNS)[number];

// The key a breakdown groups a request with an empty model, or a Session with
// no working directory, under: the empty string, which no model id or folder
// name can be, so no real name merges with them. The labels are only shown.
export const NO_KEY = '';
export const UNKNOWN_MODEL = 'Unknown model';
export const NO_PROJECT = 'No working directory';

export type PeriodTotals = {
  pricedCostUsd: number;
  requests: number;
  unpricedRequests: number;
};

export type AgentsSession = SessionKey &
  PeriodTotals & {
    branch: string | undefined;
    // The Session's first request, in the period or before it.
    firstRequestAt: number;
    lastRequestAt: number;
    // The models with a request in the period; NO_KEY for an empty model.
    models: string[];
    project: string | undefined;
    // The model with the most requests in the period, the first in code unit
    // order on a tie; NO_KEY for an empty model.
    topModel: string | undefined;
  };

// The Sessions table's columns that sort, in display order, and the direction.
export const SESSION_SORTS = [
  'started',
  'project',
  'harness',
  'model',
  'system',
  'duration',
  'requests',
  'cost',
] as const;
export type SessionSort = (typeof SESSION_SORTS)[number];
export type SortDirection = 'asc' | 'desc';
export const SESSIONS_PER_PAGE = 25;

// How the Sessions table is ordered, filtered, and cut into pages; `pick` is
// the key of the breakdown row, of dimension `by`, the table is filtered to.
export type SessionsQuery = {
  by: AgentsBreakdown;
  dir: SortDirection;
  page: number;
  pick: string | undefined;
  sort: SessionSort;
};

// One page of the Sessions that match the query, how many match in all, and
// how many of those are running.
export type SessionsPage = {
  page: number;
  running: number;
  sessions: AgentsSession[];
  total: number;
};

// What the cost card shows: spend over time split by the chosen breakdown,
// or each model's cost per bar on one scale.
export const COST_VIEWS = ['spend', 'models'] as const;
export type CostView = (typeof COST_VIEWS)[number];

// `model` is NO_KEY for requests with an empty model.
export type ModelTotals = PeriodTotals & { model: string };

// What one key of a breakdown cost over the period: a project, System, or
// Harness sums its Sessions, and a model its requests. NO_KEY for an unknown
// project or an empty model.
export type KeyTotals = PeriodTotals & { key: string };

// One bar of the cost chart: a local hour or a local day, from its first
// instant to the next one's.
export type CostBucket = { end: number; start: number };

// What requests in one bucket cost, per Harness, System, model, and project,
// the four ways the chart splits its bars. `project` and `model` are NO_KEY
// when unknown.
export type CostCell = {
  bucket: number;
  harness: string;
  model: string;
  pricedCostUsd: number;
  project: string;
  system: string;
  unpricedRequests: number;
};

export type CostChart = {
  buckets: CostBucket[];
  cells: CostCell[];
  // The Today range's bars span an hour; the others' a day.
  unit: 'day' | 'hour';
};

// The period's Sessions reach the browser only as these sums and the page of
// the table asked for, so the payload stays the same size however many there are.
// A project's page reads this much; the Agents page adds Today's total.
export type PeriodOverview = {
  // Each breakdown's keys, unsorted.
  breakdown: Record<AgentsBreakdown, KeyTotals[]>;
  chart: CostChart;
  from: number;
  now: number;
  range: AgentsRange;
  // The Sessions running at `now`, most expensive first.
  running: AgentsSession[];
  // How many Sessions had a request in the period, and on how many Systems.
  sessionCount: number;
  systemCount: number;
  // The page of the Sessions table the search asked for.
  table: SessionsPage;
  timeZone: string;
  totals: PeriodTotals;
  // What is usually spent by now; undefined when too few days show it.
  usualByNow: number | undefined;
};

// A running Session, priced over its whole life, with its requests in each
// bin of `AgentsOverview.recentEdges`, oldest first, subagents and every model
// included. A bin that ended before the Session's first request is null: the
// Session had not begun, which is no evidence of zero requests.
export type RunningSession = AgentsSession & { recentRequests: (number | null)[] };

export type AgentsOverview = Omit<PeriodOverview, 'running'> & {
  // The edges of the running strip's twelve five-minute bins, epoch ms: the
  // last bin starts at the five-minute mark before `now` and ends at the clock
  // tolerance past it, so a request stamped slightly ahead counts in it.
  recentEdges: number[];
  // The Sessions running at `now`, most expensive first.
  running: RunningSession[];
  // The period's Sessions with a role, and those that missed their session tag.
  missedTags: MissedTags;
  // The period's cost by role, summing to `totals`.
  roleSplit: RoleSplit;
  // What requests since local midnight cost.
  today: PeriodTotals;
};
