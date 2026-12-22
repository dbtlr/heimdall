import { expect, test } from 'bun:test';

import type { LimitProblem } from '@heimdall/schema';
import type { SQL } from 'bun';

import { conditionOverrides } from './applied-settings.ts';
import { CLI_ACTOR } from './change-records.ts';
import type { ConditionLimits } from './condition-limits.ts';
import { parseConditionLimits, storeConditionLimits } from './condition-limits.ts';
import { evaluateConditions } from './evaluate-conditions.ts';
import { hubStatusRecorder } from './hub-status.ts';
import { LIMITS_AREA } from './limit-settings.ts';
import { purgeSystem } from './purge.ts';
import { changeSettings, readSettingsVersion } from './stored-settings.ts';
import type { SettingEdit } from './stored-settings.ts';
import { SYSTEM_CONDITION_THRESHOLDS } from './system-conditions.ts';
import { NOW, push, report, startHub, testLimits, unpair } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { migratedDatabase } from './testing/postgres.ts';

const MINUTE = 60_000;

const LEGACY = {
  disk: { alert: 92, warning: 85 },
  systems: { 'laptop-1': { clock: { warning: 150 } }, 'server-1': { disk: { alert: 97 } } },
};

const edit = (field: string, value: number | null, system: string | null = null): SettingEdit => ({
  field,
  system,
  value,
});

const change = (
  sql: SQL,
  edits: readonly SettingEdit[],
  { readVersion, section }: { readVersion?: number; section?: unknown } = {},
) =>
  sql.begin((tx) =>
    changeSettings(tx, LIMITS_AREA, {
      actor: CLI_ACTOR,
      edits,
      now: NOW,
      operation: 'change_condition_limits',
      readVersion,
      section,
    }),
  );

// Records a Hub as started at `startedAt`, as `serve` does before it loads.
const recordStart = (sql: SQL, startedAt = NOW) =>
  hubStatusRecorder({ now: () => startedAt, sql, warn: () => {} }).start({
    deliveryConfigured: false,
    passes: {},
    version: 'test',
  });

// A Hub that started at `startedAt` with `section` in hub.toml.
const startLimits = async (sql: SQL, section?: unknown, startedAt = NOW) => {
  const warnings: string[] = [];
  await recordStart(sql, startedAt);
  const limits = testLimits(sql, { section, startedAt, warn: (line) => warnings.push(line) });
  return { limits, started: await limits.start(), warnings };
};

const settingsIn = (sql: SQL): Promise<Record<string, unknown>[]> =>
  sql`SELECT system, field, value, origin FROM hub_settings ORDER BY system, field`;

// The derived copy that the dashboard draws from, as limits.
const copied = async (sql: SQL): Promise<ConditionLimits> =>
  (await LIMITS_AREA.lastUsed(sql)) ?? parseConditionLimits(undefined);

const records = (sql: SQL): Promise<Record<string, unknown>[]> =>
  sql`SELECT operation, outcome, detail, reason FROM change_records ORDER BY id`;

test('the first start imports [conditions] once, with every effective limit as it was', async () => {
  await using db = await migratedDatabase();
  const { limits, started } = await startLimits(db.sql, LEGACY);

  expect(started).toEqual({ imported: true, startupIgnored: false });
  expect(limits.current()).toEqual(parseConditionLimits(LEGACY));
  expect(await copied(db.sql)).toEqual(parseConditionLimits(LEGACY));
  expect(await settingsIn(db.sql)).toEqual([
    { field: 'disk.alert', origin: 'imported', system: '', value: 92 },
    { field: 'disk.warning', origin: 'imported', system: '', value: 85 },
    { field: 'clock.warning', origin: 'imported', system: 'laptop-1', value: 150 },
    { field: 'disk.alert', origin: 'imported', system: 'server-1', value: 97 },
  ]);
  expect((await readSettingsVersion(db.sql, 'conditions')).version).toBe(1);
});

test('a fresh installation runs on the built-in limits with nothing stored', async () => {
  await using db = await migratedDatabase();
  const { limits } = await startLimits(db.sql);
  expect(limits.current()).toEqual(parseConditionLimits(undefined));
  expect(await settingsIn(db.sql)).toEqual([]);
});

