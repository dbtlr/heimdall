import { expect, test } from 'bun:test';
import { chmod, mkdir, realpath, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { observeHomebrew } from './homebrew.ts';
import { createUpdatesSource, parseUpdatesConfig, startUpdates } from './source.ts';

const defaultPrefixes = (homebrewPrefixes: string[]) => ({
  ...parseUpdatesConfig({ homebrewPrefixes }),
  homebrewPrefixesConfigured: false,
});

test('parseUpdatesConfig validates defaults, configured homebrewPrefixes flag, and rejects invalid or unknown settings', () => {
  expect(parseUpdatesConfig(undefined)).toMatchObject({
    homebrewPrefixesConfigured: false,
    intervalHours: 6,
  });
  expect(parseUpdatesConfig({ intervalHours: 1 }).homebrewPrefixesConfigured).toBe(false);
  expect(parseUpdatesConfig({ homebrewPrefixes: [] }).homebrewPrefixesConfigured).toBe(true);
  expect(parseUpdatesConfig({ aptListsDir: '/mock/apt/lists', intervalHours: 12 })).toMatchObject({
    aptListsDir: '/mock/apt/lists',
    intervalHours: 12,
  });

  expect(() => parseUpdatesConfig({ homebrewPrefixesConfigured: false })).toThrow(
    'Unknown updates setting: homebrewPrefixesConfigured',
  );
  for (const bad of [
    { intervalHours: 0 },
    { apt: 'apt' },
    { apt: `/${'é'.repeat(260)}` },
    { toString: 'unknown' },
  ]) {
    expect(() => parseUpdatesConfig(bad)).toThrow();
  }
});

test('Homebrew prefix discovery distinguishes configured vs default, dangling links, and unreadable prefixes', async () => {
  await using dir = await tempStateDir();
  await writeFile(join(dir.path, 'os-release'), 'ID=fedora\n');

  // Configured missing prefix reports unavailable; default missing prefixes emit nothing.
  const cfgPrefix = join(dir.path, 'cfg-brew');
  const configured = createUpdatesSource({
    config: parseUpdatesConfig({ homebrewPrefixes: [cfgPrefix] }),
    now: () => 1000,
    platform: 'darwin',
  });
  await configured.tick();
  expect(configured.latest()?.managers.find(({ manager }) => manager === 'homebrew')).toMatchObject(
    { installation: cfgPrefix, observedAt: 1000, result: { kind: 'unavailable' } },
  );

  for (const platform of ['darwin', 'linux'] as const) {
    const def = createUpdatesSource({
      config: {
        ...defaultPrefixes([join(dir.path, 'opt'), join(dir.path, 'usr-local')]),
        osRelease: join(dir.path, 'os-release'),
      },
      now: () => 1000,
      platform,
    });
    // oxlint-disable-next-line no-await-in-loop -- per platform.
    await def.tick();
    expect(def.latest()?.managers.filter(({ manager }) => manager === 'homebrew')).toEqual([]);
  }

  // Dangling brew symlink in default prefix reports unavailable.
  const broken = join(dir.path, 'broken-brew');
  await mkdir(join(broken, 'bin'), { recursive: true });
  await symlink('../Homebrew/bin/brew', join(broken, 'bin', 'brew'));
  const dangling = createUpdatesSource({
    config: defaultPrefixes([broken]),
    now: () => 1000,
    platform: 'darwin',
  });
  await dangling.tick();
  expect(dangling.latest()?.managers.find(({ manager }) => manager === 'homebrew')).toMatchObject({
    installation: broken,
    result: { kind: 'unavailable', reason: 'Homebrew executable is missing' },
  });

  // Unreadable default prefix reports unavailable (non-root).
  if (process.getuid?.() !== 0) {
    const locked = join(dir.path, 'locked-brew');
    await mkdir(join(locked, 'bin'), { recursive: true });
    await chmod(locked, 0o000);
    try {
      const s = createUpdatesSource({
        config: defaultPrefixes([locked]),
        now: () => 1000,
        platform: 'darwin',
      });
      await s.tick();
      expect(s.latest()?.managers.find(({ manager }) => manager === 'homebrew')).toMatchObject({
        installation: locked,
        result: { kind: 'unavailable', reason: 'Homebrew ownership cannot be established' },
      });
    } finally {
      await chmod(locked, 0o755);
    }
  }
});

test('APT os-release gating handles non-Debian OS (with and without apt), empty/unnamed, missing/unreadable os-release', async () => {
  await using dir = await tempStateDir();
  const osRelease = join(dir.path, 'os-release');

  // Fedora without apt: no entry, no command run, reboot unavailable.
  await writeFile(osRelease, 'ID=fedora\nID_LIKE="rhel centos"\n');
  let commands = 0;
  const fedora = createUpdatesSource({
    command: async () => {
      commands += 1;
      throw new Error('must not run');
    },
    config: parseUpdatesConfig({
      apt: join(dir.path, 'no-apt'),
      aptListsDir: dir.path,
      homebrewPrefixes: [],
      osRelease,
    }),
    now: () => 1000,
    platform: 'linux',
  });
  await fedora.tick();
  expect(commands).toBe(0);
  expect(fedora.latest()?.managers).toEqual([]);
  expect(fedora.latest()?.reboot.kind).toBe('unavailable');

  // Non-Debian OS where apt binary exists: unavailable with explicit reason.
  const apt = join(dir.path, 'apt');
  await writeFile(osRelease, 'ID=deepin\n');
  await writeFile(apt, '');
  const deepin = createUpdatesSource({
    config: parseUpdatesConfig({ apt, aptListsDir: dir.path, homebrewPrefixes: [], osRelease }),
    now: () => 1000,
    platform: 'linux',
  });
  await deepin.tick();
  expect(deepin.latest()?.managers).toMatchObject([
    {
      manager: 'apt',
      result: { kind: 'unavailable', reason: 'APT coverage requires a Debian-family OS' },
    },
  ]);

  // Unnamed os-release.
  for (const content of ['', 'NAME="Some Linux"\n']) {
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await writeFile(osRelease, content);
    const s = createUpdatesSource({
      config: parseUpdatesConfig({
        apt: join(dir.path, 'no-apt'),
        homebrewPrefixes: [],
        osRelease,
      }),
      now: () => 1000,
      platform: 'linux',
    });
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await s.tick();
    expect(s.latest()?.managers).toMatchObject([
      {
        manager: 'apt',
        result: {
          kind: 'unavailable',
          reason: 'APT coverage requires an os-release that names its OS',
        },
      },
    ]);
  }

  // Missing or unreadable os-release.
  for (const badPath of [join(dir.path, 'no-such-os-release'), dir.path]) {
    const s = createUpdatesSource({
      config: parseUpdatesConfig({
        apt: join(dir.path, 'no-apt'),
        homebrewPrefixes: [],
        osRelease: badPath,
      }),
      now: () => 1000,
      platform: 'linux',
    });
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await s.tick();
    expect(s.latest()?.managers).toMatchObject([
      {
        manager: 'apt',
        observedAt: 1000,
        result: { kind: 'unavailable', reason: 'APT coverage requires a readable os-release' },
      },
    ]);
    expect(s.latest()?.reboot.kind).toBe('unavailable');
  }
});

test('APT collects census, security updates, lists dir mtime, reboot marker, and rejects malformed/oversized/unknown-status output', async () => {
  await using dir = await tempStateDir();
  const osRelease = join(dir.path, 'os-release');
  const lists = join(dir.path, 'lists');
  await writeFile(osRelease, 'ID=ubuntu\nID_LIKE=debian\n');

  // Missing lists dir preserves installed census and reads reboot marker.
  const noMeta = createUpdatesSource({
    command: async () => ({
      exitCode: 0,
      kind: 'exited',
      stderr: '',
      stdout: 'installed\tlibfoo\tamd64\t1.0\n',
    }),
    config: parseUpdatesConfig({
      aptListsDir: lists,
      homebrewPrefixes: [],
      osRelease,
      rebootMarker: join(dir.path, 'reboot'),
    }),
    now: () => 1000,
    platform: 'linux',
  });
  await noMeta.tick();
  expect(noMeta.latest()).toMatchObject({
    managers: [
      { installed: { names: ['libfoo:amd64'], observedAt: 1000 }, result: { kind: 'unavailable' } },
    ],
    reboot: { kind: 'available', required: false },
  });

  // Security updates & lists directory mtime (not older index file mtime).
  await mkdir(lists);
  await writeFile(join(lists, 'repo_Packages.lz4'), 'local index');
  const refreshedAt = new Date('2026-10-28T20:34:06Z');
  await utimes(
    join(lists, 'repo_Packages.lz4'),
    new Date('2025-10-22T16:35:19Z'),
    new Date('2025-10-22T16:35:19Z'),
  );
  await utimes(lists, refreshedAt, refreshedAt);
  const aptSec = createUpdatesSource({
    command: async (cmd) => ({
      exitCode: 0,
      kind: 'exited',
      stderr: '',
      stdout:
        cmd[0] === '/usr/bin/dpkg-query'
          ? 'installed\tlibfoo\tamd64\t1.0\n'
          : 'Listing...\nlibfoo/stable-security 2.0 amd64 [upgradable from: 1.0]\n',
    }),
    config: parseUpdatesConfig({ aptListsDir: lists, homebrewPrefixes: [], osRelease }),
    now: () => refreshedAt.getTime() + 60_000,
    platform: 'linux',
  });
  await aptSec.tick();
  expect(aptSec.latest()?.managers[0]).toMatchObject({
    installed: { names: ['libfoo:amd64'] },
    result: {
      kind: 'available',
      metadataAt: refreshedAt.getTime(),
      updates: [{ available: '2.0', installed: '1.0', name: 'libfoo:amd64', security: true }],
    },
  });

  // Partially installed packages survive failed apt check; unknown status or garbage or oversized census drops installed.
  let failed = false;
  let unknownStatus = false;
  const partial = createUpdatesSource({
    command: async (cmd) => {
      if (cmd[0] === '/usr/bin/dpkg-query') {
        return {
          exitCode: 0,
          kind: 'exited',
          stderr: '',
          stdout: `${unknownStatus ? 'unrecognized' : 'half-configured'}\topenssl\tamd64\t3.0.1-1\ninstalled\tbash\tamd64\t5.0\nunpacked\tfoo\tamd64\t1\nhalf-installed\tbar\tamd64\t1\ntriggers-awaited\tbaz\tamd64\t1\ntriggers-pending\tqux\tamd64\t1\nconfig-files\tremoved\tamd64\t1\nnot-installed\tabsent\tamd64\t1\n`,
        };
      }
      return failed
        ? { kind: 'timed out' }
        : {
            exitCode: 0,
            kind: 'exited',
            stderr: '',
            stdout:
              'Listing...\nopenssl/stable-security 3.0.2-1 amd64 [upgradable from: 3.0.1-1]\n',
          };
    },
    config: parseUpdatesConfig({ aptListsDir: lists, homebrewPrefixes: [], osRelease }),
    now: Date.now,
    platform: 'linux',
  });
  await partial.tick();
  expect(partial.latest()?.managers[0]?.installed?.versions).toEqual([
    { name: 'bash:amd64', version: '5.0' },
  ]);
  failed = true;
  await partial.tick();
  expect(partial.latest()?.managers[0]).toMatchObject({
    installed: {
      names: ['openssl:amd64', 'bash:amd64', 'foo:amd64', 'bar:amd64', 'baz:amd64', 'qux:amd64'],
      versions: [{ name: 'bash:amd64', version: '5.0' }],
    },
    result: { kind: 'unavailable' },
  });
  unknownStatus = true;
  await partial.tick();
  expect(partial.latest()?.managers[0]?.installed).toBeUndefined();

  // Garbage or oversized census leaves installed undefined.
  for (const stdout of [
    'garbage',
    Array.from(
      { length: 19_000 },
      (_, i) => `installed\tpackage${i}${'x'.repeat(80)}\tamd64\t1\n`,
    ).join(''),
  ]) {
    const s = createUpdatesSource({
      command: async () => ({ exitCode: 0, kind: 'exited', stderr: '', stdout }),
      config: parseUpdatesConfig({ aptListsDir: lists, homebrewPrefixes: [], osRelease }),
      now: () => 1000,
      platform: 'linux',
    });
    // oxlint-disable-next-line no-await-in-loop -- sequential.
    await s.tick();
    expect(s.latest()?.managers[0]).toMatchObject({ result: { kind: 'unavailable' } });
    expect(s.latest()?.managers[0]?.installed).toBeUndefined();
  }
});

test('Homebrew verifies signed JWS metadata without running brew, enforces ownership, and reads newest local versions', async () => {
  const { constants, generateKeyPairSync, sign } = await import('node:crypto');
  await using dir = await tempStateDir();
  const prefix = join(dir.path, 'brew');
  const cache = join(dir.path, 'cache');
  await mkdir(join(prefix, 'bin'), { recursive: true });
  await mkdir(join(prefix, 'Library/Homebrew/api'), { recursive: true });
  await mkdir(join(prefix, 'Cellar/foo/1.0'), { recursive: true });
  await writeFile(join(prefix, 'bin/brew'), '#!/bin/false');
  await writeFile(
    join(prefix, 'Cellar/foo/1.0/INSTALL_RECEIPT.json'),
    JSON.stringify({ source: { tap: 'homebrew/core' } }),
  );
  await mkdir(cache);
  // oxlint-disable-next-line node/no-sync -- ephemeral RSA test key.
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(
    join(prefix, 'Library/Homebrew/api/homebrew-1.pem'),
    keys.publicKey.export({ format: 'pem', type: 'spki' }),
  );
  const protectedHeader = Buffer.from(JSON.stringify({ alg: 'PS512', b64: false })).toString(
    'base64url',
  );
  const signJws = (payload: string) =>
    JSON.stringify({
      payload,
      signatures: [
        {
          header: { kid: 'homebrew-1' },
          protected: protectedHeader,
          signature: sign('sha512', Buffer.from(`${protectedHeader}.${payload}`), {
            key: keys.privateKey,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: 64,
          }).toString('base64url'),
        },
      ],
    });

  await writeFile(
    join(cache, 'formula.jws.json'),
    signJws(
      JSON.stringify([
        {
          name: 'foo',
          revision: 0,
          tap: 'homebrew/core',
          version_scheme: 0,
          versions: { stable: '2.0' },
        },
      ]),
    ),
  );
  const source = createUpdatesSource({
    command: async () => {
      throw new Error('must never run brew');
    },
    config: parseUpdatesConfig({ homebrewCacheDir: cache, homebrewPrefixes: [prefix] }),
    now: Date.now,
    platform: 'darwin',
  });
  await source.tick();
  expect(source.latest()?.managers[0]).toMatchObject({
    installed: { names: ['formula:foo'] },
    manager: 'homebrew',
    result: {
      kind: 'available',
      updates: [{ available: '2.0', installed: '1.0', name: 'formula:foo', security: null }],
    },
  });

  // Add cask + signed cask JWS, then tamper signature -> unavailable while keeping local versions.
  await mkdir(join(prefix, 'Caskroom/bar/1.0'), { recursive: true });
  const caskReceipt = join(prefix, 'Caskroom/bar/.metadata/1.0/20260101000000/Casks');
  await mkdir(caskReceipt, { recursive: true });
  await writeFile(
    join(caskReceipt, 'bar.json'),
    JSON.stringify({ tap: 'homebrew/cask', token: 'bar', version: '1.0' }),
  );
  const signedCask = signJws(JSON.stringify([{ token: 'bar', version: '2.0' }]));
  await writeFile(join(cache, 'cask.jws.json'), signedCask);
  await source.tick();
  expect(source.latest()?.managers[0]).toMatchObject({
    installed: { names: ['formula:foo', 'cask:bar'] },
    result: {
      kind: 'available',
      updates: [{ name: 'formula:foo' }, { available: '2.0', name: 'cask:bar' }],
    },
  });
  await writeFile(join(cache, 'cask.jws.json'), signedCask.replace('"payload":"', '"payload":" '));
  await source.tick();
  expect(source.latest()?.managers[0]).toMatchObject({
    installed: {
      names: ['formula:foo', 'cask:bar'],
      versions: [
        { name: 'formula:foo', version: '1.0' },
        { name: 'cask:bar', version: '1.0' },
      ],
    },
    result: { kind: 'unavailable' },
  });

  // Newest local versions without cache, HEAD keg uncertainty, and corrupt receipt rejection.
  await mkdir(join(prefix, 'Cellar/foo/2.0'), { recursive: true });
  await writeFile(
    join(prefix, 'Cellar/foo/2.0/INSTALL_RECEIPT.json'),
    JSON.stringify({ source: { tap: 'homebrew/core' } }),
  );
  await mkdir(join(prefix, 'Cellar/uncertain/HEAD-abc'), { recursive: true });
  await writeFile(
    join(prefix, 'Cellar/uncertain/HEAD-abc/INSTALL_RECEIPT.json'),
    JSON.stringify({ source: { tap: 'homebrew/core' } }),
  );
  const noCache = createUpdatesSource({
    config: parseUpdatesConfig({
      homebrewCacheDir: join(dir.path, 'missing-cache'),
      homebrewPrefixes: [prefix],
    }),
    now: Date.now,
    platform: 'darwin',
  });
  await noCache.tick();
  expect(noCache.latest()?.managers[0]).toMatchObject({
    installed: {
      versions: [
        { name: 'formula:foo', version: '2.0' },
        { name: 'cask:bar', version: '1.0' },
      ],
    },
    result: { kind: 'unavailable' },
  });
  expect(noCache.latest()?.managers[0]?.installed?.names.toSorted()).toEqual([
    'cask:bar',
    'formula:foo',
    'formula:uncertain',
  ]);
  await writeFile(join(prefix, 'Cellar/foo/2.0/INSTALL_RECEIPT.json'), '{corrupt');
  await noCache.tick();
  expect(noCache.latest()?.managers[0]?.installed).toBeUndefined();

  // Shared prefix ownership boundary.
  const shared = join(await realpath(dir.path), 'shared-prefix');
  const repository = join(shared, 'Homebrew');
  const cellar = join(shared, 'Cellar');
  const caskroom = join(shared, 'Caskroom');
  await mkdir(join(repository, 'bin'), { recursive: true });
  await mkdir(join(shared, 'bin'));
  await mkdir(join(cellar, 'foo/1.0'), { recursive: true });
  await writeFile(join(repository, 'bin/brew'), '#!/bin/false');
  await symlink(join(repository, 'bin/brew'), join(shared, 'bin/brew'));
  await writeFile(
    join(cellar, 'foo/1.0/INSTALL_RECEIPT.json'),
    JSON.stringify({ source: { tap: 'homebrew/core' } }),
  );
  const uid = process.getuid?.() ?? 1000;
  const observe = (foreign: string) =>
    observeHomebrew({
      cacheDir: join(dir.path, 'cache2'),
      observedAt: 1000,
      ownerOf: async (path) => (path === foreign ? uid + 1 : uid),
      prefix: shared,
    });
  expect((await observe(shared)).installed?.names).toEqual(['formula:foo']);
  expect((await observe(repository)).installed).toBeUndefined();
  expect((await observe(join(repository, 'bin/brew'))).installed).toBeUndefined();
  expect((await observe(cellar)).installed).toBeUndefined();
  await mkdir(caskroom);
  expect((await observe(caskroom)).installed).toBeUndefined();
});

test('stopping startUpdates cancels the active command and publishes no cancelled evidence', async () => {
  await using dir = await tempStateDir();
  const osRelease = join(dir.path, 'os-release');
  await writeFile(osRelease, 'ID=debian\n');
  const entered = Promise.withResolvers<void>();
  const source = startUpdates({
    command: async (_, options) => {
      entered.resolve();
      const cancelled = Promise.withResolvers<void>();
      options?.signal?.addEventListener('abort', () => cancelled.resolve(), { once: true });
      await cancelled.promise;
      return { kind: 'cancelled' };
    },
    config: parseUpdatesConfig({ aptListsDir: dir.path, homebrewPrefixes: [], osRelease }),
    log: { info: () => 0, warn: () => 0 },
    now: Date.now,
    platform: 'linux',
  });
  await entered.promise;
  await source.stop();
  expect(source.latest()).toBeUndefined();
});
