import { expect, test } from 'bun:test';

import { approveDevice, NOW, operate, startHub } from '@heimdall/hub/testing';

import { readSilences } from './silences.ts';

const HOUR = 3_600_000;

test('a silence is read with its id, when it was set, and who set it by the name it has now or had last', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const phone = await approveDevice(h, 'iPhone');
  await operate(h.hub, ['PUT', '/systems/laptop-1/silence'], {
    body: { until: new Date(NOW + HOUR).toISOString() },
    token: phone.token,
  });
  await h.db.sql`
    INSERT INTO silences (system, until, created_at)
    VALUES ('server-1', ${new Date(NOW + HOUR)}, ${new Date(NOW - HOUR)})`;
  const read = () => readSilences(h.db.sql, { now: NOW, systems: ['laptop-1', 'server-1'] });
  const setter = { id: phone.id, kind: 'device' as const };

  await operate(h.hub, ['PUT', `/devices/${phone.id}/name`], {
    body: { name: 'Old phone' },
    token: desk.token,
  });
  const silences = await read();
  expect(silences.get('laptop-1')).toEqual({
    id: expect.any(String),
    setAt: NOW,
    setBy: { ...setter, name: 'Old phone' },
    until: NOW + HOUR,
  });
  expect(silences.get('server-1')).toMatchObject({
    setAt: NOW - HOUR,
    setBy: { id: null, kind: 'unknown', name: null },
  });

  await operate(h.hub, ['DELETE', `/devices/${phone.id}`], { token: desk.token });
  expect((await read()).get('laptop-1')?.setBy).toEqual({ ...setter, name: 'Old phone' });
});

test('a silence of a Hub that predates setters is read without an id, by an unknown setter', async () => {
  await using h = await startHub({ fresh: true });
  await h.db.sql.unsafe(`
    ALTER TABLE silences DROP COLUMN id, DROP COLUMN setter_kind, DROP COLUMN setter_id,
      DROP COLUMN setter_name;
    DROP TABLE clients, approval_codes, approved_devices;
  `);
  await h.db.sql`
    INSERT INTO silences (system, until, created_at)
    VALUES ('laptop-1', ${new Date(NOW + HOUR)}, ${new Date(NOW)})`;
  const silences = await readSilences(h.db.sql, { now: NOW, systems: ['laptop-1'] });
  expect(silences.get('laptop-1')).toEqual({
    id: undefined,
    setAt: NOW,
    setBy: { id: null, kind: 'unknown', name: null },
    until: NOW + HOUR,
  });
});
