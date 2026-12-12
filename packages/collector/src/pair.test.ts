import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { openRecords } from './records.ts';
import { givenIdentity, invoke, TOKEN } from './testing/cli.ts';
import { fakeHub, rawHub, unreachableHub } from './testing/fake-hub.ts';
import { tempStateDir } from './testing/fixtures.ts';

const CODE = '7k3m-q9xa';
const NEW_TOKEN = 'Zx9_Lm-2Qp8Rt5Wv1Yb3Nc6Hd0Kf4Gj7Ss2Ae9Ui0Oo';

const paired =
  (system = 'desktop-1', token = NEW_TOKEN) =>
  () =>
    Response.json({ system, token }, { headers: { 'cache-control': 'no-store' } });

const refused = () => Response.json({ error: 'invalid or expired code' }, { status: 400 });
const pair = (hub: string, stateDir: string, code = CODE) =>
  invoke(['pair', code, '--hub', hub, '--state-dir', stateDir]);

const expectNoSecrets = (output: { stderr: string; stdout: string }) => {
  for (const secret of [CODE, CODE.toUpperCase(), TOKEN, NEW_TOKEN]) {
    expect(output.stdout).not.toContain(secret);
    expect(output.stderr).not.toContain(secret);
  }
};

const failsKeepingIdentity = async (hub: string, message: string) => {
  await using dir = await tempStateDir();
  const path = await givenIdentity(dir.path);
  const before = await readFile(path);

  const result = await pair(hub, dir.path);

  expect(await readFile(path)).toEqual(before);
  expect(await readdir(dir.path)).toEqual(['identity.json']);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain(message);
  expectNoSecrets(result);
  expect(result.code).toBe(1);
};

test('pair redeems code, writes 0600 identity in 0700 stateDir, supports path prefixes, config lookup, and requires --hub', async () => {
  await using dir = await tempStateDir();
  await using hub = fakeHub(paired());

  const missingHub = await invoke(['pair', CODE, '--state-dir', dir.path]);
  expect(missingHub.stderr).toContain('--hub');
  expect(missingHub.code).toBe(2);

  const stateDir = join(dir.path, 'not', 'yet');
  const first = await pair(`${hub.url}/`, stateDir);
  expect(first.code).toBe(0);
  expect(hub.requests).toEqual([
    { body: JSON.stringify({ code: CODE }), method: 'POST', path: '/api/v1/pair' },
  ]);
  const idPath = join(stateDir, 'identity.json');
  expect(JSON.parse(await readFile(idPath, 'utf8'))).toEqual({
    hub: hub.url,
    system: 'desktop-1',
    token: NEW_TOKEN,
  });
  expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
  expect((await stat(idPath)).mode & 0o777).toBe(0o600);
  expect(await readdir(stateDir)).toEqual(['identity.json']);
  expect(first.stdout).toBe(
    'Paired as desktop-1.\nIf the Collector runs as a Service, run heimdall-collector service restart.\n',
  );
  expectNoSecrets(first);

  // Path prefix sends to prefix path while binding identity to Hub origin, preserving existing dir mode.
  await using dir2 = await tempStateDir();
  await chmod(dir2.path, 0o755);
  await pair(`${hub.url}/heimdall`, dir2.path);
  expect(hub.requests.at(-1)?.path).toBe('/heimdall/api/v1/pair');
  expect(
    (JSON.parse(await readFile(join(dir2.path, 'identity.json'), 'utf8')) as { hub: string }).hub,
  ).toBe(hub.url);
  expect((await stat(dir2.path)).mode & 0o777).toBe(0o755);

  // Reads Hub and stateDir from collector.toml.
  await using home = await tempStateDir();
  const cfgState = join(home.path, 'state');
  await mkdir(join(home.path, '.config', 'heimdall'), { recursive: true });
  await writeFile(
    join(home.path, '.config', 'heimdall', 'collector.toml'),
    [`hub = "${hub.url}/"`, `stateDir = "${cfgState}"`].join('\n'),
  );
  const fromCfg = await invoke(['pair', CODE], { cwd: home.path, env: { HOME: home.path } });
  expect(fromCfg.code).toBe(0);
  expect(await Bun.file(join(cfgState, 'identity.json')).exists()).toBe(true);
});

const whole = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

test('re-pairing atomically replaces identity with 0600 mode, notes rotation, and holds job runs for new Hub', async () => {
  await using dir = await tempStateDir();
  await using hub = fakeHub(paired('desktop-1'));
  const path = await givenIdentity(dir.path, { mode: 0o644, system: 'desktop-1' });
  const before = await stat(path);

  const store = await openRecords({ stateDir: dir.path });
  store.put('job', {
    name: 'backup',
    schedule: [{ hour: 3 }],
    scheduler: 'systemd-timer',
    unit: 'backup.timer',
  });
  const started = Date.now() - 60_000;
  store.putRun('backup', {
    exitStatus: 0,
    finished: whole(started + 5000),
    started: whole(started),
  });
  store.heldRuns().settle();
  store.close();

  const result = await pair(hub.url, dir.path);
  expect(result.code).toBe(0);
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    hub: hub.url,
    system: 'desktop-1',
    token: NEW_TOKEN,
  });
  expect((await stat(path)).ino).not.toBe(before.ino);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(result.stdout).toBe(
    'Paired as desktop-1.\nThis replaced the token this System held; the old one no longer works.\nIf the Collector runs as a Service, run heimdall-collector service restart.\n',
  );
  expectNoSecrets(result);

  const after = await openRecords({ stateDir: dir.path });
  expect(after.heldRuns().runs.length).toBe(1);
  after.close();
});

