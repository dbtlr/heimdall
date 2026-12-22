import { expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { conditionOverrides } from './applied-settings.ts';
import { parseConditionLimits, storeConditionLimits } from './condition-limits.ts';
import { configArgs, configFile, invoke } from './testing/cli.ts';
import { report, storeReport, storeToken } from './testing/hub.ts';
import { migratedDatabase } from './testing/postgres.ts';

test('update warning ages inherit fields per System and reject invalid limits', () => {
  const limits = parseConditionLimits({
    systems: { 'laptop-1': { updates: { rebootWarningDays: 10 } } },
    updates: { securityWarningDays: 5 },
  });
  expect(limits.updates).toEqual({ rebootWarningDays: 7, securityWarningDays: 5 });
  expect(limits.systems.get('laptop-1')?.updates).toEqual({
    rebootWarningDays: 10,
    securityWarningDays: 5,
  });
  for (const value of [0, -1, Number.POSITIVE_INFINITY, 3651, '3']) {
    expect(() => parseConditionLimits({ updates: { securityWarningDays: value } })).toThrow();
    expect(() =>
      parseConditionLimits({ systems: { 'laptop-1': { updates: { rebootWarningDays: value } } } }),
    ).toThrow();
  }
});

test('clock limits default to 30, 120, and 300 seconds, inherit per field per System, and reject bad orderings', () => {
  expect(parseConditionLimits(undefined).clock).toEqual({
    alert: 300,
    hysteresis: 5,
    note: 30,
    warning: 120,
  });
  const limits = parseConditionLimits({
    clock: { note: 20 },
    systems: { 'laptop-1': { clock: { alert: 600 } } },
  });
  expect(limits.clock).toEqual({ alert: 300, hysteresis: 5, note: 20, warning: 120 });
  expect(limits.systems.get('laptop-1')?.clock).toEqual({
    alert: 600,
    hysteresis: 5,
    note: 20,
    warning: 120,
  });
  for (const clock of [
    { hysteresis: 0 },
    { note: 5 },
    { note: 120 },
    { warning: 34 },
    { alert: 124 },
    { warning: 400 },
    { note: -1 },
    { note: '30' },
    { unknown: 1 },
  ]) {
    expect(() => parseConditionLimits({ clock })).toThrow();
    expect(() => parseConditionLimits({ systems: { 'laptop-1': { clock } } })).toThrow();
  }
});

test('hot-process limits inherit individual core and rolling duration settings per System', () => {
  const limits = parseConditionLimits({
    process: { cores: 0.75 },
    systems: { 'laptop-1': { process: { noteMinutes: 20 } } },
  });
  expect(limits.process).toEqual({
    cores: 0.75,
    noteMinutes: 30,
    noteWindowMinutes: 60,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  });
  expect(limits.systems.get('laptop-1')?.process).toEqual({
    ...limits.process,
    noteMinutes: 20,
  });
  expect(parseConditionLimits(undefined).process.cores).toBe(0.5);
  for (const process of [
    { cores: 0 },
    { cores: Number.POSITIVE_INFINITY },
    { noteMinutes: 61 },
    { warningMinutes: 20 },
    { warningWindowMinutes: 30_000 },
    { unknown: 1 },
  ]) {
    expect(() => parseConditionLimits({ process })).toThrow();
  }
  expect(() => parseConditionLimits({ process: { cores: 4 } })).not.toThrow();
});

test('CPU, memory, and disk limits inherit fleet values per System and validate complete overrides', () => {
  const limits = parseConditionLimits({
    cpu: { percent: 85 },
    disk: { note: 60, warning: 75 },
    memory: { warningMinutes: 20 },
    systems: {
      'laptop-1': {
        cpu: { noteMinutes: 15 },
        disk: { alert: 95, hysteresis: 3 },
        memory: { percent: 95 },
      },
    },
  });

  expect(limits.disk).toEqual({ alert: 90, hysteresis: 5, note: 60, warning: 75 });
  expect(limits.systems.get('laptop-1')?.disk).toEqual({
    alert: 95,
    hysteresis: 3,
    note: 60,
    warning: 75,
  });
  expect(limits.systems.has('server-1')).toBe(false);
  expect(limits.cpu).toEqual({
    noteMinutes: 30,
    noteWindowMinutes: 60,
    percent: 85,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  });
  expect(limits.systems.get('laptop-1')?.cpu).toEqual({ ...limits.cpu, noteMinutes: 15 });
  expect(limits.systems.get('laptop-1')?.memory).toEqual({
    percent: 95,
    warningMinutes: 20,
    warningWindowMinutes: 60,
  });
  expect(() => parseConditionLimits({ cpu: { noteMinutes: 61 } })).toThrow();
  expect(() => parseConditionLimits({ memory: { warningWindowMinutes: 30_000 } })).toThrow();
  expect(() =>
    parseConditionLimits({ systems: { 'laptop-1': { cpu: { warningMinutes: 10 } } } }),
  ).toThrow();
});

test('refuses invalid fleet and System limits with full key paths in error messages', () => {
  for (const value of [
    { disk: { note: 80 } },
    { disk: { note: 4 } },
    { disk: { hysteresis: 0 } },
    { disk: { alert: 101 } },
    { disk: { warning: '80' } },
    { disk: { unknown: 80 } },
    { systems: { 'bad.name': { disk: { alert: 95 } } } },
    { systems: { 'laptop-1': { disk: { warning: 88 } } } },
    { systems: { 'laptop-1': { service_down: 'note' } } },
    { cpu: { percent: 0 } },
    { memory: { percent: 101 } },
    { cpu: { noteWindowMinutes: 500 } },
    { systems: { 'laptop-1': { memory: { warningWindowMinutes: 10 } } } },
  ]) {
    expect(() => parseConditionLimits(value)).toThrow();
  }

  expect(() => parseConditionLimits({ disk: { noet: 1 } })).toThrow(
    new Error('conditions.disk.noet: not a setting'),
  );
  expect(() => parseConditionLimits({ cpu: { percent: 'high' }, disk: { noet: 1 } })).toThrow(
    new Error(
      'conditions.cpu.percent: Invalid input: expected number, received string; conditions.disk.noet: not a setting',
    ),
  );
});

test('serve refuses to import invalid inherited System limits, before it listens', async () => {
  await using db = await migratedDatabase();
  await using config = await configFile([
    'port = 0',
    '[database]',
    `url = "${db.url.href}"`,
    '[conditions.systems.laptop-1.disk]',
    'warning = 88',
  ]);

  const result = await invoke(['serve', ...configArgs(config)]);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain('conditions.systems.laptop-1.disk');
  expect(result.stdout).not.toContain('Listening on');
});

const storedDiskLimits = (sql: SQL): Promise<{ disk: unknown; system: string }[]> =>
  sql`SELECT system, limits->'disk' AS disk FROM condition_limits ORDER BY system`;

test('serve judges disk using fleet defaults and partial System overrides from hub.toml', async () => {
  await using db = await migratedDatabase();
  const now = Date.now();
  for (const system of ['laptop-1', 'server-1']) {
    // oxlint-disable-next-line no-await-in-loop -- seed each System before serving.
    await storeToken(db.sql, { pairedAt: now, system, token: system });
    const body = { ...report(system, [now]), sentAt: now };
    body.samples[0]?.disks.splice(0, body.samples[0].disks.length, {
      mount: '/',
      totalBytes: 1000,
      usedBytes: 820,
    });
    // oxlint-disable-next-line no-await-in-loop -- seed each System before serving.
    await storeReport(db.sql, {
      onWarn: () => undefined,
      receivedAt: now,
      report: body,
      token: system,
    });
  }
  await using config = await configFile([
    'port = 0',
    '[database]',
    `url = "${db.url.href}"`,
    '[conditions.disk]',
    'note = 60',
    'warning = 75',
    '[conditions.systems.laptop-1.disk]',
    'warning = 85',
    'alert = 95',
  ]);

  const result = await invoke(['serve', ...configArgs(config)], {
    whileServing: async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- wait for the first evaluator pass.
        const rows: { n: number }[] = await db.sql`SELECT count(*)::int AS n FROM conditions`;
        if (rows[0]?.n === 2) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- bounded polling of the public startup behavior.
        await Bun.sleep(10);
      }
      throw new Error('serve did not evaluate both Systems.');
    },
  });

  const conditions: { system: string; level: string }[] =
    await db.sql`SELECT system, level FROM conditions ORDER BY system`;
  expect(conditions).toEqual([
    { level: 'note', system: 'laptop-1' },
    { level: 'warning', system: 'server-1' },
  ]);
  expect(await storedDiskLimits(db.sql)).toEqual([
    { disk: { alert: 90, hysteresis: 5, note: 60, warning: 75 }, system: '' },
    { disk: { alert: 95, hysteresis: 5, note: 60, warning: 85 }, system: 'laptop-1' },
  ]);
  expect(result.stderr).toBe('');
});

