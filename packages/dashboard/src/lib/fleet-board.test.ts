import { describe, expect, test } from 'bun:test';

import type { FleetException, FleetSummary, FleetSystemRow } from '../server/fleet-board-types.ts';
import { exceptionView, fleetCounts, jobsCell, rowStatus, servicesCell } from './fleet-board.ts';
import type { Actionable } from './home.ts';

const NOW = Date.UTC(2026, 11, 18, 14, 0);
const HOUR = 3_600_000;

const services = (more: Partial<FleetSummary['services']> = {}): FleetSummary['services'] => ({
  down: 0,
  lastKnown: 0,
  restarted: 0,
  total: 24,
  unknown: 0,
  up: 24,
  ...more,
});

const jobs = (more: Partial<FleetSummary['jobs']> = {}): FleetSummary['jobs'] => ({
  due: 0,
  failing: 0,
  ok: 9,
  overdue: 0,
  total: 9,
  ...more,
});

const summary = (more: Partial<FleetSummary> = {}): FleetSummary => ({
  jobs: jobs(),
  open: { alert: 0, note: 0, warning: 0 },
  running: 3,
  services: services(),
  systems: { asleep: 1, neverSeen: 0, paired: 6, reporting: 5, stale: 0 },
  ...more,
});

describe('fleetCounts', () => {
  test('states each count against its whole and names what is missing, never a zero for it', () => {
    expect(fleetCounts(summary())).toEqual([
      '5 of 6 Systems reporting, 1 asleep',
      'All 24 Services up',
      'All 9 jobs passed',
      '3 Sessions running',
    ]);
    expect(
      fleetCounts(
        summary({
          jobs: jobs({ failing: 1, ok: 7, overdue: 1 }),
          running: 0,
          services: services({ down: 1, unknown: 1, up: 22 }),
          systems: { asleep: 0, neverSeen: 1, paired: 6, reporting: 4, stale: 1 },
        }),
      ),
    ).toEqual([
      '4 of 6 Systems reporting, 1 not heard from, 1 without a Report',
      '1 of 24 Services down, 1 unknown',
      '1 of 9 jobs failing, 1 overdue',
      'No Session running',
    ]);
    expect(
      fleetCounts(
        summary({
          jobs: jobs({ due: 1, ok: 8 }),
          running: undefined,
          services: services({ lastKnown: 3, unknown: 2, up: 22 }),
        }),
      ),
    ).toEqual([
      '5 of 6 Systems reporting, 1 asleep',
      '22 of 24 Services up, 2 unknown, 3 last known',
      '8 of 9 jobs passed, 1 not run yet',
    ]);
    expect(
      fleetCounts(
        summary({
          jobs: jobs({ ok: 0, total: 0 }),
          services: services({ total: 0, up: 0 }),
          systems: { asleep: 0, neverSeen: 0, paired: 0, reporting: 0, stale: 0 },
        }),
      ),
    ).toEqual([
      'No System is paired',
      'No Service recorded',
      'No job recorded',
      '3 Sessions running',
    ]);
  });
});

const base = {
  checkedAt: NOW,
  conditionId: '41',
  evidence: 'current',
  firstDetected: NOW - 2 * HOUR,
  reason: 'x',
  system: 'server-1',
  unpaired: false,
} as const;

const jobFailing: Actionable = {
  ...base,
  job: undefined,
  kind: 'job_failing',
  latestRun: undefined,
  level: 'alert',
  subject: 'backup',
};

const jobOverdue: Actionable = {
  ...base,
  job: undefined,
  kind: 'job_overdue',
  latestSuccess: undefined,
  level: 'warning',
  schedule: [],
  subject: 'backup',
};

const serviceDown: Actionable = {
  ...base,
  checks: [],
  kind: 'service_down',
  level: 'alert',
  service: undefined,
  subject: 'api',
};

const lowDisk: Actionable = {
  ...base,
  disk: undefined,
  kind: 'low_disk',
  level: 'warning',
  subject: '/data',
};

