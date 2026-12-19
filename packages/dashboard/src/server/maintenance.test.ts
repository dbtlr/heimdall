import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, storeToken, unpair } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import type { UpdateManager } from '@heimdall/schema';

import { readMaintenance } from './maintenance.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(ms);

type Pending = { name: string; security: boolean | null };

const source = (
  manager: UpdateManager['manager'],
  installation: string,
  result: UpdateManager['result'],
  observedAt = NOW - 20 * MINUTE,
): UpdateManager => ({ installation, manager, observedAt, result });

const CURRENT: UpdateManager['result'] = {
  kind: 'available',
  metadataAt: NOW - 2 * HOUR,
  updates: [],
};

const hear = async (
  h: Hub,
  system: string,
  pending: Pending[],
  {
    arch = 'x64',
    installed,
    passAt = NOW - 20 * MINUTE,
    reboot = false,
    result,
    services = [],
    sources = [],
  }: {
    arch?: string;
    installed?: string[];
    passAt?: number;
    reboot?: boolean;
    result?: UpdateManager['result'];
    services?: string[];
    sources?: UpdateManager[];
  } = {},
) => {
  h.clock.now = NOW;
  const response = await push(
    h.hub,
    {
      ...report(system, [NOW]),
      collector: { arch, platform: 'linux', version: '0.1.0' },
      records: {
        records: services.map((name) => ({
          kind: 'service',
          name,
          record: { name, supervisor: 'systemd', unit: `${name}.service` },
        })),
        unreadable: [],
      },
      updates: {
        managers: [
          {
            installation: 'system',
            ...(installed && { installed: { names: installed, observedAt: passAt } }),
            manager: 'apt',
            observedAt: passAt,
            result: result ?? {
              kind: 'available',
              metadataAt: NOW - 2 * HOUR,
              updates: pending.map(({ name, security }) => ({
                available: '2',
                installed: '1',
                name,
                security,
              })),
            },
          },
          ...sources,
        ],
        reboot: { kind: 'available', observedAt: passAt, required: reboot },
      },
    },
    { token: `${system.split('-')[0] ?? system}-token` },
  );
  expect(response.status).toBe(200);
};

test('reads paired Systems’ packages, reboots, and Service updates (deduping Service packages) while excluding unpaired Systems', async () => {
  await using h = await startHub();
  await storeToken(h.db.sql, { pairedAt: NOW, system: 'mini-1', token: 'mini-token' });
  await storeToken(h.db.sql, { pairedAt: NOW, system: 'old-1', token: 'old-token' });
  await hear(
    h,
    'server-1',
    [
      { name: 'caddy:amd64', security: true },
      { name: 'curl', security: false },
      { name: 'openssl', security: true },
    ],
    { reboot: true, services: ['caddy', 'web'] },
  );
  await hear(h, 'laptop-1', [{ name: 'git', security: null }]);
  await hear(h, 'mini-1', []);
  await hear(h, 'old-1', [{ name: 'tzdata', security: false }]);
  await unpair(h.db.sql, 'old-1');
  await h.db.sql`DELETE FROM service_versions`;
  await h.db.sql`
    INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
      ('server-1', 'web', '1.0', 'github:owner/web', ${at(NOW - 10 * DAY)}),
      ('server-1', 'caddy', '1', 'apt:caddy', ${at(NOW - 10 * DAY)})
  `;
  await h.db.sql`
    INSERT INTO upstream_checks (upstream, releases, checked_at, succeeded_at, next_check_at)
    VALUES ('github:owner/web', '{"":"2.0"}', ${at(NOW)}, ${at(NOW)}, ${at(NOW + HOUR)})
  `;
  await h.db.sql`
    INSERT INTO upstream_releases (upstream, version, first_found_at)
    VALUES ('github:owner/web', '2.0', ${at(NOW - 5 * DAY)})
  `;

  const { systems } = await readMaintenance(h.db.sql, NOW);
  expect(systems.map(({ system }) => system)).toEqual(['server-1', 'laptop-1', 'mini-1']);
  const [server, laptop, mini] = systems;
  expect(
    server?.packages
      .map(({ name, security, securitySince }) => [name, security, securitySince])
      .toSorted(),
  ).toEqual([
    ['curl', false, null],
    ['openssl', true, NOW],
  ]);
  expect(server?.rebootSince).toBe(NOW);
  expect(server?.updates).toEqual([
    {
      available: '2',
      installed: '1',
      name: 'caddy',
      security: true,
      since: undefined,
      upstream: 'apt:caddy',
    },
    {
      available: '2.0',
      installed: '1.0',
      name: 'web',
      security: false,
      since: NOW - 5 * DAY,
      upstream: 'github:owner/web',
    },
  ]);
  expect(laptop?.packages).toHaveLength(1);
  expect(mini).toMatchObject({
    check: { at: NOW - 20 * MINUTE, kind: 'current' },
    packages: [],
    updates: [],
  });
});