test('a System named like an inherited property has its own limits, under the same rules', async () => {
  await using db = await migratedDatabase();
  const section = { systems: { constructor: { disk: { alert: 97 } } } };
  const { limits } = await startLimits(db.sql, section);
  expect(limits.current().systems.get('constructor')?.disk.alert).toBe(97);
  expect(await change(db.sql, [edit('disk.alert', 101, 'constructor')])).toMatchObject({
    kind: 'invalid',
    problems: [{ field: 'disk.alert', system: 'constructor' }],
  });
});

test('a changed limit outlives restarts, whatever [conditions] says by then', async () => {
  await using db = await migratedDatabase();
  await startLimits(db.sql, LEGACY);
  await change(db.sql, [edit('disk.alert', 93)]);

  const same = await startLimits(db.sql, LEGACY, NOW + MINUTE);
  expect(same.limits.current().disk.alert).toBe(93);
  expect(same.started).toEqual({ imported: false, startupIgnored: false });

  const changed = await startLimits(db.sql, { disk: { alert: 90 } }, NOW + 2 * MINUTE);
  expect(changed.limits.current().disk.alert).toBe(93);
  expect(changed.started.startupIgnored).toBe(true);

  // A section that no longer parses has no effect either, and one that was
  // removed claims nothing.
  const broken = await startLimits(db.sql, { disk: { alert: 'x' } }, NOW + 3 * MINUTE);
  expect(broken.started.startupIgnored).toBe(true);
  for (const empty of [undefined, {}]) {
    // oxlint-disable-next-line no-await-in-loop -- one start at a time.
    const { started } = await startLimits(db.sql, empty, NOW + 4 * MINUTE);
    expect(started.startupIgnored).toBe(false);
  }
  const removed = await startLimits(db.sql, undefined, NOW + 5 * MINUTE);
  expect(removed.limits.current().disk.alert).toBe(93);
});

test('the import comes before a change that precedes the first start, and never runs again', async () => {
  await using db = await migratedDatabase();
  await change(db.sql, [edit('disk.note', 60)], { section: LEGACY });
  const { limits } = await startLimits(db.sql, LEGACY);
  expect(limits.current().disk).toEqual({ alert: 92, hysteresis: 5, note: 60, warning: 85 });

  // Even with every value cleared.
  await change(db.sql, [
    edit('disk.alert', null),
    edit('disk.note', null),
    edit('disk.warning', null),
    edit('clock.warning', null, 'laptop-1'),
    edit('disk.alert', null, 'server-1'),
  ]);
  const cleared = await startLimits(db.sql, LEGACY, NOW + MINUTE);
  expect(cleared.started.imported).toBe(false);
  expect(cleared.limits.current()).toEqual(parseConditionLimits(undefined));
  // A cleared value stays on record as an edit.
  expect((await settingsIn(db.sql)).map(({ origin, value }) => [origin, value])).toEqual(
    Array.from({ length: 5 }, () => ['set', null]),
  );
});

test('a batch that would leave one System in conflict is refused whole, and the corrected one applies as one version', async () => {
  await using db = await migratedDatabase();
  const section = { systems: { 'server-2': { disk: { warning: 84 } } } };
  const { limits } = await startLimits(db.sql, section);
  const before = await settingsIn(db.sql);

  const refused = await change(db.sql, [edit('disk.alert', 88), edit('clock.note', 20)], {
    readVersion: 1,
  });

  const problem: LimitProblem = {
    gap: 4,
    inclusive: false,
    kind: 'gap',
    lower: { field: 'disk.warning', value: 84 },
    margin: 5,
    system: 'server-2',
    upper: { field: 'disk.alert', value: 88 },
  };
  const reason =
    'disk.alert for server-2 must be above disk.warning by more than the recovery margin.';
  expect(refused).toEqual({ kind: 'invalid', problems: [problem], reason });
  expect(await settingsIn(db.sql)).toEqual(before);
  await limits.refresh();
  expect(limits.current().clock.note).toBe(30);
  expect(await records(db.sql)).toEqual([
    {
      detail: {
        edits: [
          { field: 'disk.alert', previous: null, system: null, value: 88 },
          { field: 'clock.note', previous: null, system: null, value: 20 },
        ],
        problems: [problem],
      },
      operation: 'change_condition_limits',
      outcome: 'refused',
      reason,
    },
  ]);

  const applied = await change(
    db.sql,
    [edit('disk.alert', 88), edit('disk.warning', 82, 'server-2')],
    { readVersion: 1 },
  );
  expect(applied).toMatchObject({ change: { outcome: 'applied' }, version: 2 });
  await limits.refresh();
  expect(limits.current().disk.alert).toBe(88);
  expect(limits.current().systems.get('server-2')?.disk).toMatchObject({ alert: 88, warning: 82 });
});