test('refused, rate-limited, unreachable, unexpected status, and unfollowed redirect responses keep existing identity', async () => {
  await using h400 = fakeHub(refused);
  await failsKeepingIdentity(h400.url, 'The Hub refused the code: it is invalid or expired.');

  await using h429 = fakeHub(() =>
    Response.json(
      { error: 'too many failed codes; try again later' },
      { headers: { 'retry-after': '42' }, status: 429 },
    ),
  );
  await failsKeepingIdentity(
    h429.url,
    'The Hub has paused pairing after too many failed codes. Try again after 42 seconds.',
  );

  const dead = unreachableHub();
  await failsKeepingIdentity(dead, `Could not reach the Hub at ${dead}: `);

  await using h404 = fakeHub(() => new Response('Not found.', { status: 404 }));
  await failsKeepingIdentity(
    h404.url,
    `The Hub at ${h404.url}/ answered 404 to the Pairing request.`,
  );

  await using target = fakeHub(paired());
  await using h302 = fakeHub(
    () => new Response(null, { headers: { location: `${target.url}/api/v1/pair` }, status: 302 }),
  );
  await failsKeepingIdentity(
    h302.url,
    `The Hub at ${h302.url}/ answered 302 to the Pairing request.`,
  );
  expect(target.requests).toEqual([]);
});

test('malformed, oversized (>4 KiB), or mid-stream dropped answers keep existing identity without leaking secrets', async () => {
  for (const answer of [
    () => new Response(`{"system":"desktop-1","token":"${NEW_TOKEN}"`),
    paired('desktop-1', `${NEW_TOKEN}+/=`),
    paired('Desktop_1'),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await using hub = fakeHub(answer);
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await failsKeepingIdentity(hub.url, 'did not hold a System name and token');
  }

  await using big = fakeHub(() =>
    Response.json({ padding: 'x'.repeat(5000), system: 'desktop-1', token: NEW_TOKEN }),
  );
  await failsKeepingIdentity(big.url, "The Hub's answer was too large");

  await using dropped = rawHub(
    'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{"system":"desktop-1",',
  );
  await failsKeepingIdentity(
    dropped.url,
    'The connection to the Hub dropped before its answer arrived in full',
  );
  await failsKeepingIdentity(
    dropped.url,
    'The code may be spent: run heimdall-hub pair <system> again',
  );
});

test('filesystem failures: uncreatable stateDir avoids spending code; write failures after redeem report spent/rotated status cleanly', async () => {
  await using hub = fakeHub(paired('desktop-1'));

  // Uncreatable state directory fails before contacting Hub.
  await using dir1 = await tempStateDir();
  await writeFile(join(dir1.path, 'a-file'), '');
  const noDir = await pair(hub.url, join(dir1.path, 'a-file', 'state'));
  expect(hub.requests).toEqual([]);
  expect(noDir.stderr).toContain('Could not create the state directory');
  expect(noDir.code).toBe(1);

  // Rename failure on initial pair reports spent code and leaves no temp file.
  await using dir2 = await tempStateDir();
  await mkdir(join(dir2.path, 'identity.json', 'occupied'), { recursive: true });
  const failFirst = await pair(hub.url, dir2.path);
  expect(failFirst.code).toBe(1);
  expect(failFirst.stdout).toBe('');
  expect(failFirst.stderr).toContain(
    'The Hub paired this System as desktop-1, but its identity could not be kept',
  );
  expect(failFirst.stderr).toContain('The code is spent');
  expect(failFirst.stderr).not.toContain('rotated');
  expectNoSecrets(failFirst);
  expect(await readdir(dir2.path)).toEqual(['identity.json']);

  // Unwritable dir on rotation warns old token no longer works and preserves old file.
  await using dir3 = await tempStateDir();
  const path = await givenIdentity(dir3.path, { system: 'desktop-1' });
  const before = await readFile(path);
  await chmod(dir3.path, 0o500);
  let failRotate: Awaited<ReturnType<typeof pair>>;
  try {
    failRotate = await pair(hub.url, dir3.path);
  } finally {
    await chmod(dir3.path, 0o700);
  }
  expect(failRotate.code).toBe(1);
  expect(failRotate.stderr).toContain('The code is spent');
  expect(failRotate.stderr).toContain(
    "The Hub has already rotated desktop-1's token, so the token this System holds no longer works",
  );
  expect(failRotate.stderr).toContain('until this System pairs again');
  expectNoSecrets(failRotate);
  expect(await readFile(path)).toEqual(before);
  expect(await readdir(dir3.path)).toEqual(['identity.json']);
});
