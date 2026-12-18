import { stringList } from './filter-search.ts';

export const SERVICE_STATUSES = ['down', 'up', 'unknown'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];
// A restart is a filter beside the statuses, never a status of its own.
export const SERVICE_STATUS_FILTERS = ['down', 'restarted', 'updates', 'up', 'unknown'] as const;
export type ServiceStatusFilter = (typeof SERVICE_STATUS_FILTERS)[number];

export type ServiceSummary = {
  downSince: number | undefined;
  // When the checks behind a last-known up were received, while its System
  // sleeps; undefined when the status rests on current evidence.
  lastKnownAt: number | undefined;
  latestStopAt: number | undefined;
  name: string;
  // Whether a Service restarted note is open: an annotation, not a status.
  restarted: boolean;
  status: ServiceStatus;
  system: string;
  // The installed version the Hub derived, null while unknown.
  version: string | null;
  update: string | undefined;
};

const allUp = (checks: readonly { state: string }[]) =>
  checks.length > 0 && checks.every(({ state }) => state === 'up');

// A restart describes a past stop. Only Service down and current checks
// decide the status now.
export const currentServiceStatus = (checks: readonly { state: string }[], down: boolean) => {
  if (down) {
    return 'down';
  }
  return allUp(checks) ? 'up' : 'unknown';
};

// A Service's status from its evidence. An open Service down wins. Otherwise
// it is up only when its checks all pass and are current, or, while its System
// sleeps, when the checks it last held all pass: that up is last known. The
// caller passes no held checks when they were already old at Last seen. Anything else is unknown. A Service restarted note never changes the
// status (ADR-0021).
export const serviceStatus = ({
  asleep,
  current,
  down,
  held,
}: {
  asleep: boolean;
  current: boolean;
  down: boolean;
  held: readonly { state: string }[];
}): { lastKnown: boolean; status: ServiceStatus } => {
  if (down || current) {
    return { lastKnown: false, status: currentServiceStatus(held, down) };
  }
  return asleep && allUp(held)
    ? { lastKnown: true, status: 'up' }
    : { lastKnown: false, status: 'unknown' };
};

// Whether a Service counts as up in its System's figures, by `serviceStatus`.
// A Service restarted note leaves it up, as notes never make a System look
// unhealthy (ADR-0017). A System asleep is judged by the checks it last held,
// as its tile keeps the Vitals it last sent.
export const countsAsUp = (evidence: Parameters<typeof serviceStatus>[0]): boolean =>
  serviceStatus(evidence).status === 'up';

export type ServiceFilters = { status: ServiceStatusFilter[]; system: string[] };

export const servicesSearch = (search: { status?: unknown; system?: unknown }) => {
  const status = stringList(search.status).filter((value): value is ServiceStatusFilter =>
    SERVICE_STATUS_FILTERS.some((known) => known === value),
  );
  const system = stringList(search.system);
  return {
    status: status.length > 0 ? status : undefined,
    system: system.length > 0 ? system : undefined,
  };
};

// Down leads, then available updates; a restart adds no priority, however
// often it happens.
const sortRank = (row: ServiceSummary) => {
  if (row.status === 'down') {
    return 0;
  }
  if (row.update !== undefined) {
    return 1;
  }
  return row.status === 'up' ? 2 : 3;
};

const matchesStatus = (row: ServiceSummary, statuses: readonly ServiceStatusFilter[]) =>
  statuses.length === 0 ||
  statuses.some((status) => {
    if (status === 'updates') {
      return row.update !== undefined;
    }
    return status === 'restarted' ? row.restarted : row.status === status;
  });

export const sortServices = (rows: readonly ServiceSummary[]): ServiceSummary[] =>
  rows.toSorted(
    (a, b) =>
      sortRank(a) - sortRank(b) || a.name.localeCompare(b.name) || a.system.localeCompare(b.system),
  );

export const filterServices = (
  rows: readonly ServiceSummary[],
  filters: ServiceFilters,
): ServiceSummary[] =>
  rows.filter(
    (row) =>
      matchesStatus(row, filters.status) &&
      (filters.system.length === 0 || filters.system.includes(row.system)),
  );

// Each section's counts describe a chip on its own, constrained only by the other section.
export const serviceFilterCounts = (rows: readonly ServiceSummary[], filters: ServiceFilters) => {
  const status: Record<ServiceStatusFilter, number> = {
    down: 0,
    restarted: 0,
    unknown: 0,
    up: 0,
    updates: 0,
  };
  const system = Object.fromEntries(rows.map((row) => [row.system, 0]));
  for (const row of rows) {
    if (filters.system.length === 0 || filters.system.includes(row.system)) {
      status[row.status] += 1;
      if (row.restarted) {
        status.restarted += 1;
      }
      if (row.update !== undefined) {
        status.updates += 1;
      }
    }
    if (matchesStatus(row, filters.status)) {
      system[row.system] = (system[row.system] ?? 0) + 1;
    }
  }
  return { status, system };
};
