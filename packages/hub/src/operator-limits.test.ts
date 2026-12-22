import { expect, test } from 'bun:test';

import { ConditionLimitsChangedSchema } from '@heimdall/schema';

import {
  answerOf,
  approveDevice,
  createClient,
  lockWaits,
  NOW,
  operate,
  refusalOf,
  startHub,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';

type Edit = { field: string; system: string | null; value: number | null };

const ALERT_92: Edit = { field: 'disk.alert', system: null, value: 92 };

const send = (h: Hub, token: string | undefined, version: number, edits: unknown[]) =>
  operate(h.hub, ['PUT', '/condition-limits'], {
    body: { edits, version },
    ...(token === undefined ? {} : { token }),
  });

const startedHub = async () => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('test', ${new Date(NOW)}, false, '{}')`;
  await h.limits.start();
  return { ...h, [Symbol.asyncDispose]: () => h[Symbol.asyncDispose]() };
};

test('a change through the API is active in the running Hub before its answer', async () => {
  await using h = await startedHub();
  const desk = await approveDevice(h, 'Desk Firefox');

  const { body, status } = await answerOf(send(h, desk.token, 1, [ALERT_92]));

  expect(status).toBe(200);
  const answer = ConditionLimitsChangedSchema.parse(body);
  expect(answer.conditionLimits).toEqual({ active: true, problem: null, version: 2 });
  expect(answer.change).toMatchObject({
    actor: { id: desk.id, kind: 'device', name: 'Desk Firefox' },
    detail: { edits: [{ ...ALERT_92, previous: null }], version: 2 },
    operation: 'change_condition_limits',
    outcome: 'applied',
  });
  expect(h.limits.current().disk.alert).toBe(92);
});

test('a refusal says which System and limits conflict, or which version is stored now', async () => {
  await using h = await startedHub();
  const { token } = await approveDevice(h, 'Desk Firefox');
  await answerOf(send(h, token, 1, [{ field: 'disk.warning', system: 'server-2', value: 84 }]));

  const conflict = await answerOf(send(h, token, 2, [{ ...ALERT_92, value: 88 }]));
  expect(conflict.status).toBe(400);
  expect(conflict.body).toMatchObject({
    code: 'invalid_settings',
    problems: [
      {
        gap: 4,
        lower: { field: 'disk.warning', value: 84 },
        margin: 5,
        system: 'server-2',
        upper: { field: 'disk.alert', value: 88 },
      },
    ],
  });
  const stale = await answerOf(send(h, token, 1, [ALERT_92]));
  expect([stale.status, stale.body.code, stale.body.storedVersion]).toEqual([
    409,
    'stale_version',
    2,
  ]);
  for (const edits of [
    [],
    [{ ...ALERT_92, field: 'disk.colour' }],
    [ALERT_92, { ...ALERT_92, value: 93 }],
    [{ ...ALERT_92, system: 'bad.name' }],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time.
    expect(await refusalOf(send(h, token, 2, edits))).toEqual([400, 'invalid_request']);
  }
});

test('only an approved device or a client with the condition_limits grant changes limits', async () => {
  await using h = await startedHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const client = async (name: string, grants: string[]) => {
    const created = await createClient(h, desk, name);
    await operate(h.hub, ['PUT', `/clients/${created.id}/grants`], {
      body: { grants },
      token: desk.token,
    });
    return created;
  };
  const other = await client('other', ['silence', 'delivery_test', 'pairing_codes', 'unpair']);
  const agent = await client('agent', ['condition_limits']);

  expect(await refusalOf(send(h, other.token, 1, [ALERT_92]))).toEqual([403, 'forbidden']);
  expect(await refusalOf(send(h, undefined, 1, [ALERT_92]))).toEqual([401, 'unauthorized']);
  expect(h.limits.current().disk.alert).toBe(90);

  const { body } = await answerOf(send(h, agent.token, 1, [ALERT_92]));
  expect(ConditionLimitsChangedSchema.parse(body).change?.actor).toEqual({
    id: agent.id,
    kind: 'client',
    name: 'agent',
  });
});

test('a limit keeps the last name of the device that set it once that device is revoked', async () => {
  await using h = await startedHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  await send(h, desk.token, 1, [ALERT_92]);
  await operate(h.hub, ['PUT', `/devices/${desk.id}/name`], {
    body: { name: 'Study Firefox' },
    token: desk.token,
  });
  await operate(h.hub, ['DELETE', `/devices/${desk.id}`], { token: desk.token });
  expect(await h.db.sql`SELECT actor_name FROM hub_settings`).toEqual([
    { actor_name: 'Study Firefox' },
  ]);
});

// The lock order in silences.ts: a change holds the area, then takes its rows.
test('a revocation waits for the settings area before it takes any setting the device set', async () => {
  await using h = await startedHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  await send(h, desk.token, 1, [ALERT_92]);

  const holder = await h.db.sql.reserve();
  await holder`BEGIN`;
  await holder`SELECT 1 FROM hub_settings_areas FOR UPDATE`;
  const revoked = operate(h.hub, ['DELETE', `/devices/${desk.id}`], { token: desk.token });
  await lockWaits(h.db.sql, 1);
  expect(await holder`SELECT field FROM hub_settings FOR UPDATE NOWAIT`).toHaveLength(1);
  await holder`COMMIT`;
  await holder.release();
  expect((await revoked).status).toBe(200);
});