test('judges package check freshness across failed, old metadata, never-reported, expired, multi-source, and retired sources', async () => {
  await using h = await startHub();
  await storeToken(h.db.sql, { pairedAt: NOW, system: 'quiet-1', token: 'quiet-token' });
  await storeToken(h.db.sql, { pairedAt: NOW, system: 'mini-1', token: 'mini-token' });

  const earlier = NOW - 3 * HOUR;
  await hear(h, 'server-1', [], {
    passAt: earlier,
    sources: [
      source(
        'homebrew',
        '/opt/homebrew',
        { kind: 'unavailable', reason: 'brew timed out' },
        earlier,
      ),
    ],
  });
  await hear(h, 'laptop-1', [], {
    sources: [
      source('homebrew', '/opt/homebrew', CURRENT),
      source('homebrew', '/usr/local', {
        kind: 'available',
        metadataAt: NOW - 8 * DAY,
        updates: [],
      }),
    ],
  });
  await hear(h, 'mini-1', [], { sources: [source('homebrew', '/opt/homebrew', CURRENT)] });

  const checksOf = async (now = NOW) =>
    new Map(
      (await readMaintenance(h.db.sql, now)).systems.map(({ check, system }) => [system, check]),
    );
  const checks = await checksOf();
  // A failed check says when it ran, so the card can date the failure.
  expect(checks.get('server-1')).toEqual({
    at: earlier,
    kind: 'failed',
    manager: 'Homebrew',
    reason: 'brew timed out',
  });
  expect(checks.get('laptop-1')).toEqual({
    at: NOW - 8 * DAY,
    kind: 'metadata',
    manager: 'Homebrew',
  });
  expect(checks.get('mini-1')).toEqual({ at: NOW - 20 * MINUTE, kind: 'current' });
  expect(checks.get('quiet-1')).toEqual({ kind: 'none' });
  expect((await checksOf(NOW + DAY)).get('mini-1')).toEqual({
    at: NOW - 20 * MINUTE,
    kind: 'old',
    manager: 'APT',
  });

  // Retiring Homebrew lets server-1 read as current on APT alone.
  await hear(h, 'server-1', []);
  expect((await checksOf()).get('server-1')).toEqual({ at: NOW - 20 * MINUTE, kind: 'current' });
});

test('isolates malformed update observations and malformed pending packages without breaking other Systems', async () => {
  await using h = await startHub();
  await hear(h, 'server-1', [{ name: 'openssl:amd64', security: true }]);
  await hear(h, 'laptop-1', [{ name: 'curl:amd64', security: null }], {
    sources: [source('homebrew', '/opt/homebrew', CURRENT)],
  });
  await h.db.sql`
    UPDATE update_managers SET observation = '{"manager":"homebrew"}'::jsonb
    WHERE system = 'laptop-1' AND manager = 'homebrew'
  `;
  await h.db.sql`
    UPDATE update_subjects SET pending_update = '{"name":"curl:amd64"}'::jsonb
    WHERE system = 'laptop-1'
  `;

  const byName = new Map((await readMaintenance(h.db.sql, NOW)).systems.map((s) => [s.system, s]));
  expect(byName.get('laptop-1')?.check).toEqual({ kind: 'unreadable', manager: 'Homebrew' });
  expect(byName.get('laptop-1')?.packages).toEqual([
    expect.objectContaining({ available: null, installed: null, label: 'curl', security: null }),
  ]);
  expect(byName.get('server-1')?.check).toEqual({ at: NOW - 20 * MINUTE, kind: 'current' });
  expect(byName.get('server-1')?.packages).toEqual([
    expect.objectContaining({ available: '2', installed: '1', label: 'openssl', security: true }),
  ]);
});

test('drops System architecture and :all suffixes using census first, then Collector arch, else keeping all suffixes', async () => {
  await using h = await startHub();
  await storeToken(h.db.sql, { pairedAt: NOW, system: 'mips-1', token: 'mips-token' });
  // Census says amd64 even with mostly i386 pending.
  await hear(
    h,
    'server-1',
    [
      { name: 'tzdata:all', security: null },
      { name: 'openssl:amd64', security: null },
      { name: 'libc6:i386', security: null },
      { name: 'zlib1g:i386', security: null },
    ],
    { arch: 'arm64', installed: ['bash:amd64', 'coreutils:amd64'] },
  );
  // No census -> Collector arch (arm64).
  await hear(
    h,
    'laptop-1',
    [
      { name: 'bash:arm64', security: null },
      { name: 'libc6:i386', security: null },
    ],
    { arch: 'arm64' },
  );
  // Unknown Collector arch and no census -> keep suffixes.
  await hear(h, 'mips-1', [{ name: 'openssl:amd64', security: null }], { arch: 'mips' });

  const { systems } = await readMaintenance(h.db.sql, NOW);
  const labels = (name: string) =>
    systems
      .find(({ system }) => system === name)
      ?.packages.map(({ label }) => label)
      .toSorted();

  expect(labels('server-1')).toEqual(['libc6:i386', 'openssl', 'tzdata', 'zlib1g:i386']);
  expect(labels('laptop-1')).toEqual(['bash', 'libc6:i386']);
  expect(labels('mips-1')).toEqual(['openssl:amd64']);
});

const brewWithGit = (installation: string) =>
  source('homebrew', installation, {
    kind: 'available',
    metadataAt: NOW - 2 * HOUR,
    updates: [{ available: '2', installed: '1', name: 'formula:git', security: null }],
  });

test('keeps identical Homebrew formulas pending in separate prefixes as distinct packages', async () => {
  await using h = await startHub();
  await hear(h, 'laptop-1', [], {
    sources: [brewWithGit('/opt/homebrew'), brewWithGit('/usr/local')],
  });

  const [system] = (await readMaintenance(h.db.sql, NOW)).systems;
  expect(system?.packages.map(({ installation, name }) => [installation, name]).toSorted()).toEqual(
    [
      ['/opt/homebrew', 'formula:git'],
      ['/usr/local', 'formula:git'],
    ],
  );
});
