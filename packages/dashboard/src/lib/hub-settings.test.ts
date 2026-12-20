import { describe, expect, test } from 'bun:test';

import type { ConditionLimitSet, HubSettingsRead } from '@heimdall/schema';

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

const limits = (
  change: Partial<HubSettingsRead['conditionLimits']> = {},
): HubSettingsRead['conditionLimits'] => ({
  builtin: BUILTIN,
  fleet: { limits: FLEET, set: ['disk.alert'], source: 'file' },
  omitted: { systems: 0 },
  pairedSystems: 6,
  systems: [
    {
      limits: { ...FLEET, clock: { ...FLEET.clock, warning: 150 } },
      paired: true,
      set: ['clock.warning'],
      source: 'file',
      system: 'laptop-1',
    },
  ],
  systemsSettingOwn: 1,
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
      fleet: { source: 'file', value: '92% / 80% / 70%' },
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
      systems: [{ source: 'file', system: 'laptop-1', value: '300 s / 150 s / 30 s' }],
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
      fleet: { limits: FLEET, set: null, source: 'unknown' },
      systems: [
        {
          limits: FLEET,
          paired: true,
          set: null,
          source: 'unknown',
          system: 'laptop-1',
        },
      ],
    });
    const memory = row(limitChains(older, undefined), 'memory');
    expect(memory).toMatchObject({
      builtin: undefined,
      fleet: { source: 'unknown', value: '90% for 30 of 60 min' },
      systems: [{ source: 'unknown', system: 'laptop-1', value: '90% for 30 of 60 min' }],
    });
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
      passes: [{ state: 'ok' }, { state: 'warning' }],
      pricesPass: 'ok',
    });
    expect(marks).toEqual({
      delivery: { mark: 'warning', word: 'Failing' },
      passes: { mark: 'warning', word: 'Needs a look' },
    });
    expect(
      sectionMarks({ deliveryState: 'current', passes: [{ state: 'ok' }], pricesPass: 'warning' }),
    ).toEqual({ prices: { mark: 'warning', word: 'Needs a look' } });
  });
});

test('each source has its word', () => {
  expect(SOURCE_WORDS).toEqual({
    builtin: 'Built-in',
    environment: 'Environment',
    file: 'hub.toml',
    flag: 'Flag',
    unknown: 'Unknown',
  });
});
