import { expect, test } from 'bun:test';
import { chmod, mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { daemonStillPaired, readIdentity, stillPaired } from './identity.ts';
import { givenIdentity, TOKEN } from './testing/cli.ts';
import { tempStateDir } from './testing/fixtures.ts';

const owner = () => process.getuid?.() ?? 0;

const exposuresOf = async (stateDir: string, uid = owner()) => {
  const read = await readIdentity(stateDir, { uid });
  if (read.kind !== 'paired') {
    throw new Error(`expected an identity, found ${read.kind}`);
  }
  return read.exposures;
};

test('readIdentity checks file permissions, state directory writability, and ownership', async () => {
  await using dir = await tempStateDir();
  const path = await givenIdentity(dir.path);
  expect(await exposuresOf(dir.path)).toEqual([]);

  // 0755 dir (read+enter only) is private; 0770 (group-writable) is exposed.
  await chmod(dir.path, 0o755);
  expect(await exposuresOf(dir.path)).toEqual([]);

  await chmod(dir.path, 0o770);
  const dirExp = await exposuresOf(dir.path);
  expect(dirExp).toHaveLength(1);
  expect(dirExp[0]).toContain(`can write to ${dir.path}`);
  expect(dirExp[0]).toContain(`chmod go-w ${dir.path}`);
  await chmod(dir.path, 0o700);

  // Group-readable identity file is exposed.
  await chmod(path, 0o640);
  const fileExp = await exposuresOf(dir.path);
  expect(fileExp).toHaveLength(1);
  expect(fileExp[0]).toContain(`${path} has mode 0640`);
  expect(fileExp[0]).toContain(`chmod 600 ${path}`);
  await chmod(path, 0o600);

  // Wrong owner uid is exposed.
  const { uid } = await stat(path);
  expect(await exposuresOf(dir.path, uid + 1)).toEqual([
    `${path} is owned by uid ${String(uid)}, not this user (uid ${String(uid + 1)})`,
  ]);
});

test('stillPaired and daemonStillPaired verify Hub origin, stateDir, token, missing/invalid files, and throw on read errors', async () => {
  await using dir = await tempStateDir();
  await using other = await tempStateDir();
  await givenIdentity(dir.path);

  expect(await stillPaired({ hub: 'http://h.example', stateDir: dir.path, token: TOKEN })).toBe(
    true,
  );
  const given = { hub: new URL('http://h.example/base/path'), stateDir: dir.path, token: TOKEN };
  expect(await daemonStillPaired(given)()).toBe(true);
  expect(await daemonStillPaired({ ...given, hub: new URL('http://other.example') })()).toBe(false);
  expect(await daemonStillPaired({ ...given, stateDir: other.path })()).toBe(false);
  expect(await daemonStillPaired({ ...given, token: 'another-token' })()).toBe(false);

  // Token or Hub change in identity.json invalidates pairing.
  await Promise.all(
    [
      { hub: 'http://h.example', token: 'another-token' },
      { hub: 'http://other.example', token: TOKEN },
    ].map(async (override) => {
      await using changed = await tempStateDir();
      await givenIdentity(changed.path, override);
      expect(
        await stillPaired({ hub: 'http://h.example', stateDir: changed.path, token: TOKEN }),
      ).toBe(false);
    }),
  );

  // Missing or invalid identity is unpaired.
  await writeFile(join(other.path, 'identity.json'), '{"system":"server-1"}', { mode: 0o600 });
  await using missing = await tempStateDir();
  expect(
    await Promise.all(
      [missing.path, other.path].map((stateDir) =>
        stillPaired({ hub: 'http://h.example', stateDir, token: TOKEN }),
      ),
    ),
  ).toEqual([false, false]);

  // Unreadable identity (directory in its place) rejects rather than claiming unpaired.
  await using broken = await tempStateDir();
  await mkdir(join(broken.path, 'identity.json'));
  const error = await stillPaired({
    hub: 'http://h.example',
    stateDir: broken.path,
    token: TOKEN,
  })
    .then(() => undefined)
    .catch((thrown: unknown) => thrown);
  expect(String(error)).toContain('could not read');
});
