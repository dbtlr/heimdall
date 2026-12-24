import { expect, test } from 'bun:test';

import { CLIENT_GRANTS } from '@heimdall/schema';
import type { ClientGrant } from '@heimdall/schema';

import { mayPerform } from './authority.ts';

const client = (grants: ClientGrant[]) => ({
  actor: { id: '1', kind: 'client' as const, name: 'agent' },
  grants,
});

// Every set of grants a client can hold: one for each number below 4,096, whose
// binary digits say which grants are in it.
const SETS = Array.from({ length: 2 ** CLIENT_GRANTS.length }, (_, set) =>
  CLIENT_GRANTS.filter((_grant, i) => Math.floor(set / 2 ** i) % 2 === 1),
);

test('a client may make exactly the changes its grants name, and none that is for devices only', () => {
  expect(SETS).toHaveLength(4096);
  for (const grants of SETS) {
    expect(CLIENT_GRANTS.filter((grant) => mayPerform(client(grants), grant))).toEqual(grants);
    expect(mayPerform(client(grants), null)).toBe(false);
  }
});

test('an approved device may make every change but applying a configuration document', () => {
  const device = { actor: { id: '1', kind: 'device' as const, name: 'iPhone' }, grants: [] };
  expect([null, ...CLIENT_GRANTS].filter((grant) => !mayPerform(device, grant))).toEqual([
    'configuration_document',
  ]);
});