test('stored limits hold the fleet defaults and each overridden System, replaced as a whole', async () => {
  await using db = await migratedDatabase();
  await db.sql.begin((tx) =>
    storeConditionLimits(
      tx,
      parseConditionLimits({ systems: { 'laptop-1': { cpu: { percent: 80 } } } }),
    ),
  );
  const rows: { limits: unknown; system: string }[] =
    await db.sql`SELECT system, limits FROM condition_limits ORDER BY system`;
  const fleet = {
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
  expect(rows).toEqual([
    { limits: fleet, system: '' },
    { limits: { ...fleet, cpu: { ...fleet.cpu, percent: 80 } }, system: 'laptop-1' },
  ]);

  await db.sql.begin((tx) =>
    storeConditionLimits(tx, parseConditionLimits({ disk: { note: 65 } })),
  );
  expect(await storedDiskLimits(db.sql)).toEqual([
    { disk: { alert: 90, hysteresis: 5, note: 65, warning: 80 }, system: '' },
  ]);
});

test('stored limits keep beside each row the fields its own table set, so inherited and set values differ', async () => {
  await using db = await migratedDatabase();
  const section = {
    disk: { alert: 92 },
    systems: { 'laptop-1': { clock: { warning: 150 } }, 'server-1': { disk: { alert: 97 } } },
  };
  await db.sql.begin((tx) =>
    storeConditionLimits(tx, parseConditionLimits(section), conditionOverrides(section)),
  );
  const rows: { overrides: unknown; system: string }[] =
    await db.sql`SELECT system, overrides FROM condition_limits ORDER BY system`;
  expect(rows).toEqual([
    { overrides: { disk: { alert: 92 } }, system: '' },
    { overrides: { clock: { warning: 150 } }, system: 'laptop-1' },
    { overrides: { disk: { alert: 97 } }, system: 'server-1' },
  ]);
});
