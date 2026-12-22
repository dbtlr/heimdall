import { expect, test } from 'bun:test';

import type { ConfigurationDocument } from '@heimdall/schema';
import type { SQL } from 'bun';

import { CLI_ACTOR } from './change-records.ts';
import { documentLimits, LIMITS_AREA } from './limit-settings.ts';
import { purgeSystem } from './purge.ts';
import { applyDocument, changeSettings, readSettingsVersion } from './stored-settings.ts';
import { NOW, startHub, unpair, lockWaits } from './testing/hub.ts';
import { migratedDatabase } from './testing/postgres.ts';

const alert = (value: number) => ({ conditions: { disk: { alert: value } } });

// What became of the limits of a document, with the change it left.
const apply = async (
  sql: SQL,
  manager: string,
  document: ConfigurationDocument,
  section?: unknown,
) => {
  const result = await sql.begin((tx) =>
    applyDocument(tx, [{ area: LIMITS_AREA, document: documentLimits(document), section }], {
      actor: CLI_ACTOR,
      manager,
      now: NOW,
    }),
  );
  return result.kind === 'stored' ? { ...result, ...result.areas.conditions } : result;
};

const edit = (sql: SQL, field: string, value: number | null, system: string | null = null) =>
  sql.begin((tx) =>
    changeSettings(tx, LIMITS_AREA, {
      actor: CLI_ACTOR,
      edits: [{ field, system, value }],
      now: NOW,
      operation: 'change_condition_limits',
      section: undefined,
    }),
  );

const settingsIn = async (sql: SQL): Promise<Record<string, unknown>[]> => [
  ...(await sql`
  SELECT system, field, value, origin, actor_name, manager FROM hub_settings ORDER BY system, field`),
];

const versionOf = async (sql: SQL) => (await readSettingsVersion(sql, 'conditions')).version;

const lastRecord = async (sql: SQL) => {
  const [row]: Record<string, unknown>[] = await sql`
    SELECT operation, outcome, reason, detail, target_kind, target_name
    FROM change_records ORDER BY id DESC LIMIT 1`;
  return row;
};

test('a document is stored as one version, with its manager on each value, and the same one again stores nothing', async () => {
  await using db = await migratedDatabase();
  const document = {
    initial: alert(95),
    managed: { conditions: { systems: { 'server-1': { cpu: { percent: 85 } } } } },
  };
  expect(await apply(db.sql, 'fleet-1', document)).toMatchObject({ kind: 'stored', version: 2 });
  expect(await settingsIn(db.sql)).toEqual([
    {
      actor_name: 'fleet-1',
      field: 'disk.alert',
      manager: null,
      origin: 'initial',
      system: '',
      value: 95,
    },
    {
      actor_name: 'fleet-1',
      field: 'cpu.percent',
      manager: 'fleet-1',
      origin: 'set',
      system: 'server-1',
      value: 85,
    },
  ]);
  expect(await lastRecord(db.sql)).toEqual({
    detail: {
      areas: {
        conditions: {
          edits: [
            { field: 'disk.alert', previous: null, system: null, value: 95 },
            { field: 'cpu.percent', previous: null, system: 'server-1', value: 85 },
          ],
          locked: [{ field: 'cpu.percent', system: 'server-1' }],
          released: [],
          version: 2,
        },
      },
      manager: 'fleet-1',
    },
    operation: 'apply_configuration_document',
    outcome: 'applied',
    reason: null,
    target_kind: 'configuration_document',
    target_name: 'fleet-1',
  });

  const again = await apply(db.sql, 'fleet-1', document);
  expect(again).toMatchObject({ change: null, kind: 'stored', version: 2 });
  expect(await versionOf(db.sql)).toBe(2);
});

test('the import comes before a document that precedes the first start', async () => {
  await using db = await migratedDatabase();
  const applied = await apply(db.sql, 'fleet-1', { initial: alert(95) }, { disk: { alert: 92 } });
  expect(applied).toMatchObject({ change: null, settings: [{ left: 'imported', value: 92 }] });
});

test("a System's own value that an operator cleared stays cleared after the document that set it", async () => {
  await using db = await migratedDatabase();
  const document = {
    initial: { conditions: { systems: { 'server-1': { disk: { alert: 97 } } } } },
  };
  await apply(db.sql, 'fleet-1', document);
  await edit(db.sql, 'disk.alert', null, 'server-1');
  expect(await apply(db.sql, 'fleet-1', document)).toMatchObject({
    change: null,
    settings: [{ left: 'cleared', value: null }],
  });
});

test('locked and editable limits mix: a lock covers only its field and its scope', async () => {
  await using db = await migratedDatabase();
  await apply(db.sql, 'fleet-1', { managed: { conditions: { cpu: { percent: 85 } } } });

  expect(await edit(db.sql, 'cpu.warningMinutes', 100)).toMatchObject({ kind: 'stored' });
  expect(await edit(db.sql, 'cpu.percent', 95, 'server-1')).toMatchObject({ kind: 'stored' });
  expect(await edit(db.sql, 'cpu.percent', 90)).toEqual({
    kind: 'locked',
    locked: [{ field: 'cpu.percent', manager: 'fleet-1', system: null }],
    reason: 'cpu.percent for the fleet default is managed by fleet-1.',
  });
});

