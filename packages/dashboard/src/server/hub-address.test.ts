import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tempHome } from '@heimdall/service/testing';

import { findHub, hubFinder } from './hub-address.ts';

const homeWith = async (hubToml?: string) => {
  const home = await tempHome();
  if (hubToml !== undefined) {
    await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
    await writeFile(join(home.path, '.config', 'heimdall', 'hub.toml'), hubToml);
  }
  return home;
};

const addressOf = async (env: Record<string, string>, hubToml?: string) => {
  await using home = await homeWith(hubToml);
  const address = await findHub({ HOME: home.path, ...env });
  return address.kind === 'found' ? address.url.href : address;
};

test.each([
  ['no file', undefined, 'http://127.0.0.1:8080/'],
  ['only a database', '[database]\nurl = "postgres://x"\n', 'http://127.0.0.1:8080/'],
  ['a host and port', 'host = "192.0.2.10"\nport = "9090"\n', 'http://192.0.2.10:9090/'],
  ['every IPv4 interface', 'host = "0.0.0.0"\nport = 8081\n', 'http://127.0.0.1:8081/'],
  ['every IPv6 interface', 'host = "::"\n', 'http://[::1]:8080/'],
])('with %s in the home hub.toml, the Hub is found where it listens', async (_, toml, href) => {
  expect(await addressOf({}, toml)).toBe(href);
});

test('HEIMDALL_HUB_URL wins, with its path, and an invalid one never falls back or shows its value', async () => {
  const file = 'port = 9090\n';
  const database = { HEIMDALL_DATABASE_URL: 'postgres://x' };
  expect(await addressOf({ ...database, HEIMDALL_HUB_URL: 'https://hub.example/base' }, file)).toBe(
    'https://hub.example/base',
  );
  for (const url of ['ftp://s3cret', 'http://me:s3cret@hub', 'http://hub/?s3cret', 's3cret']) {
    // oxlint-disable-next-line no-await-in-loop -- one address at a time.
    const address = await addressOf({ HEIMDALL_HUB_URL: url }, file);
    expect(address).toMatchObject({ kind: 'none' });
    expect(JSON.stringify(address)).not.toContain('s3cret');
  }
});

test('a database URL without a Hub address names no Hub, since hub.toml can be another Hub’s', async () => {
  expect(await addressOf({ HEIMDALL_DATABASE_URL: 'postgres://x' }, 'port = 9090\n')).toMatchObject(
    { kind: 'none' },
  );
});

test.each(['port = 0\n', 'port = "x"\n', 'host = 5\n', 'host = "a/b"\n', 'password = "s3cret\n'])(
  'hub.toml holding %j gives no address and does not quote the file',
  async (toml) => {
    const address = await addressOf({}, toml);
    expect(address).toMatchObject({ kind: 'none' });
    expect(JSON.stringify(address)).not.toContain('s3cret');
  },
);

test('a missing address warns once and is looked for again', async () => {
  await using home = await homeWith('port = 0\n');
  const warnings: string[] = [];
  const find = hubFinder({ HOME: home.path }, (reason) => warnings.push(reason));
  expect([await find(), await find()]).toEqual([undefined, undefined]);
  expect(warnings).toHaveLength(1);
  await writeFile(join(home.path, '.config', 'heimdall', 'hub.toml'), 'port = 9090\n');
  expect((await find())?.href).toBe('http://127.0.0.1:9090/');
});
