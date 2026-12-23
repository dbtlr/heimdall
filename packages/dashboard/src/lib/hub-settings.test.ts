import { describe, expect, test } from 'bun:test';

import type {
  ConditionLimitSet,
  HubSettingsRead,
  SettingOrigin,
  StoredLimit,
} from '@heimdall/schema';

import { limitChains, sectionMarks, SOURCE_WORDS } from './hub-settings.ts';
import { limitKindOf } from './limit-kinds.ts';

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

const lineOf = (from: ReturnType<typeof limits>, kind: string, key: string) =>
  limitChains(from, limitKindOf(kind)!).find((chain) => chain.key === key);
const texts = (level: { values: { text: string }[] } | undefined) =>
  level?.values.map(({ text }) => text);

describe('limitChains', () => {
  test('replaces a built-in the fleet default sets, and marks the one value it sets', () => {
    const disk = lineOf(limits(), 'disk', 'levels');
    expect(disk).toMatchObject({
      builtin: { isReplaced: true },
      fleet: {
        origins: [{ of: 'Alert', source: 'imported' }],
        values: [
          { isOwn: false, level: 'note', text: '70%' },
          { isOwn: false, level: 'warning', text: '80%' },
          { isOwn: true, level: 'alert', text: '92%' },
        ],
      },
      inheriting: 6,
      systems: [],
    });
    expect(texts(disk?.builtin)).toEqual(['70%', '80%', '90%']);
  });

  test('a limit nobody sets reads as the built-in for every System', () => {
    const memory = lineOf(limits(), 'memory', 'warning');
    expect(memory).toMatchObject({
      builtin: { isReplaced: false },
      fleet: undefined,
      inheriting: 6,
    });
    expect(texts(memory?.builtin)).toEqual(['90%', 'for 30 of 60 min']);
  });

  test('a System that sets its own follows on its own line, the rest inherit', () => {
    const clock = lineOf(limits(), 'clock', 'levels');
    expect(clock).toMatchObject({
      inheriting: 5,
      systems: [{ origins: [{ of: 'Warning', source: 'set' }], system: 'laptop-1' }],
    });
    expect(texts(clock?.systems[0])).toEqual(['30 s', '150 s', '300 s']);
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
    expect(lineOf(older, 'memory', 'warning')).toMatchObject({
      builtin: undefined,
      fleet: { origins: [{ source: 'unknown' }] },
      systems: [{ origins: [{ source: 'unknown' }], system: 'laptop-1' }],
    });
  });

  test('values of one origin share a label, and one a pending change replaced reads as stored', () => {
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
    expect(lineOf(mixed, 'disk', 'levels')?.fleet?.origins).toMatchObject([
      { of: 'Note and alert', source: 'imported' },
      { of: 'Warning', source: 'stored' },
    ]);
  });

  test('a locked value names its manager, and an initial one where it came from', () => {
    const by = { id: null, kind: 'client' as const, name: 'provisioner' };
    const managed = limits({
      fleet: {
        limits: { ...BUILTIN, cpu: { ...BUILTIN.cpu, noteMinutes: 20, percent: 85 } },
        set: ['cpu.noteMinutes', 'cpu.percent'],
        source: 'stored',
        stored: [
          { ...stored('cpu.noteMinutes', 20, 'initial'), setBy: by },
          { ...stored('cpu.percent', 85), manager: 'provisioner', setBy: by },
        ],
      },
    });
    expect(lineOf(managed, 'cpu', 'note')?.fleet?.origins).toMatchObject([
      { manager: 'provisioner', of: 'Percent' },
      { by: 'provisioner', of: 'Times', source: 'initial' },
    ]);
    expect(lineOf(managed, 'cpu', 'warning')?.fleet?.origins).toMatchObject([
      { manager: 'provisioner', of: 'Percent' },
    ]);
  });
});

describe('sectionMarks', () => {
  test('marks failing delivery and a pass that needs a look, and nothing else', () => {
    const marks = sectionMarks({
      delivery: { state: 'failing', version: ACTIVE },
      limits: ACTIVE,
      passes: [{ state: 'ok' }, { state: 'warning' }],
      prices: ACTIVE,
      pricesPass: 'ok',
      retention: ACTIVE,
    });
    expect(marks).toEqual({
      delivery: { mark: 'warning', word: 'Failing' },
      passes: { mark: 'warning', word: 'Needs a look' },
    });
    expect(
      sectionMarks({
        delivery: { state: 'current', version: ACTIVE },
        limits: ACTIVE,
        passes: [{ state: 'ok' }],
        prices: ACTIVE,
        pricesPass: 'warning',
        retention: ACTIVE,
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
