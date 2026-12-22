import { expect, test } from 'bun:test';

import { DocumentAppliedSchema, SettingReleasedSchema } from '@heimdall/schema';

import { CLI_ACTOR } from './change-records.ts';
import { documentLimits, LIMITS_AREA } from './limit-settings.ts';
import { applyDocument } from './stored-settings.ts';
import { configFile, invoke } from './testing/cli.ts';
import {
  answerOf,
  approveDevice,
  createClient,
  NOW,
  operate,
  refusalOf,
  startHub,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

const startedHub = async () => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  const desk = await approveDevice(h, 'Desk Firefox');
  return { ...h, desk, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};

const clientOf = async (
  h: Hub & { desk: { id: string; name: string; token: string } },
  name: string,
  grants: string[] = ['configuration_document'],
) => {
  const created = await createClient(h, h.desk, name);
  await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
    body: { grants },
    token: h.desk.token,
  });
  return created;
};

const alert = (value: number) => ({ conditions: { disk: { alert: value } } });

const apply = (h: Hub, token: string, body: unknown) =>
  operate(h.hub, ['PUT', '/configuration-document'], { body, token });

const applied = async (h: Hub, token: string, document: unknown) =>
  DocumentAppliedSchema.parse((await answerOf(apply(h, token, document))).body);

const edit = (h: Hub, token: string, version: number, value: number, field = 'disk.alert') =>
  operate(h.hub, ['PUT', '/condition-limits'], {
    body: { edits: [{ field, system: null, value }], version },
    token,
  });

const release = (h: Hub, token: string, version: number) =>
  operate(h.hub, ['POST', '/setting-releases'], {
    body: { area: 'conditions', field: 'disk.alert', system: null, version },
    token,
  });

test('an initial 90% that an operator makes 92% stays 92% when the document is applied again', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1');
  const document = { initial: alert(90) };

  expect(await applied(h, fleet.token, document)).toMatchObject({
    change: { actor: { kind: 'client', name: 'fleet-1' }, outcome: 'applied' },
    conditions: {
      active: true,
      problem: null,
      released: [],
      settings: [{ changed: true, left: null, manager: null, origin: 'initial', value: 90 }],
      version: 2,
    },
    manager: 'fleet-1',
  });
  await answerOf(edit(h, h.desk.token, 2, 92));

  expect(await applied(h, fleet.token, document)).toMatchObject({
    change: null,
    conditions: {
      active: true,
      settings: [{ changed: false, left: 'edited', origin: 'set', value: 92 }],
      version: 3,
    },
  });
  expect(h.limits.current().disk.alert).toBe(92);
});

test('a locked limit refuses an approved device and a granted client alike, with who holds it, and the whole batch', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1', ['configuration_document', 'condition_limits']);
  await applied(h, fleet.token, { managed: alert(92) });

  const batch = {
    edits: [
      { field: 'disk.note', system: null, value: 60 },
      { field: 'disk.alert', system: null, value: 93 },
    ],
    version: 2,
  };
  for (const { token } of [h.desk, fleet]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    const refused = await answerOf(
      operate(h.hub, ['PUT', '/condition-limits'], { body: batch, token }),
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      code: 'locked',
      error: 'disk.alert for the fleet default is managed by fleet-1.',
      locked: [{ field: 'disk.alert', manager: 'fleet-1', system: null }],
    });
  }
  expect(await h.db.sql`SELECT field, value FROM hub_settings`).toEqual([
    { field: 'disk.alert', value: 92 },
  ]);
});

test('only a client with the grant applies a document, and a device is told why it does not', async () => {
  await using h = await startedHub();
  const other = await clientOf(h, 'other', ['condition_limits']);
  const document = { managed: alert(92) };

  expect(await refusalOf(apply(h, other.token, document))).toEqual([403, 'forbidden']);
  const device = await answerOf(apply(h, h.desk.token, document));
  expect([device.status, device.body.code]).toEqual([403, 'forbidden']);
  expect(device.body.error).toContain('An approved device cannot apply a configuration document.');
  expect(await h.db.sql`SELECT field FROM hub_settings`).toHaveLength(0);
});

test('a device releases a lock and the value stays; a client cannot; the next document locks it again', async () => {
  await using h = await startedHub();
  const fleet = await clientOf(h, 'fleet-1');
  await applied(h, fleet.token, { managed: alert(92) });

  expect(await refusalOf(release(h, fleet.token, 2))).toEqual([403, 'forbidden']);
  const { change, conditions } = SettingReleasedSchema.parse(
    (await answerOf(release(h, h.desk.token, 2))).body,
  );
  expect(conditions).toEqual({ active: true, problem: null, version: 3 });
  expect(change).toMatchObject({
    actor: { name: 'Desk Firefox' },
    detail: { field: 'disk.alert', manager: 'fleet-1', system: null, version: 3 },
    operation: 'release_setting',
  });
  expect(await h.db.sql`SELECT value, origin, manager FROM hub_settings`).toEqual([
    { manager: null, origin: 'set', value: 92 },
  ]);

  await applied(h, fleet.token, { managed: alert(92) });
  // A late repeat of the release does not end the new lock.
  expect(await refusalOf(release(h, h.desk.token, 2))).toEqual([409, 'stale_version']);
  expect(await h.db.sql`SELECT manager FROM hub_settings`).toEqual([{ manager: 'fleet-1' }]);
});

test('revoking a manager’s client leaves its locks, and a new client of that name is that manager', async () => {
  await using h = await startedHub();
  const first = await clientOf(h, 'fleet-1');
  await applied(h, first.token, { managed: alert(92) });
  await operate(h.hub, ['DELETE', `/clients/${first.id}`], { token: h.desk.token });

  expect(await refusalOf(edit(h, h.desk.token, 2, 93))).toEqual([409, 'locked']);
  const second = await clientOf(h, 'fleet-1');
  expect(await applied(h, second.token, { managed: alert(94) })).toMatchObject({
    conditions: { settings: [{ changed: true, manager: 'fleet-1', value: 94 }] },
  });
});

test('the local CLI under a client’s name is that manager, and either route answers the same', async () => {
  await using h = await startedHub();
  await using other = await startedHub();
  const fleet = await clientOf(h, 'fleet-1');
  const document = {
    initial: { conditions: { disk: { note: 60 } } },
    managed: {
      conditions: { disk: { alert: 92 }, systems: { 'server-1': { cpu: { percent: 85 } } } },
    },
  };
  const overApi = await applied(h, fleet.token, document);
  const byCli = await other.db.sql.begin((tx) =>
    applyDocument(
      tx,
      [{ area: LIMITS_AREA, document: documentLimits(document), section: undefined }],
      { actor: CLI_ACTOR, manager: 'fleet-1', now: NOW },
    ),
  );
  const { released, settings, version } = overApi.conditions;
  expect(byCli).toMatchObject({
    areas: { conditions: { released, settings, version } },
    kind: 'stored',
  });

  // Each route's document updates and releases the other's locks.
  await using file = await configFile(['[managed.conditions.disk]', 'alert = 94']);
  const command = ['settings', 'apply', file.path, '--manager', 'fleet-1'];
  const { stdout } = await invoke([...command, '--database', h.db.url.href]);
  expect(stdout).toContain('disk.alert for the fleet default = 94 (set, managed by fleet-1)');
  expect(stdout).toContain('cpu.percent for server-1: released');
  expect(await applied(h, fleet.token, { managed: {} })).toMatchObject({
    conditions: { released: [{ field: 'disk.alert', system: null }] },
  });
});