test("a managed value that a System's own limit conflicts with is refused whole and locks nothing", async () => {
  await using db = await migratedDatabase();
  await edit(db.sql, 'disk.warning', 84, 'server-2');
  const before = await settingsIn(db.sql);
  const refused = await apply(db.sql, 'fleet-1', {
    managed: { conditions: { cpu: { percent: 85 }, disk: { alert: 88 } } },
  });
  expect(refused).toMatchObject({ kind: 'invalid', problems: [{ system: 'server-2' }] });
  expect(await settingsIn(db.sql)).toEqual(before);
  expect(await lastRecord(db.sql)).toMatchObject({
    detail: { manager: 'fleet-1', problems: [{ system: 'server-2' }] },
    outcome: 'refused',
  });
});

test('a document that manages what another manager holds is refused whole, and its initial part alone applies', async () => {
  await using db = await migratedDatabase();
  await apply(db.sql, 'fleet-1', { managed: alert(92) });
  const initial = { conditions: { disk: { note: 60 } } };

  expect(await apply(db.sql, 'other', { initial, managed: alert(93) })).toMatchObject({
    kind: 'locked',
    locked: [{ field: 'disk.alert', manager: 'fleet-1', system: null }],
  });
  expect(await versionOf(db.sql)).toBe(2);
  expect(await apply(db.sql, 'other', { initial })).toMatchObject({
    settings: [{ changed: true, field: 'disk.note' }],
    version: 3,
  });
});

test('a setting its manager leaves out keeps its value, and an operator can change it', async () => {
  await using db = await migratedDatabase();
  await apply(db.sql, 'fleet-1', { managed: alert(92) });
  expect(await apply(db.sql, 'fleet-1', { managed: {} })).toMatchObject({
    change: {
      detail: {
        areas: { conditions: { released: [{ field: 'disk.alert', system: null }] } },
      },
    },
    released: [{ field: 'disk.alert', system: null }],
    version: 3,
  });
  expect(await settingsIn(db.sql)).toMatchObject([{ manager: null, value: 92 }]);
  expect(await edit(db.sql, 'disk.alert', 93)).toMatchObject({ kind: 'stored' });
});

// Starts each of `changes` while another session holds the area, in order, so
// they meet at its lock.
const race = async <T>(sql: SQL, changes: readonly (() => Promise<T>)[]): Promise<T[]> => {
  const holder = await sql.reserve();
  await holder`BEGIN`;
  await holder`SELECT 1 FROM hub_settings_areas ORDER BY area FOR UPDATE`;
  const running: Promise<T>[] = [];
  for (const start of changes) {
    running.push(start());
    // oxlint-disable-next-line no-await-in-loop -- each waits before the next starts.
    await lockWaits(sql, running.length);
  }
  await holder`COMMIT`;
  await holder.release();
  return Promise.all(running);
};

test('of two managers that want one setting at once, one holds it and the other changes nothing', async () => {
  await using db = await migratedDatabase();
  const results = await race(db.sql, [
    () => apply(db.sql, 'fleet-1', { managed: alert(92) }),
    () =>
      apply(db.sql, 'other', {
        managed: { conditions: { cpu: { percent: 85 }, disk: { alert: 93 } } },
      }),
  ]);
  expect(results.map(({ kind }) => kind)).toEqual(['stored', 'locked']);
  expect(await settingsIn(db.sql)).toMatchObject([
    { field: 'disk.alert', manager: 'fleet-1', value: 92 },
  ]);
});

test("a document and an operator's change at once end as one after the other, in either order", async () => {
  await using db = await migratedDatabase();
  const manage = (value: number) => () => apply(db.sql, 'fleet-1', { managed: alert(value) });
  const change = (value: number) => () => edit(db.sql, 'disk.alert', value);

  const lockedFirst = await race<{ kind: string }>(db.sql, [manage(92), change(93)]);
  expect(lockedFirst.map(({ kind }) => kind)).toEqual(['stored', 'locked']);
  await apply(db.sql, 'fleet-1', { managed: {} });

  const editedFirst = await race<{ kind: string }>(db.sql, [change(94), manage(95)]);
  expect(editedFirst.map(({ kind }) => kind)).toEqual(['stored', 'stored']);
  expect(await settingsIn(db.sql)).toMatchObject([{ manager: 'fleet-1', value: 95 }]);
});

test('purging a System removes its locked settings with it', async () => {
  await using h = await startHub();
  const own = { disk: { alert: 97 } };
  await apply(h.db.sql, 'fleet-1', {
    managed: { conditions: { systems: { 'laptop-1': own, 'server-1': own } } },
  });
  await unpair(h.db.sql, 'server-1');
  await purgeSystem(h.db.sql, { system: 'server-1', transcripts: false });
  expect(await settingsIn(h.db.sql)).toMatchObject([{ manager: 'fleet-1', system: 'laptop-1' }]);
});
