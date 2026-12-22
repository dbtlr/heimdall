import { describe, expect, test } from 'bun:test';

import type {
  ConditionLimitSet,
  HubSettingsRead,
  SettingOrigin,
  StoredLimit,
} from '@heimdall/schema';

import { limitChains, sectionMarks, SOURCE_WORDS } from './hub-settings.ts';

const BUILTIN: ConditionLimitSet = {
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
const FLEET = { ...BUILTIN, disk: { ...BUILTIN.disk, alert: 92 } };

const stored = (field: string, value: number, origin: SettingOrigin = 'set'): StoredLimit => ({
  field,
  manager: null,
  origin,
  setAt: '2026-10-06T12:00:00.000Z',
  setBy: null,
  value,
});

const ACTIVE: HubSettingsRead['conditionLimits']['version'] = {
  activeSince: null,
  activeVersion: 1,
  problem: null,
  startupIgnored: false,
  state: 'active',
  storedVersion: 1,
};

const limits = (
  change: Partial<HubSettingsRead['conditionLimits']> = {},
): HubSettingsRead['conditionLimits'] => ({
  builtin: BUILTIN,
  fleet: {
    limits: FLEET,
    set: ['disk.alert'],
    source: 'stored',
    stored: [stored('disk.alert', 92, 'imported')],
  },
  omitted: { systems: 0 },
  pairedSystems: 6,
  systems: [
    {
      limits: { ...FLEET, clock: { ...FLEET.clock, warning: 150 } },
      paired: true,
      set: ['clock.warning'],
      source: 'stored',
      stored: [stored('clock.warning', 150)],
      system: 'laptop-1',
    },
  ],
  systemsSettingOwn: 1,
  version: ACTIVE,
  ...change,
});

const row = (chains: ReturnType<typeof limitChains>, key: string) =>
  chains.find((chain) => chain.key === key);

describe('limitChains', () => {
  test('strikes a built-in the fleet default replaces, which every System then inherits', () => {
    const disk = row(limitChains(limits(), undefined), 'disk');
    expect(disk).toMatchObject({
      builtin: { struck: true, value: '90% / 80% / 70%' },
      clause: 'every System',
      fleet: { sources: ['imported'], value: '92% / 80% / 70%' },
      label: 'Disk alert / warning / note',
      systems: [],
    });
  });

  test('a limit nobody sets reads as the built-in for every System', () => {
    expect(row(limitChains(limits(), undefined), 'memory')).toMatchObject({
      builtin: { source: 'builtin', struck: false, value: '90% for 30 of 60 min' },
      clause: 'every System',
      fleet: undefined,
      systems: [],
    });
  });

  test('a System that sets its own follows on its own line, the rest inherit', () => {
    expect(row(limitChains(limits(), undefined), 'clock')).toMatchObject({
      clause: '5 other Systems inherit',
      systems: [{ sources: ['set'], system: 'laptop-1', value: '300 s / 150 s / 30 s' }],
    });
  });

  test('narrowed to one System, a limit it does not set says that it inherits', () => {
    const narrowed = limits({ systems: [] });
    expect(row(limitChains(narrowed, 'server-1'), 'clock')).toMatchObject({
      clause: 'server-1 inherits',
      systems: [],
    });
    expect(row(limitChains(limits(), 'laptop-1'), 'clock')).toMatchObject({
      clause: undefined,
      systems: [{ system: 'laptop-1' }],
    });
  });

  test('an older Hub leaves the built-in unknown and every System value Unknown, never guessed', () => {
    const older = limits({
      builtin: null,
      fleet: { limits: FLEET, set: null, source: 'unknown', stored: [] },
      systems: [
        {
          limits: FLEET,
          paired: true,
          set: null,
          source: 'unknown',
          stored: [],
          system: 'laptop-1',
        },
      ],
    });
    const memory = row(limitChains(older, undefined), 'memory');
    expect(memory).toMatchObject({
      builtin: undefined,
      fleet: { sources: ['unknown'], value: '90% for 30 of 60 min' },
      systems: [{ sources: ['unknown'], system: 'laptop-1', value: '90% for 30 of 60 min' }],
    });
  });

  test('a row of several fields shows each origin once, and a value a pending change replaced as stored', () => {
    const fleet = { ...BUILTIN, disk: { ...BUILTIN.disk, alert: 92, note: 60, warning: 82 } };
    const mixed = limits({
      fleet: {
        limits: fleet,
        set: ['disk.alert', 'disk.note', 'disk.warning'],
        source: 'stored',
        stored: [
          stored('disk.alert', 92, 'imported'),
          stored('disk.note', 60, 'imported'),
          stored('disk.warning', 84),
        ],
      },
    });
    expect(row(limitChains(mixed, undefined), 'disk')?.fleet?.sources).toEqual([
      'imported',
      'stored',
    ]);
  });

  test('one System reads "1 other System inherits"', () => {
    const two = limits({ pairedSystems: 2 });
    expect(row(limitChains(two, undefined), 'clock')?.clause).toBe('1 other System inherits');
  });
});

describe('sectionMarks', () => {
  test('marks failing delivery and a pass that needs a look, and nothing else', () => {
    const marks = sectionMarks({
      deliveryState: 'failing',
      limits: ACTIVE,
      passes: [{ state: 'ok' }, { state: 'warning' }],
      pricesPass: 'ok',
    });
    expect(marks).toEqual({
      delivery: { mark: 'warning', word: 'Failing' },
      passes: { mark: 'warning', word: 'Needs a look' },
    });
    expect(
      sectionMarks({
        deliveryState: 'current',
        limits: ACTIVE,
        passes: [{ state: 'ok' }],
        pricesPass: 'warning',
      }),
    ).toEqual({ prices: { mark: 'warning', word: 'Needs a look' } });
  });
});

test('each source has its word', () => {
  expect(SOURCE_WORDS).toEqual({
    builtin: 'Built-in',
    environment: 'Environment',
    file: 'hub.toml',
    flag: 'Flag',
    imported: 'Imported',
    initial: 'Initial value',
    set: 'Set',
    stored: 'Stored',
    unknown: 'Unknown',
  });
});