test('a value outside its range, or a stored limit this version does not know, is refused by its field', async () => {
  await using db = await migratedDatabase();
  await startLimits(db.sql);
  expect(await change(db.sql, [edit('disk.alert', 101, 'server-1')])).toMatchObject({
    kind: 'invalid',
    problems: [{ field: 'disk.alert', kind: 'value', system: 'server-1' }],
    reason: 'disk.alert for server-1 is not a value this limit takes.',
  });
  expect(await change(db.sql, [edit('swap.alert', 50)])).toMatchObject({
    kind: 'invalid',
    problems: [{ field: 'swap', kind: 'value', system: null }],
  });
});

test('of two changes drafted from one version, the second is refused as stale', async () => {
  await using db = await migratedDatabase();
  await startLimits(db.sql);
  const drafts = [92, 95].map((alert) =>
    change(db.sql, [edit('disk.alert', alert)], { readVersion: 1 }),
  );
  const results = await Promise.all(drafts);
  expect(results.map(({ kind }) => kind).toSorted()).toEqual(['stale', 'stored']);
  expect(results.find(({ kind }) => kind === 'stale')).toEqual({ kind: 'stale', version: 2 });
  const [first] = results;
  expect((await settingsIn(db.sql)).map(({ value }) => value)).toEqual([
    first?.kind === 'stored' ? 92 : 95,
  ]);
});

test('an edit to the value already stored changes nothing', async () => {
  await using db = await migratedDatabase();
  await startLimits(db.sql, LEGACY);
  expect(await change(db.sql, [edit('disk.alert', 92), edit('cpu.percent', null)])).toEqual({
    change: null,
    kind: 'stored',
    version: 1,
  });
});

const versionOf = async (sql: SQL) => {
  const { running, version } = await readSettingsVersion(sql, 'conditions');
  return { failure: running?.failure?.reason, stored: version, used: running?.version };
};

test('a stored version is pending until the Hub loads it, and never active under a Hub that did not', async () => {
  await using db = await migratedDatabase();
  const { limits } = await startLimits(db.sql);
  await change(db.sql, [edit('disk.alert', 92)]);
  expect(await versionOf(db.sql)).toEqual({ failure: undefined, stored: 2, used: 1 });
  expect(limits.stateOf(2).active).toBe(false);

  await limits.refresh();
  expect(await versionOf(db.sql)).toEqual({ failure: undefined, stored: 2, used: 2 });
  expect(limits.stateOf(2)).toEqual({ active: true, problem: null });

  // An older Hub's start replaces the row and leaves what the newer one recorded.
  await db.sql`UPDATE hub_status SET started_at = ${new Date(NOW + MINUTE)}`;
  expect(await versionOf(db.sql)).toEqual({ failure: undefined, stored: 2, used: undefined });
});

