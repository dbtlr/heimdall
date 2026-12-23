// Test support: the Condition limits of a small fleet as the page reads them.
import { ConditionLimitSetSchema } from '@heimdall/schema';
import type { ConditionLimitSet, HubSettingsRead, PricesRead, StoredLimit } from '@heimdall/schema';

import type { ClearedLimit, HubSettingsPage } from '../server/hub-settings-page.ts';

export const NOW = '2026-12-22T14:40:00.000Z';

export const BUILTIN: ConditionLimitSet = {
  clock: { alert: 300, hysteresis: 5, note: 30, warning: 120 },
  cpu: {
    noteMinutes: 30,
    noteWindowMinutes: 60,
    percent: 90,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  },
  disk: { alert: 90, hysteresis: 5, note: 70, warning: 80 },
  memory: { percent: 90, warningMinutes: 30, warningWindowMinutes: 60 },
  process: {
    cores: 0.5,
    noteMinutes: 30,
    noteWindowMinutes: 60,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  },
  updates: { rebootWarningDays: 7, securityWarningDays: 3 },
};

// The prices of a Hub that stores none and priced nothing.
export const NO_PRICES: PricesRead = {
  latest: null,
  models: [],
  now: NOW,
  omitted: { history: 0, models: 0, overrides: 0 },
  overrides: [],
  recalculation: { failed: 0, sessions: 0, waiting: 0 },
  source: {
    active: { kind: 'off' },
    fetchedModels: 0,
    lastFetchAt: null,
    origin: 'builtin',
    pass: 'ok',
    stored: null,
  },
  unattributedRequests: 0,
  version: {
    activeSince: null,
    activeVersion: null,
    problem: null,
    startupIgnored: false,
    state: 'unknown',
    storedVersion: null,
  },
};

export const DESK = { id: '4', kind: 'device', name: 'Office desktop' } as const;
export const PHONE = { id: '5', kind: 'device', name: 'Phone' } as const;
export const PROVISIONER = { id: '7', kind: 'client', name: 'provisioner' } as const;

type Set = Partial<StoredLimit> & { field: string; system?: string; value: number };

const merged = (base: ConditionLimitSet, sets: readonly Set[]): ConditionLimitSet => {
  const next: Record<string, Record<string, number>> = structuredClone(base);
  for (const { field, value } of sets) {
    const [kind = '', name = ''] = field.split('.');
    next[kind]![name] = value;
  }
  return ConditionLimitSetSchema.parse(next);
};

// The page of a Hub that uses `sets`, and stores `stored` once that differs, for the
// paired Systems `paired`.
export const pageOf = (
  sets: readonly Set[],
  {
    cleared = [],
    paired = ['desktop-1', 'laptop-1', 'server-1', 'server-2'],
    problem = null,
    setAt = '2026-12-14T09:00:00.000Z',
    stored = sets,
    system = null,
    version = 3,
  }: {
    cleared?: ClearedLimit[];
    paired?: string[];
    problem?: HubSettingsRead['conditionLimits']['version']['problem'];
    setAt?: string;
    stored?: readonly Set[];
    system?: string | null;
    version?: number;
  } = {},
): HubSettingsPage => {
  const isActive = stored === sets;
  const storedOf = (of: string | undefined): StoredLimit[] =>
    stored
      .filter((each) => each.system === of)
      .map(({ field, manager = null, origin = 'set', setAt: at = setAt, setBy = DESK, value }) => ({
        field,
        manager,
        origin,
        setAt: at,
        setBy,
        value,
      }));
  const own = (of: string | undefined) => sets.filter((each) => each.system === of);
  const fleet = merged(BUILTIN, own(undefined));
  const names = [...new Set([...sets, ...stored].flatMap((each) => each.system ?? []))].toSorted();
  const read = {
    conditionLimits: {
      builtin: BUILTIN,
      fleet: {
        limits: fleet,
        set: own(undefined).map(({ field }) => field),
        source: own(undefined).length === 0 ? 'builtin' : 'stored',
        stored: storedOf(undefined),
      },
      omitted: { systems: 0 },
      pairedSystems: paired.length,
      systems: names.map((name) => ({
        limits: merged(fleet, own(name)),
        paired: paired.includes(name),
        set: own(name).map(({ field }) => field),
        source: 'stored' as const,
        stored: storedOf(name),
        system: name,
      })),
      systemsSettingOwn: names.length,
      version: {
        activeSince: '2026-12-22T14:36:00.000Z',
        activeVersion: isActive ? version : version - 1,
        problem,
        startupIgnored: false,
        state: isActive ? 'active' : 'pending',
        storedVersion: version,
      },
    },
    delivery: {
      dashboard: null,
      failingSince: null,
      lastPushAt: null,
      notPushed: 0,
      on: false,
      openDeliveries: 0,
      server: null,
      source: 'stored',
      state: 'not_set_up',
      stored: [],
      token: 'not_set',
      topic: 'not_set',
      unreadable: [],
      version: {
        activeSince: null,
        activeVersion: 1,
        problem: null,
        startupIgnored: false,
        state: 'active',
        storedVersion: 1,
      },
    },
    hub: {
      lastHeardAt: NOW,
      settingsRecorded: true,
      silent: false,
      startedAt: '2026-12-22T09:12:00.000Z',
      status: 'recorded',
      version: '0.42.0',
    },
    now: NOW,
    passes: [],
    prices: {
      lastFetchAt: null,
      models: { configured: 0, fetched: 0, total: 40 },
      overrides: { models: null, source: 'builtin' },
      pass: 'ok',
      source: { source: 'builtin', value: { kind: 'off' } },
      version: {
        activeSince: null,
        activeVersion: null,
        problem: null,
        startupIgnored: false,
        state: 'unknown',
        storedVersion: null,
      },
    },
    retention: {
      databaseBytes: 1,
      jobRunDays: { source: 'builtin', value: 90 },
      oldestRollupAt: null,
      oldestSampleAt: null,
      rawVitalsDays: { source: 'builtin', value: 14 },
      rollupDays: { source: 'builtin', value: 365 },
      serviceStopDays: { source: 'builtin', value: 90 },
      stored: [],
      transcriptBytes: 1,
      version: {
        activeSince: null,
        activeVersion: 1,
        problem: null,
        startupIgnored: false,
        state: 'active',
        storedVersion: 1,
      },
    },
    startup: {
      configFile: { valuesRead: false },
      database: { source: 'environment' },
      host: { source: 'builtin', value: '127.0.0.1' },
      insightReader: { source: 'builtin', value: null },
      listening: '127.0.0.1:8080',
      port: { source: 'builtin', value: '8080' },
    },
    system,
  } satisfies HubSettingsRead;
  return {
    cleared,
    paired,
    prices: NO_PRICES,
    reach: undefined,
    read,
    systems: [...new Set([...paired, ...names])].toSorted(),
  };
};

// The fleet of the 84% and 88% example: the fleet alert at 92% and a warning of
// its own on server-2.
export const FLEET_ALERT: Set = { field: 'disk.alert', value: 92 };
export const SERVER_WARNING: Set = {
  field: 'disk.warning',
  setBy: PHONE,
  system: 'server-2',
  value: 84,
};