describe('exceptionView', () => {
  test('a job names its latest success, or that none was recorded, and leads to its runs', () => {
    const failed: FleetException = {
      item: jobFailing,
      lastSuccess: { at: NOW - 26 * HOUR, kind: 'at' },
    };
    expect(exceptionView(failed, NOW)).toMatchObject({
      action: 'View runs',
      level: 'alert',
      link: { search: { job: 'backup', system: 'server-1' }, to: '/jobs' },
      title: 'Job failing backup on server-1',
      when: ['Last success ', { at: NOW - 26 * HOUR, format: 'when', now: NOW }],
    });
    const overdue = exceptionView(
      {
        item: jobOverdue,
        lastSuccess: { kind: 'unreported' },
      },
      NOW,
    );
    expect(overdue.when).toEqual(['Last success unavailable']);
    const never = exceptionView({ item: jobFailing, lastSuccess: { kind: 'never' } }, NOW);
    expect(never.when).toEqual(['No successful run recorded']);
    const unreported = exceptionView(
      { item: jobFailing, lastSuccess: { kind: 'unreported' } },
      NOW,
    );
    expect(unreported.when).toEqual(['Last success unavailable']);
  });

  test('a down Service leads to its checks and anything else to its Condition, with how long it is open', () => {
    const down = exceptionView({ item: serviceDown, lastSuccess: undefined }, NOW);
    expect(down).toMatchObject({
      action: 'View checks',
      link: {
        params: { name: 'server-1', service: 'api' },
        to: '/systems/$name/services/$service',
      },
      when: ['Open 2 h'],
    });
    const disk = exceptionView(
      {
        item: lowDisk,
        lastSuccess: undefined,
      },
      NOW,
    );
    expect(disk).toMatchObject({
      action: 'View Condition',
      link: { params: { id: '41', name: 'server-1' }, to: '/systems/$name/conditions/$id' },
      title: 'Low disk /data on server-1',
    });
  });
});

const row = (more: Partial<FleetSystemRow> = {}): FleetSystemRow => ({
  asleep: false,
  cpu: [],
  cpuLimitPercent: undefined,
  disk: undefined,
  gaps: [],
  jobs: { due: 0, failing: 0, ok: 0, overdue: 0, total: 0 },
  lastSeenAt: NOW - 5000,
  latest: { cpuBusyPercent: 12, current: true, memoryUsedPercent: 40, t: NOW - 5000 },
  levels: {},
  memoryLimitPercent: undefined,
  name: 'server-1',
  open: { alert: 0, warning: 0 },
  projects: { names: [], omitted: 0 },
  services: { down: 0, lastKnown: 0, restarted: 0, total: 0, unknown: 0, up: 0 },
  silence: undefined,
  sleeps: false,
  status: 'up',
  stretches: undefined,
  ...more,
});

describe('a System row', () => {
  test('its status says the worst open level in words, then coverage, never healthy without a fresh Report', () => {
    expect(rowStatus(row({ open: { alert: 1, warning: 2 } }))).toEqual({
      mark: 'alert',
      words: '1 alert, 2 warnings',
    });
    expect(rowStatus(row({ asleep: true, open: { alert: 0, warning: 1 } }))).toEqual({
      mark: 'warning',
      words: '1 warning',
    });
    expect(rowStatus(row({ asleep: true }))).toEqual({ mark: 'asleep', words: 'Asleep' });
    expect(rowStatus(row({ lastSeenAt: undefined, latest: undefined }))).toEqual({
      mark: 'unknown',
      words: 'No Report yet',
    });
    expect(
      rowStatus(row({ latest: { cpuBusyPercent: 1, current: false, memoryUsedPercent: 1, t: 0 } })),
    ).toEqual({ mark: 'unknown', words: 'Not reporting' });
    expect(
      rowStatus(
        row({ services: { down: 0, lastKnown: 0, restarted: 0, total: 2, unknown: 1, up: 1 } }),
      ),
    ).toEqual({ mark: 'unknown', words: '1 Service unknown' });
    expect(rowStatus(row())).toEqual({ mark: 'up', words: 'Healthy' });
  });

  test('its Services and jobs read as counts by state, a restart changing nothing', () => {
    expect(
      servicesCell({ down: 1, lastKnown: 0, restarted: 2, total: 4, unknown: 1, up: 2 }),
    ).toEqual([{ level: 'alert', text: '1 down' }, { text: '1 unknown' }, { text: '2 up' }]);
    expect(
      servicesCell({ down: 0, lastKnown: 3, restarted: 0, total: 3, unknown: 0, up: 3 }),
    ).toEqual([{ text: '3 last known up' }]);
    expect(
      servicesCell({ down: 0, lastKnown: 0, restarted: 4, total: 4, unknown: 0, up: 4 }),
    ).toEqual([{ text: '4 up' }]);
    expect(
      servicesCell({ down: 0, lastKnown: 0, restarted: 0, total: 0, unknown: 0, up: 0 }),
    ).toEqual([{ text: 'None' }]);
    expect(jobsCell({ due: 1, failing: 1, ok: 1, overdue: 1, total: 4 })).toEqual([
      { level: 'alert', text: '1 failed' },
      { level: 'warning', text: '1 overdue' },
      { text: '1 ok' },
      { text: '1 not run yet' },
    ]);
    expect(jobsCell({ due: 0, failing: 0, ok: 0, overdue: 0, total: 0 })).toEqual([
      { text: 'None' },
    ]);
  });
});