test('a version the Hub cannot load leaves the last good limits in force, with its reason, across a restart', async () => {
  await using db = await migratedDatabase();
  const { limits, warnings } = await startLimits(db.sql, LEGACY);
  // A limit that only a later Hub knows.
  await db.sql`
    INSERT INTO hub_settings (area, system, field, value, origin, set_at)
    VALUES ('conditions', '', 'swap.alert', '50', 'set', now())`;
  await db.sql`UPDATE hub_settings_areas SET version = 2`;
  await limits.refresh();
  await limits.refresh();

  const failure = 'conditions.swap: not a setting';
  expect(limits.current()).toEqual(parseConditionLimits(LEGACY));
  expect(await versionOf(db.sql)).toEqual({ failure, stored: 2, used: 1 });
  expect(limits.stateOf(2)).toEqual({ active: false, problem: failure });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain(failure);

  const restarted = await startLimits(db.sql, LEGACY, NOW + MINUTE);
  expect(restarted.limits.current()).toEqual(parseConditionLimits(LEGACY));
  expect(await versionOf(db.sql)).toEqual({ failure, stored: 2, used: null });
});

test('an outage while the Hub checks for a newer version is logged once and keeps its limits', async () => {
  await using db = await migratedDatabase({ fresh: true });
  const { limits, warnings } = await startLimits(db.sql, LEGACY);
  await db.sql`ALTER TABLE hub_settings_areas RENAME TO away`;
  await limits.refresh();
  await limits.refresh();
  expect(warnings).toHaveLength(1);
  expect(limits.current().disk.alert).toBe(92);
});

test("an older Hub's start changes no stored limit, and the next activation puts its copy right", async () => {
  await using db = await migratedDatabase();
  const { limits } = await startLimits(db.sql, LEGACY);
  const before = await settingsIn(db.sql);

  // What a Hub before stored limits does as it starts, with its own hub.toml.
  const older = { disk: { alert: 89 } };
  await db.sql.begin((tx) =>
    storeConditionLimits(tx, parseConditionLimits(older), conditionOverrides(older)),
  );
  expect((await copied(db.sql)).disk.alert).toBe(89);
  expect(await settingsIn(db.sql)).toEqual(before);

  await change(db.sql, [edit('disk.note', 65)]);
  await limits.refresh();
  expect(await copied(db.sql)).toEqual(limits.current());
  expect(limits.current().disk).toEqual({ alert: 92, hysteresis: 5, note: 65, warning: 85 });
});

// Judges server-1's disk at 91% use, as the Hub's pass does.
const judge = (h: Hub, at: number) =>
  evaluateConditions(h.db.sql, () => at, {
    ...SYSTEM_CONDITION_THRESHOLDS,
    ...h.limits.current(),
  });

test('a change alters no recorded transition, and the next judgment uses it', async () => {
  await using h = await startHub();
  await h.limits.start();
  const body = report('server-1', [NOW]);
  body.samples[0]?.disks.splice(0, body.samples[0].disks.length, {
    mount: '/',
    totalBytes: 1000,
    usedBytes: 860,
  });
  await push(h.hub, body, { token: 'server-token' });
  await judge(h, NOW);
  const transitions = (): Promise<{ action: string; level: string }[]> =>
    h.db.sql`SELECT action, level, at, reason FROM condition_transitions ORDER BY id`;
  const before = await transitions();
  expect(before.map(({ level }) => level)).toEqual(['warning']);

  await change(h.db.sql, [edit('disk.warning', 78), edit('disk.alert', 86)]);
  await h.limits.refresh();
  expect(await transitions()).toEqual(before);

  await judge(h, NOW + MINUTE);
  const after = await transitions();
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.slice(before.length).map(({ level }) => level)).toEqual(['alert']);
});

test("a System's own limits survive unpairing and go with its purge, which the Hub then loads", async () => {
  await using h = await startHub();
  await h.limits.start();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await change(h.db.sql, [edit('disk.alert', 97, 'server-1'), edit('disk.alert', 95, 'laptop-1')]);
  await h.limits.refresh();

  await unpair(h.db.sql, 'server-1');
  expect(await settingsIn(h.db.sql)).toHaveLength(2);

  await purgeSystem(h.db.sql, { system: 'server-1', transcripts: false });
  expect((await settingsIn(h.db.sql)).map(({ system }) => system)).toEqual(['laptop-1']);
  await h.limits.refresh();
  expect([...h.limits.current().systems.keys()]).toEqual(['laptop-1']);
});
