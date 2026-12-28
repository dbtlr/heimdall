import { createHash } from 'node:crypto';

import {
  BUNDLED_PRICES,
  migrate,
  refreshSessionInsight,
  report,
  seedParsers,
  storeReport,
  storeToken,
  syncPrices,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { RequestFixture, SubagentFixture, ToolCallFixture } from '@heimdall/hub/testing';
// Fills a scratch Hub database with seven paired Systems and some retired ones, a week
// of Vitals, agent Sessions, the records, runs, checks, and Harness installs a
// provisioner and Collector would report for some of them, and Conditions, so
// the dashboard has a fleet to show during development. It writes through the Hub's own ingest and migration code, so
// the rollups and views are the ones a real Hub keeps. Run it again to reset.
//
//   HEIMDALL_DATABASE_URL=postgres://localhost/heimdall_scratch bun run --cwd packages/dashboard seed
import { filesRecordDigest, updateSourceSubject } from '@heimdall/schema';
import type { SentServiceStop } from '@heimdall/schema';
import { SQL } from 'bun';

import { readFleetGlance } from '../src/server/fleet-overview.ts';
import {
  COLLECTOR_SYSTEMS,
  seedCollectors,
  seedRetired,
  SLEEPING_SYSTEM,
  STALE_SINCE_MS,
  STALE_SYSTEM,
} from './seed-collectors.ts';
import { seedHubSettings } from './seed-hub-settings.ts';
import { seedLaunchTree } from './seed-launch-tree.ts';
import { seedRoleSplit } from './seed-role-split.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SAMPLE_EVERY_MS = 30 * SECOND;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

// The seeded System that is unpaired after it reports, with its history kept.
const UNPAIRED_SYSTEM = 'build-2';

type Profile = {
  // How busy the System is at a time, in percent, before noise.
  cpu: (t: number) => number;
  // `growthGibPerDay` is how much a mount fills a day, ending at `usedFraction`.
  disks: { growthGibPerDay?: number; mount: string; totalGib: number; usedFraction: number }[];
  memoryTotalBytes: number;
  name: string;
  platform: 'darwin' | 'linux';
  // Spans, as milliseconds before the seed's `now`, with no Vitals.
  sleeps: [from: number, to: number][];
  sleepsFlag: boolean;
};

const hourOfDay = (t: number) => (t % DAY) / HOUR;
const isWorkHour = (t: number) => hourOfDay(t) >= 9 && hourOfDay(t) < 18;

// The two sleeps in the last day, and a night's sleep on each of the six days before.
const laptopSleeps = (): [number, number][] => [
  [20 * HOUR, 14 * HOUR],
  [7 * HOUR, 5.5 * HOUR],
  ...Array.from({ length: 6 }, (_, i): [number, number] => [
    (i + 1) * DAY + 12 * HOUR,
    (i + 1) * DAY + 4 * HOUR,
  ]),
];

const PROFILES: Profile[] = [
  {
    // A nightly backup keeps the CPU busy at 02:00 UTC.
    cpu: (t) => (hourOfDay(t) >= 2 && hourOfDay(t) < 2.5 ? 70 : 12),
    disks: [{ mount: '/', totalGib: 500, usedFraction: 0.55 }],
    memoryTotalBytes: 64 * GIB,
    name: 'server-1',
    platform: 'linux',
    sleeps: [],
    sleepsFlag: false,
  },
  {
    cpu: (t) => (isWorkHour(t) ? 38 + 20 * Math.sin(t / (20 * MINUTE)) : 6),
    // Each mount has a different Hub level in the seeded Conditions.
    disks: [
      { growthGibPerDay: 6, mount: '/', totalGib: 500, usedFraction: 0.82 },
      { growthGibPerDay: 20, mount: '/data', totalGib: 3600, usedFraction: 0.72 },
      { mount: '/backup', totalGib: 4000, usedFraction: 0.97 },
    ],
    memoryTotalBytes: 32 * GIB,
    name: 'workstation-1',
    platform: 'linux',
    sleeps: [],
    sleepsFlag: false,
  },
  {
    cpu: (t) => 14 + 10 * Math.sin(t / (45 * MINUTE)),
    disks: [{ mount: '/', totalGib: 500, usedFraction: 0.48 }],
    memoryTotalBytes: 16 * GIB,
    name: 'laptop-1',
    platform: 'darwin',
    sleeps: laptopSleeps(),
    sleepsFlag: true,
  },
  {
    cpu: () => 4,
    disks: [{ growthGibPerDay: 1.5, mount: '/', totalGib: 500, usedFraction: 0.72 }],
    memoryTotalBytes: 4 * GIB,
    name: 'gateway-1',
    platform: 'linux',
    sleeps: [],
    sleepsFlag: false,
  },
  {
    cpu: (t) => 9 + 4 * Math.sin(t / (35 * MINUTE)),
    disks: [{ mount: '/', totalGib: 250, usedFraction: 0.61 }],
    memoryTotalBytes: 8 * GIB,
    name: SLEEPING_SYSTEM,
    platform: 'darwin',
    // Asleep for the last 4 h 48 min, and each night before.
    sleeps: [
      [4.8 * HOUR, 0],
      ...Array.from({ length: 6 }, (_, i): [number, number] => [
        (i + 1) * DAY + 10 * HOUR,
        (i + 1) * DAY + 3 * HOUR,
      ]),
    ],
    sleepsFlag: true,
  },
  {
    cpu: (t) => 30 + 15 * Math.sin(t / (25 * MINUTE)),
    disks: [{ mount: '/', totalGib: 1000, usedFraction: 0.4 }],
    memoryTotalBytes: 16 * GIB,
    name: STALE_SYSTEM,
    platform: 'linux',
    // Quiet since before the Hub's outage: the Hub judged it stale after.
    sleeps: [[STALE_SINCE_MS, 0]],
    sleepsFlag: false,
  },
  {
    cpu: (t) => 18 + 6 * Math.sin(t / (30 * MINUTE)),
    disks: [{ mount: '/', totalGib: 250, usedFraction: 0.52 }],
    memoryTotalBytes: 8 * GIB,
    name: UNPAIRED_SYSTEM,
    platform: 'linux',
    // Sends nothing for the last 9 hours: the seed unpairs it.
    sleeps: [[9 * HOUR, 0]],
    sleepsFlag: false,
  },
];

// A small deterministic generator of numbers from -1 up to 1, so a reseed draws the same fleet.
const noise = (seed: number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 31 - 1;
  };
};

// The sample times of a System over the week up to `now`, less the spans it slept.
const sampleTimes = (profile: Profile, now: number) => {
  const start = Math.ceil((now - 7 * DAY) / SAMPLE_EVERY_MS) * SAMPLE_EVERY_MS;
  const times: number[] = [];
  for (let t = start; t <= now; t += SAMPLE_EVERY_MS) {
    if (!profile.sleeps.some(([from, to]) => t > now - from && t < now - to)) {
      times.push(t);
    }
  }
  return times;
};

// Reports sent this long before now or more carry the `earlier` sections.
const EARLIER_AGO_MS = 6 * HOUR;
// A System's sample times as the day-long batches of one Report each.
const days = (all: number[]) =>
  Array.from({ length: Math.ceil(all.length / (DAY / SAMPLE_EVERY_MS)) }, (_, i) =>
    all.slice(i * (DAY / SAMPLE_EVERY_MS), (i + 1) * (DAY / SAMPLE_EVERY_MS)),
  );

// The Reports of a System's week as batches of samples, a day each, with the
// sections each carries: `earlier` rides the last Report sent `EARLIER_AGO_MS`
// or more before now, so the Hub holds checks or runs that stopped arriving;
// `provisioned` rides the last Report.
const batchesOf = (
  times: number[],
  now: number,
  {
    earlier,
    provisioned,
  }: { earlier: Provisioned | undefined; provisioned: Provisioned | undefined },
) => {
  const split =
    earlier === undefined ? times.length : times.findIndex((t) => t > now - EARLIER_AGO_MS);
  const before = days(times.slice(0, split));
  const after = times.slice(split);
  const sections = (chunks: number[][], last: Provisioned | undefined) =>
    chunks.map((chunk, i) => ({ chunk, sections: i === chunks.length - 1 ? last : undefined }));
  return earlier === undefined
    ? sections(before, provisioned)
    : [...sections(before, earlier), ...sections([after], provisioned)];
};

// Sends the System's week of Reports, a day of samples each, as its Collector would.
// The last Report carries `provisioned`, the sections a Collector sends beside its
// Vitals; `earlier` is the sections of one sent hours before, which later Reports
// do not repeat.
const sendVitals = async (
  sql: SQL,
  profile: Profile,
  now: number,
  sent: { earlier: Provisioned | undefined; provisioned: Provisioned | undefined },
) => {
  const random = noise(profile.name.length * 7919);
  // Its own stream, so the Collector's readings leave the System's as they were.
  // `noise` runs from -1 to 1; this one from 0 to 1.
  const next = noise(profile.name.length * 104_729);
  const own = () => (next() + 1) / 2;
  const times = sampleTimes(profile, now);
  for (const { chunk, sections } of batchesOf(times, now, sent)) {
    const body = report(profile.name, chunk);
    body.collector = { ...body.collector, platform: profile.platform };
    body.sentAt = chunk.at(-1) ?? now;
    for (const sample of body.samples) {
      // Noise, and now and then a burst, so a bucket's low and high spread.
      const burst = random() < 0.05 ? 40 * random() : 0;
      const busy = profile.cpu(sample.t) + 5 * random() + burst;
      sample.cpu = { busyPercent: Math.min(100, Math.max(0.5, busy)) };
      sample.memory = {
        totalBytes: profile.memoryTotalBytes,
        usedBytes: Math.round(profile.memoryTotalBytes * (0.45 + 0.1 * random())),
      };
      sample.disks = profile.disks.map(
        ({ growthGibPerDay = 0, mount, totalGib, usedFraction }) => ({
          mount,
          totalBytes: totalGib * GIB,
          usedBytes: Math.round(
            totalGib * GIB * usedFraction - (growthGibPerDay * GIB * (now - sample.t)) / DAY,
          ),
        }),
      );
      sample.uptimeSeconds = (sample.t - (now - 7 * DAY)) / SECOND;
      // The Collector's own use: a fraction of a percent of all cores with a
      // short spike now and then, and resident memory around 40 MiB.
      const spike = own() < 0.004 ? 2 + 6 * own() : 0;
      sample.collector = {
        cpuPercent: 0.2 + 0.3 * own() + spike,
        rssBytes: Math.round((36 + 8 * own()) * MIB),
      };
    }
    // oxlint-disable-next-line no-await-in-loop -- a week of Reports, in order.
    await storeReport(sql, {
      onWarn: (message) => console.warn(message),
      receivedAt: body.sentAt,
      report: {
        ...body,
        ...sections,
        sleeps: profile.sleepsFlag,
        timeZone: 'UTC',
      },
      token: `seed-token-${profile.name}`,
    });
  }
};

// A Claude Code or Codex Session's request times, one every 7 minutes, within a span.
const requestTimes = (fromSeconds: number, toSeconds: number) =>
  Array.from(
    { length: Math.floor((toSeconds - fromSeconds) / 420) + 1 },
    (_, i) => fromSeconds + i * 420,
  );

const SYSTEM = 'workstation-1';
const hours = (n: number) => n * 3600;

type Report = ReturnType<typeof report>;

// The sections a Collector sends beside Vitals: what its provisioner recorded,
// the runs of its jobs, what it observed against both, and the Harnesses installed.
type Provisioned = Pick<
  Report,
  'checks' | 'harnesses' | 'jobRuns' | 'records' | 'runs' | 'updates'
>;

const PROVENANCE = { by: 'fleet', revision: 'a1b2c3d' };
const HOME = '/home/dev';

const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex');

// A files record whose files each hash to their own path, so the hashes are stable.
const filesRecord = (name: string, paths: string[]) => ({
  files: paths.map((path) => ({ path, sha256: sha256Hex(path) })),
  name,
  provenance: PROVENANCE,
});

// A time as the whole-second UTC text a run carries.
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/u, 'Z');

// `2026-10-06 12:00 UTC`, as the Hub's reasons write a time.
const utcMinute = (ms: number) =>
  `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const supervisorCheck = (service: string, state: string, detail: string, since: number) => ({
  check: 'supervisor',
  detail,
  service,
  since,
  state,
});

// A run that started at `started` (epoch milliseconds) and took `minutes`, or
// until `now` if it is still within that span.
const runOf = (
  {
    exitStatus,
    minutes,
    now,
    started,
  }: Record<'exitStatus' | 'minutes' | 'now' | 'started', number>,
  output: { file: string; sizeBytes: number } | undefined,
) => ({
  exitStatus,
  finished: iso(Math.min(started + minutes * MINUTE, now)),
  ...(output === undefined ? {} : { output }),
  started: iso(started),
});

// The `count` runs of `job` the Collector has not yet handed over, one every
// `every` milliseconds, the last started at `last`, which exits with
// `lastStatus` while the rest succeed.
const jobRunsOf = (
  job: string,
  {
    count,
    every,
    last,
    lastStatus = 0,
    minutes,
    now,
  }: {
    count: number;
    every: number;
    last: number;
    lastStatus?: number;
    minutes: number;
    now: number;
  },
) =>
  Array.from({ length: count }, (_, i) => ({
    job,
    ...runOf(
      {
        exitStatus: i === count - 1 ? lastStatus : 0,
        minutes,
        now,
        started: last - (count - 1 - i) * every,
      },
      undefined,
    ),
  }));

// When the seeded jobs last ran, and what they found, as milliseconds. The
// Conditions and the Reports both read these, so each failing run has its Condition.
const scenarioOf = (now: number) => {
  const borgStarted = Math.floor((now - 1.5 * HOUR) / DAY) * DAY + 1.5 * HOUR;
  const nightlyStarted = Math.floor((now - 2 * HOUR) / DAY) * DAY + 2 * HOUR;
  return {
    borgFinished: Math.min(borgStarted + 12 * MINUTE, now),
    borgStarted,
    dotfilesStarted: Math.floor(now / HOUR) * HOUR,
    driftSince: now - 26 * HOUR,
    // The server's log rotation last succeeded three runs ago, and its next
    // scheduled time, two days after that success, was missed.
    logRotateMissed: Math.floor((now - 2 * DAY) / DAY) * DAY + 3.5 * HOUR,
    nightlyFinished: Math.min(nightlyStarted + 30 * MINUTE, now),
    nightlyStarted,
    ollamaUpSince: now - 8.5 * HOUR,
  };
};
type Scenario = ReturnType<typeof scenarioOf>;

// The identity each manager reports: APT names carry an architecture (one
// built for every architecture and one foreign package among them), Homebrew
// names a formula or cask prefix.
const seededPackageName = (manager: 'apt' | 'homebrew', index: number) => {
  if (manager === 'homebrew') {
    return `${index % 4 === 3 ? 'cask' : 'formula'}:package-${String(index + 1)}`;
  }
  const architecture = ['amd64', 'amd64', 'all', 'amd64', 'i386'][index] ?? 'amd64';
  return `package-${String(index + 1)}:${architecture}`;
};

// A package-manager observation for each source, with `packages` pending of
// which the first `security` are security updates, and whether a reboot is
// required, as a Collector reports them.
const updatesSection = (
  now: number,
  sources: {
    installation?: string;
    manager: 'apt' | 'homebrew';
    packages: number;
    security: number;
  }[],
  rebootRequired: boolean,
): NonNullable<Report['updates']> => ({
  managers: sources.map(({ installation = 'system', manager, packages, security }) => ({
    installation,
    manager,
    observedAt: now - 20 * MINUTE,
    result: {
      kind: 'available',
      metadataAt: now - 2 * HOUR,
      updates: Array.from({ length: packages }, (_, index) => ({
        available: `1.${String(index)}.1`,
        installed: `1.${String(index)}.0`,
        name: seededPackageName(manager, index),
        security: index < security,
      })),
    },
  })),
  reboot: { kind: 'available', observedAt: now - 20 * MINUTE, required: rebootRequired },
});

const WORKSTATION_DOTFILES = [
  '.bashrc',
  '.config/git/ignore',
  '.config/mise/config.toml',
  '.config/nvim/init.lua',
  '.config/starship.toml',
  '.gitconfig',
  '.inputrc',
  '.local/bin/backup-notes',
  '.tmux.conf',
  '.zshrc',
].map((path) => `${HOME}/${path}`);
const DRIFTED_DOTFILE = `${HOME}/.zshrc`;
const UNREADABLE_SYNCTHING_FILE = `${HOME}/.local/state/syncthing/config.xml`;

// Everything the workstation's provisioner recorded and its Collector observed:
// three Services, two jobs with their runs, four files records (one drifted
// path, one unreadable), six applications, and two Harness installs.
const workstationSections = async (now: number, scenario: Scenario) => {
  const dotfiles = filesRecord('dotfiles', WORKSTATION_DOTFILES);
  const sshConfig = filesRecord('ssh-config', [
    `${HOME}/.ssh/config`,
    `${HOME}/.ssh/allowed_signers`,
  ]);
  const userUnits = filesRecord(
    'systemd-user-units',
    ['dotfiles-pull.service', 'dotfiles-pull.timer', 'syncthing.service'].map(
      (unit) => `${HOME}/.config/systemd/user/${unit}`,
    ),
  );
  const syncthingConfig = filesRecord('syncthing-config', [UNREADABLE_SYNCTHING_FILE]);
  const filesRecords = [dotfiles, sshConfig, userUnits, syncthingConfig];

  const application = (name: string, version: string, source: string) => ({
    kind: 'application',
    name,
    record: { name, provenance: PROVENANCE, source, version },
  });
  const sent = [
    application('git', '2.51.0', 'apt'),
    application('neovim', '0.11.4', 'mise'),
    application('node', '24.9.0', 'mise'),
    application('ollama', '0.12.3', 'Docker image ollama/ollama'),
    application('ripgrep', '14.1.1', 'apt'),
    application('syncthing', '1.30.0', 'apt'),
    ...[
      {
        container: 'ollama',
        name: 'ollama',
        port: 11_434,
        provenance: PROVENANCE,
        supervisor: 'docker',
      },
      {
        health: 'http://127.0.0.1:8384/rest/noauth/health',
        name: 'syncthing',
        port: 8384,
        provenance: PROVENANCE,
        supervisor: 'systemd-user',
        unit: 'syncthing.service',
      },
      {
        name: 'heimdall-collector',
        provenance: PROVENANCE,
        supervisor: 'systemd-user',
        unit: 'heimdall-collector.service',
      },
    ].map((record) => ({ kind: 'service', name: record.name, record })),
    ...[
      {
        name: 'dotfiles-pull',
        provenance: PROVENANCE,
        schedule: [{ minute: 0 }],
        scheduler: 'systemd-timer',
        unit: 'dotfiles-pull.timer',
      },
      {
        name: 'borg-home',
        provenance: PROVENANCE,
        schedule: [{ hour: 1, minute: 30 }],
        scheduler: 'systemd-timer',
        unit: 'borg-home.timer',
      },
    ].map((record) => ({ kind: 'job', name: record.name, record })),
    ...filesRecords.map((record) => ({ kind: 'files', name: record.name, record })),
  ];

  const dotfilesRun = runOf(
    { exitStatus: 0, minutes: 0.1, now, started: scenario.dotfilesStarted },
    undefined,
  );
  const borgSucceeded = runOf(
    { exitStatus: 0, minutes: 14, now, started: scenario.borgStarted - DAY },
    { file: 'borg-home-previous.log', sizeBytes: 4096 },
  );
  const borgFailed = runOf(
    { exitStatus: 2, minutes: 12, now, started: scenario.borgStarted },
    { file: 'borg-home-latest.log', sizeBytes: 1800 },
  );

  return {
    checks: {
      fileRecords: await Promise.all(
        filesRecords.map(async (record) => ({
          digest: await filesRecordDigest(record),
          record: record.name,
        })),
      ),
      files: [
        {
          path: DRIFTED_DOTFILE,
          record: 'dotfiles',
          since: scenario.driftSince,
          state: 'drifted',
        },
        {
          path: UNREADABLE_SYNCTHING_FILE,
          record: 'syncthing-config',
          since: now - 3 * DAY,
          state: 'unreadable',
        },
      ],
      services: [
        supervisorCheck('ollama', 'up', 'status running', scenario.ollamaUpSince),
        supervisorCheck('syncthing', 'up', 'ActiveState=active', now - 4 * DAY),
        {
          check: 'health',
          detail: 'HTTP 200',
          service: 'syncthing',
          since: now - 4 * DAY,
          state: 'up',
        },
        supervisorCheck('heimdall-collector', 'up', 'ActiveState=active', now - 6 * DAY),
      ],
    },
    harnesses: {
      installs: [
        { harness: 'claude-code', location: 'native', version: '2.1.14' },
        { harness: 'codex', location: 'npm', version: '0.58.0' },
      ],
    },
    jobRuns: {
      runs: [
        ...jobRunsOf('dotfiles-pull', {
          count: 14,
          every: HOUR,
          last: scenario.dotfilesStarted,
          minutes: 0.1,
          now,
        }),
        ...jobRunsOf('borg-home', {
          count: 8,
          every: DAY,
          last: scenario.borgStarted,
          lastStatus: 2,
          minutes: 12,
          now,
        }),
      ],
    },
    records: { records: sent, unreadable: [] },
    runs: {
      jobs: [
        { job: 'dotfiles-pull', latestRun: dotfilesRun, latestSuccess: dotfilesRun },
        { job: 'borg-home', latestRun: borgFailed, latestSuccess: borgSucceeded },
      ],
      unreadable: [],
    },
    updates: updatesSection(
      now,
      [{ installation: '/opt/homebrew', manager: 'homebrew', packages: 4, security: 0 }],
      false,
    ),
  } satisfies Provisioned;
};

// The server's recorded database container, stopped; its nightly backup, failing;
// its log rotation, overdue; and its config file, changed.
const serverSections = async (now: number, scenario: Scenario) => {
  const appConfig = filesRecord('app-config', ['/etc/app/config.toml', '/etc/app/secrets.env']);
  const succeeded = runOf(
    { exitStatus: 0, minutes: 28, now, started: scenario.nightlyStarted - DAY },
    undefined,
  );
  const failed = runOf(
    { exitStatus: 1, minutes: 30, now, started: scenario.nightlyStarted },
    undefined,
  );
  const devDb = {
    container: 'dev-db',
    name: 'dev-db',
    provenance: PROVENANCE,
    supervisor: 'docker',
  };
  const logRotateSucceeded = runOf(
    { exitStatus: 0, minutes: 2, now, started: scenario.logRotateMissed - DAY },
    undefined,
  );
  const logRotate = {
    name: 'log-rotate',
    provenance: PROVENANCE,
    schedule: [{ hour: 3, minute: 30 }],
    scheduler: 'systemd-timer',
    unit: 'log-rotate.timer',
  };
  // Recorded today, so it has not run yet.
  const prune = {
    name: 'restic-prune',
    provenance: PROVENANCE,
    schedule: [{ hour: 4, minute: 0, weekday: 0 }],
    scheduler: 'systemd-timer',
    unit: 'restic-prune.timer',
  };
  const nightly = {
    name: 'nightly-backup',
    provenance: PROVENANCE,
    schedule: [{ hour: 2, minute: 0 }],
    scheduler: 'systemd-timer',
    unit: 'nightly-backup.timer',
  };

  return {
    checks: {
      fileRecords: [{ digest: await filesRecordDigest(appConfig), record: appConfig.name }],
      files: [
        {
          path: '/etc/app/config.toml',
          record: appConfig.name,
          since: scenario.driftSince,
          state: 'drifted',
        },
      ],
      services: [
        supervisorCheck('dev-db', 'stopped', 'status exited, exit code 137', now - 2 * HOUR),
      ],
    },
    // The nightly backup skipped one night; the log rotation ran until its
    // last success, which the Hub's runs section also holds.
    jobRuns: {
      runs: [
        ...jobRunsOf(nightly.name, {
          count: 10,
          every: DAY,
          last: scenario.nightlyStarted,
          lastStatus: 1,
          minutes: 30,
          now,
        }).filter((_, index) => index !== 5),
        ...jobRunsOf(logRotate.name, {
          count: 6,
          every: DAY,
          last: scenario.logRotateMissed - DAY,
          minutes: 2,
          now,
        }),
      ],
    },
    records: {
      records: [
        { kind: 'service', name: devDb.name, record: devDb },
        { kind: 'job', name: nightly.name, record: nightly },
        { kind: 'job', name: logRotate.name, record: logRotate },
        { kind: 'job', name: prune.name, record: prune },
        { kind: 'files', name: appConfig.name, record: appConfig },
      ],
      unreadable: [],
    },
    runs: {
      jobs: [
        { job: nightly.name, latestRun: failed, latestSuccess: succeeded },
        { job: logRotate.name, latestRun: logRotateSucceeded, latestSuccess: logRotateSucceeded },
      ],
      unreadable: [],
    },
    updates: updatesSection(now, [{ manager: 'apt', packages: 12, security: 3 }], true),
  } satisfies Provisioned;
};

// The laptop's checks, sent hours before its last Report and not repeated: they
// found its recorded Syncthing agent stopped, which no later check confirms.
const laptopEarlierSections = (now: number): Provisioned => ({
  checks: {
    fileRecords: [],
    files: [],
    services: [supervisorCheck('syncthing', 'stopped', 'last exit status 1', now - 7 * HOUR)],
  },
  records: {
    records: [
      {
        kind: 'service',
        name: 'syncthing',
        record: {
          label: 'com.syncthing.agent',
          name: 'syncthing',
          provenance: PROVENANCE,
          supervisor: 'launchd',
        },
      },
    ],
    unreadable: [],
  },
});

// The sections each System's last Report carries, by System name.
const provisionedBySystem = async (now: number) => {
  const scenario = scenarioOf(now);
  return new Map<string, Provisioned>([
    [SYSTEM, await workstationSections(now, scenario)],
    ['server-1', await serverSections(now, scenario)],
    // A Collector that looked for Harnesses and found none, unlike laptop-1's,
    // which never says.
    [
      'gateway-1',
      {
        harnesses: { installs: [] },
        updates: updatesSection(now, [{ manager: 'apt', packages: 9, security: 2 }], true),
      },
    ],
    // A System whose Collector checked and found every package current.
    [
      'laptop-1',
      {
        updates: updatesSection(
          now,
          [{ installation: '/opt/homebrew', manager: 'homebrew', packages: 0, security: 0 }],
          false,
        ),
      },
    ],
    [
      UNPAIRED_SYSTEM,
      { harnesses: { installs: [{ harness: 'codex', location: 'npm', version: '0.57.0' }] } },
    ],
  ]);
};

// The workstation's Harness processes and Sessions in the last day: some
// Sessions the Hub links to one process, one it cannot tell between two, and
// one no process the Collector saw ran. Times are seconds before `now`.
const seedSessions = async (sql: SQL, now: number) => {
  const { addProcess, addSession } = timeline(now);
  const claude = { harness: 'claude-code', model: 'claude-sonnet-5-5', system: SYSTEM };
  const codex = { harness: 'codex', model: 'gpt-5.1-codex', system: SYSTEM };
  const tokens = { inputTokens: 40_000, outputTokens: 2500 };
  const api = '/home/dev/projects/api';
  const web = '/home/dev/projects/web';
  const infra = '/home/dev/projects/infra';
  const docs = '/home/dev/projects/docs';

  await addProcess(sql, {
    cpuCores: 1.2,
    cwd: api,
    end: -hours(7),
    harness: 'claude-code',
    pid: 4101,
    readings: 'both',
    rssBytes: Math.round(2.4 * GIB),
    start: -hours(10),
    system: SYSTEM,
  });
  await addSession(sql, {
    ...claude,
    ...tokens,
    firstCwd: api,
    gitBranch: 'feat/fleet-lanes',
    id: 'api-lanes',
    lastCwd: api,
    requests: requestTimes(-hours(9.8), -hours(7.2)),
  });

  await addProcess(sql, {
    cpuCores: 0.6,
    cwd: web,
    end: -hours(3.5),
    harness: 'claude-code',
    pid: 4102,
    readings: 'both',
    rssBytes: Math.round(1.1 * GIB),
    start: -hours(5),
    system: SYSTEM,
  });
  await addSession(sql, {
    ...claude,
    ...tokens,
    firstCwd: web,
    gitBranch: 'main',
    id: 'web-polish',
    lastCwd: web,
    requests: requestTimes(-hours(4.9), -hours(3.6)),
  });

  await addProcess(sql, {
    cpuCores: 0.9,
    cwd: infra,
    end: -hours(4),
    harness: 'codex',
    pid: 4201,
    readings: 'both',
    rssBytes: Math.round(1.6 * GIB),
    start: -hours(6),
    system: SYSTEM,
  });
  await addSession(sql, {
    ...codex,
    ...tokens,
    firstCwd: infra,
    gitBranch: 'ops/backups',
    id: 'infra-backups',
    lastCwd: infra,
    requests: requestTimes(-hours(5.9), -hours(4.1)),
  });

  // Two Claude Code processes in one directory at once: the Hub cannot say which ran the Session.
  await addProcess(sql, {
    cpuCores: 0.3,
    cwd: docs,
    end: -hours(1),
    harness: 'claude-code',
    pid: 4103,
    readings: 'both',
    rssBytes: Math.round(0.8 * GIB),
    start: -hours(2),
    system: SYSTEM,
  });
  await addProcess(sql, {
    cpuCores: 0.2,
    cwd: docs,
    end: -hours(1),
    harness: 'claude-code',
    pid: 4104,
    readings: 'both',
    rssBytes: Math.round(0.5 * GIB),
    start: -hours(2),
    system: SYSTEM,
  });
  await addSession(sql, {
    ...claude,
    ...tokens,
    firstCwd: docs,
    gitBranch: 'docs/glossary',
    id: 'docs-glossary',
    lastCwd: docs,
    requests: requestTimes(-hours(1.9), -hours(1.1)),
  });

  // A Codex run the Collector never saw a process for.
  await addSession(sql, {
    ...codex,
    ...tokens,
    firstCwd: '/home/dev/scratch',
    gitBranch: 'spike/queue',
    id: 'scratch-spike',
    lastCwd: '/home/dev/scratch',
    requests: requestTimes(-hours(12), -hours(11)),
  });
};

// Sessions still running when the seed ends, so Home lists them for the next
// 5 minutes: two Claude Code Sessions on server-1, and a Codex and a Claude
// Code Session on the workstation. Then a Session on each of the 7 days
// before, over the same hours of the day, so Home's bars and what is usually
// spent by now have a week to draw on. Times are seconds before `now`.
const seedRecentSessions = async (sql: SQL, now: number) => {
  const { addSession } = timeline(now);
  const running = [
    {
      branch: 'feat/tags',
      harness: 'claude-code',
      id: 'notes-tags',
      model: 'claude-opus-5-5',
      project: 'notes-app',
      start: -hours(2.2),
      system: 'server-1',
    },
    {
      branch: 'chore/release',
      harness: 'claude-code',
      id: 'cli-release',
      model: 'claude-sonnet-5-5',
      project: 'cli-tool',
      start: -hours(0.7),
      system: 'server-1',
    },
    {
      branch: 'ops/alerts',
      harness: 'codex',
      id: 'infra-alerts',
      model: 'gpt-5.1-codex',
      project: 'infra',
      start: -hours(0.3),
      system: SYSTEM,
    },
    {
      branch: 'main',
      harness: 'claude-code',
      id: 'web-copy',
      model: 'claude-sonnet-5-5',
      project: 'web',
      start: -hours(1.1),
      system: SYSTEM,
    },
  ];
  for (const [index, session] of running.entries()) {
    const cwd = `${HOME}/projects/${session.project}`;
    // oxlint-disable-next-line no-await-in-loop -- four fixture Sessions.
    await addSession(sql, {
      firstCwd: cwd,
      gitBranch: session.branch,
      harness: session.harness,
      id: session.id,
      inputTokens: 60_000,
      lastCwd: cwd,
      model: session.model,
      outputTokens: 3000,
      requests: [...requestTimes(session.start, -120), -20 - 15 * index],
      system: session.system,
    });
  }
  const busy = [1.4, 2.1, 1.7, 0.6, 2.3, 2, 1];
  for (const [index, spread] of busy.entries()) {
    const day = -hours(24 * (index + 1));
    const cwd = `${HOME}/projects/api`;
    // oxlint-disable-next-line no-await-in-loop -- seven fixture Sessions.
    await addSession(sql, {
      firstCwd: cwd,
      gitBranch: 'feat/rate-limits',
      id: `api-day-${String(index + 1)}`,
      inputTokens: 90_000,
      lastCwd: cwd,
      model: 'claude-sonnet-5-5',
      outputTokens: 4000,
      requests: requestTimes(day - hours(4 * spread), day - hours(0.5)),
      system: SYSTEM,
    });
  }
};

// One long Session shaped like real agent work, for the Session page: a main
// conversation on Opus with subagents on Sonnet, one with a subagent of its
// own; a workflow run; skills, tool calls, and slash commands; a /compact that
// shrinks the context; waits on the person and an interrupted response; and a
// process link that is linked, then ambiguous, then linked to a new process
// after the first exits. Times are seconds before `now`.
const seedWorkSession = async (sql: SQL, now: number) => {
  const { addProcess, addSession } = timeline(now);
  const random = noise(4099);
  const between = (low: number, high: number) => low + ((random() + 1) / 2) * (high - low);
  const cwd = `${HOME}/src/heimdall`;
  const start = -hours(3.4);
  const minute = (m: number) => start + m * 60;
  const opus = 'claude-opus-5-5';
  const sonnet = 'claude-sonnet-5-5';
  const tools: [string, string?][] = [
    ['Read'],
    ['Read'],
    ['Read'],
    ['Bash'],
    ['Bash'],
    ['Grep'],
    ['Edit'],
    ['Glob'],
    ['Write'],
    ['TodoWrite'],
    ['codegraph_explore', 'codegraph'],
  ];
  const process = { harness: 'claude-code', readings: 'both', system: SYSTEM } as const;

  await addProcess(sql, {
    ...process,
    cpuCores: 0.8,
    cwd,
    end: minute(66),
    pid: 48_211,
    rssBytes: Math.round(1.8 * GIB),
    start: minute(-1),
  });
  // A second process in the same directory while the first still runs.
  await addProcess(sql, {
    ...process,
    cpuCores: 0.3,
    cwd,
    end: minute(70),
    pid: 49_002,
    rssBytes: Math.round(0.6 * GIB),
    start: minute(40),
  });
  await addProcess(sql, {
    ...process,
    cpuCores: 0.6,
    cwd,
    end: minute(140),
    pid: 50_122,
    rssBytes: Math.round(1.4 * GIB),
    start: minute(82),
  });

  // The main conversation: a request every 15 to 90 seconds, but for two waits
  // on the person and the gap after the first process exits. Its context
  // grows with each request until /compact.
  const waits = [
    [45.5, 49],
    [124, 128.5],
  ];
  const gaps = [...waits, [66, 82.6]];
  const compactAt = 82.67;
  const main: RequestFixture[] = [];
  let context = 26_000;
  let compacted = false;
  for (let m = 0.2; m < 132; m += between(0.25, 1.5)) {
    const gap = gaps.find(([from = 0, to = 0]) => m > from && m < to);
    if (gap !== undefined) {
      m = gap[1] ?? m;
    }
    if (!compacted && m > compactAt) {
      context = 52_000;
      compacted = true;
    }
    context += between(300, 2500);
    const inputTokens = Math.round(between(100, 2500));
    const cacheWriteTokens = Math.round(between(300, 3000));
    main.push({
      at: minute(m),
      cacheReadTokens: Math.round(context) - inputTokens - cacheWriteTokens,
      cacheWriteTokens,
      inputTokens,
      model: opus,
      outputTokens: Math.round(between(150, 6000)),
      ...(m >= 14 && m < 82 && { skill: 'tdd' }),
      ...(m >= 94 && { skill: 'code-review' }),
      stopReason: random() > 0.94 ? null : 'tool_use',
    });
  }
  // The request before each wait finished its turn.
  for (const [from = 0] of waits) {
    const before = main.findLast((request) => request.at < minute(from));
    if (before !== undefined) {
      before.stopReason = 'end_turn';
    }
  }

  // A subagent's requests, evenly over its span with some jitter.
  const agent = (model: string, from: number, to: number, count: number) =>
    Array.from({ length: count }, (_, i): RequestFixture => {
      const inputTokens = Math.round(between(200, 3000));
      return {
        at: minute(from + ((to - from) * (i + 0.5 + between(-0.3, 0.3))) / count),
        cacheReadTokens: Math.round(10_000 + i * between(500, 2500)),
        cacheWriteTokens: Math.round(between(200, 2500)),
        inputTokens,
        model,
        outputTokens: Math.round(between(100, 2500)),
        stopReason: i === count - 1 ? 'end_turn' : 'tool_use',
      };
    });
  const subagents: (SubagentFixture & { requests: RequestFixture[] })[] = [
    { agentId: 'explore-1', agentType: 'Explore', requests: agent(sonnet, 4, 9, 20) },
    { agentId: 'explore-2', agentType: 'Explore', requests: agent(sonnet, 4.2, 11, 21) },
    { agentId: 'general-1', agentType: 'general-purpose', requests: agent(sonnet, 32, 61, 65) },
    {
      agentId: 'explore-3',
      agentType: 'Explore',
      depth: 2,
      parentAgentId: 'general-1',
      requests: agent(sonnet, 38, 42, 17),
    },
    ...[
      { count: 41, id: 'review-1', model: opus, phase: 'Review', span: [95, 109] },
      { count: 26, id: 'review-2', model: opus, phase: 'Review', span: [95.2, 106] },
      { count: 16, id: 'verify-1', model: sonnet, phase: 'Verify', span: [110, 117] },
    ].map(({ count, id, model, phase, span: [from = 0, to = 0] }) => ({
      agentId: id,
      agentType: 'general-purpose',
      requests: agent(model, from, to, count),
      workflowPhase: phase,
      workflowRun: 'wf-7c1e2a',
    })),
  ];

  // One to three tool calls in each request that called tools.
  const callsOf = (requests: RequestFixture[], agentId?: string): ToolCallFixture[] =>
    requests.flatMap((request, requestIndex) =>
      request.stopReason === 'tool_use'
        ? Array.from({ length: Math.round(between(1, 3)) }, (_, i) => {
            const [name = 'Read', mcpServer] =
              tools[Math.floor(((random() + 1) / 2) * tools.length)] ?? [];
            return {
              ...(agentId !== undefined && { agentId }),
              at: request.at + i,
              ...(mcpServer !== undefined && { mcpServer }),
              name,
              requestIndex,
            };
          })
        : [],
    );

  await addSession(sql, {
    firstCwd: cwd,
    gitBranch: 'hmd-82-system-detail',
    harness: 'claude-code',
    harnessVersion: '2.1.40',
    id: '7f3c9a2e-5d41-4b8e-9c07-2a6f1e3b8d90',
    lastCwd: cwd,
    model: opus,
    requests: main,
    subagents,
    system: SYSTEM,
    toolCalls: [
      ...callsOf(main),
      ...subagents.flatMap((subagent) => callsOf(subagent.requests, subagent.agentId)),
      { at: minute(compactAt), kind: 'command', name: 'compact' },
      { at: minute(94.3), kind: 'command', name: 'code-review' },
    ],
  });
};

// How the Hub's reason names a run that failed, up to its exit status.
const failedRun = (started: number) => `The run started ${iso(started)} exited with status`;

// The Conditions the Hub would hold for the seeded records and runs, with the
// reasons it writes, and a few cleared ones spread over the week so a Timeline
// has entries. Times are seconds before `now`.
const seedConditions = async (sql: SQL, now: number) => {
  const { addCondition } = timeline(now);
  const scenario = scenarioOf(now);
  const secondsFromNow = (ms: number) => (ms - now) / SECOND;
  const conditions: Parameters<typeof addCondition>[1][] = [];

  conditions.push({
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -hours(1),
    reason: `The Service stopped once at ${new Date(now - HOUR).toISOString().slice(0, 16).replace('T', ' ')} UTC. It last stopped cleanly.`,
    subject: 'ollama',
    system: SYSTEM,
  });
  conditions.push({
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -hours(20),
    reason: `The Service stopped 3 times, first at ${utcMinute(now - 20 * HOUR)} and last at ${utcMinute(now - 4 * MINUTE)}. It last failed (exit-code, exit status 1), with 1 automatic restart in total.`,
    subject: 'syncthing',
    system: SYSTEM,
  });
  conditions.push({
    kind: 'job_failing',
    raisedAt: secondsFromNow(scenario.borgFinished),
    reason: `${failedRun(scenario.borgStarted)} 2.`,
    subject: 'borg-home',
    system: SYSTEM,
  });
  conditions.push({
    kind: 'drift',
    raisedAt: secondsFromNow(scenario.driftSince + 5 * MINUTE),
    reason: 'Changed: its content no longer matches the hash recorded in dotfiles.',
    subject: DRIFTED_DOTFILE,
    system: SYSTEM,
  });
  conditions.push({
    clearedAt: -hours(8.5),
    kind: 'service_down',
    raisedAt: -hours(9),
    reason: 'Stopped: status exited, exit code 137.',
    subject: 'ollama',
    system: SYSTEM,
  });
  // The killed syncthing stop of 9 days ago, as its checks saw it.
  conditions.push({
    clearedAt: -(9 * DAY - 3 * MINUTE) / SECOND,
    kind: 'service_down',
    raisedAt: -(9 * DAY - MINUTE) / SECOND,
    reason: 'Stopped: ActiveState=failed.',
    subject: 'syncthing',
    system: SYSTEM,
  });
  conditions.push({
    backfilled: true,
    clearedAt: -(4.8 * DAY) / SECOND,
    kind: 'low_disk',
    raisedAt: -(5 * DAY) / SECOND,
    reason: '45.0 GiB free of 500.0 GiB (9.0%).',
    subject: '/',
    system: SYSTEM,
  });
  const overdueScheduled = Math.floor((now - 3.2 * DAY) / HOUR) * HOUR;
  conditions.push({
    clearedAt: secondsFromNow(overdueScheduled + HOUR + 20 * MINUTE),
    kind: 'job_overdue',
    raisedAt: secondsFromNow(overdueScheduled + HOUR),
    reason: `Scheduled for ${utcMinute(overdueScheduled)}; no successful run since.`,
    subject: 'dotfiles-pull',
    system: SYSTEM,
  });
  const staleRaised = now - 2.4 * DAY;
  conditions.push({
    clearedAt: secondsFromNow(staleRaised + 25 * MINUTE),
    kind: 'system_stale',
    raisedAt: secondsFromNow(staleRaised),
    reason: `Not heard from since ${utcMinute(staleRaised - 11 * MINUTE)}, more than 10 minutes ago.`,
    system: SYSTEM,
  });

  conditions.push({
    kind: 'job_failing',
    raisedAt: secondsFromNow(scenario.nightlyFinished),
    reason: `${failedRun(scenario.nightlyStarted)} 1.`,
    subject: 'nightly-backup',
    system: 'server-1',
  });
  conditions.push({
    kind: 'drift',
    raisedAt: secondsFromNow(scenario.driftSince + 5 * MINUTE),
    reason: 'Changed: its content no longer matches the hash recorded in app-config.',
    subject: '/etc/app/config.toml',
    system: 'server-1',
  });
  conditions.push({
    kind: 'service_down',
    raisedAt: -hours(1.9),
    reason: 'Stopped: status exited, exit code 137.',
    subject: 'dev-db',
    system: 'server-1',
  });
  conditions.push({
    kind: 'job_overdue',
    raisedAt: secondsFromNow(scenario.logRotateMissed + HOUR),
    reason: `Scheduled for ${utcMinute(scenario.logRotateMissed)}; no successful run since.`,
    subject: 'log-rotate',
    system: 'server-1',
  });
  // The laptop's one Condition rests on checks that arrived 7 hours ago.
  conditions.push({
    kind: 'service_down',
    raisedAt: -hours(7),
    reason: 'Stopped: last exit status 1.',
    subject: 'syncthing',
    system: 'laptop-1',
  });
  conditions.push({
    kind: 'low_disk',
    level: 'note',
    raisedAt: -hours(5),
    reason: '/ is 72% used',
    subject: '/',
    system: 'gateway-1',
  });
  conditions.push({
    kind: 'low_disk',
    level: 'note',
    raisedAt: -hours(3),
    reason: '/backup is 72% used',
    subject: '/backup',
    system: SYSTEM,
    transitions: [
      { at: -hours(2), level: 'warning', reason: '/backup is 82% used' },
      { at: -hours(1), level: 'alert', reason: '120.0 GiB free of 4000.0 GiB (3.0%).' },
    ],
  });
  conditions.push({
    kind: 'low_disk',
    level: 'warning',
    raisedAt: -hours(2.5),
    reason: '/ is 82% used',
    subject: '/',
    system: SYSTEM,
  });
  conditions.push({
    kind: 'low_disk',
    level: 'note',
    raisedAt: -hours(1.5),
    reason: '/data is 72% used',
    subject: '/data',
    system: SYSTEM,
  });
  // Routine maintenance: notes that wait for the Maintenance card, and one
  // Pending update the Hub raised to a warning, which stays with the open
  // Conditions.
  conditions.push({
    kind: 'pending_update',
    level: 'note',
    raisedAt: -hours(30),
    reason: '12 APT packages are pending, 3 of them security updates.',
    subject: updateSourceSubject({ installation: 'system', manager: 'apt' }),
    system: 'server-1',
  });
  conditions.push({
    kind: 'pending_update',
    level: 'warning',
    raisedAt: -(9 * DAY) / SECOND,
    reason: '4 Homebrew packages are pending; Homebrew metadata is over 7 days old.',
    subject: updateSourceSubject({ installation: '/opt/homebrew', manager: 'homebrew' }),
    system: SYSTEM,
  });
  conditions.push({
    kind: 'pending_update',
    level: 'note',
    raisedAt: -hours(50),
    reason: '9 APT packages are pending, 2 of them security updates.',
    subject: updateSourceSubject({ installation: 'system', manager: 'apt' }),
    system: 'gateway-1',
  });
  conditions.push({
    kind: 'reboot_required',
    level: 'note',
    raisedAt: -(6 * DAY) / SECOND,
    reason: 'A reboot is required.',
    system: 'server-1',
  });
  conditions.push({
    kind: 'reboot_required',
    level: 'note',
    raisedAt: -(2 * DAY) / SECOND,
    reason: 'A reboot is required.',
    system: 'gateway-1',
  });
  // The unpaired System keeps the Conditions it left open, and its history.
  conditions.push({
    clearedAt: -(3 * DAY) / SECOND,
    kind: 'low_disk',
    raisedAt: -(4 * DAY) / SECOND,
    reason: '20.0 GiB free of 250.0 GiB (8.0%).',
    subject: '/',
    system: UNPAIRED_SYSTEM,
  });
  conditions.push({
    kind: 'job_overdue',
    raisedAt: -hours(30),
    reason: `Scheduled for ${utcMinute(Math.floor((now - 30 * HOUR) / HOUR) * HOUR)}; no successful run since.`,
    subject: 'nightly-image',
    system: UNPAIRED_SYSTEM,
  });
  // History for Activity: Drift that cleared, a disk that filled and emptied, and
  // caddy going down, stopping, alerting, and recovering within one minute.
  conditions.push({
    clearedAt: -hours(40),
    kind: 'drift',
    raisedAt: -hours(50),
    reason: 'The file no longer matches the hash its provisioner recorded.',
    subject: '/etc/caddy/Caddyfile',
    system: 'laptop-1',
  });
  conditions.push({
    clearedAt: -hours(70),
    kind: 'low_disk',
    level: 'warning',
    raisedAt: -hours(90),
    reason: 'Disk / is 91% full.',
    subject: '/',
    system: 'gateway-1',
  });
  conditions.push({
    clearedAt: -hours(26) + 130,
    kind: 'service_down',
    raisedAt: -hours(26),
    reason: 'Exited with status 1 and restarted 3 times.',
    subject: 'caddy',
    system: 'server-1',
  });
  // Oldest raised first, the order a Hub receives them, which orders their transitions.
  for (const condition of conditions.toSorted((a, b) => a.raisedAt - b.raisedAt)) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of rows, in order.
    await addCondition(sql, condition);
  }
  const downAt = now - 26 * HOUR;
  await sql`
    INSERT INTO service_stops (system, service, stopped_at, started_at, ongoing, restarts, result, exit_status, sent_at, received_at)
    VALUES ('server-1', 'caddy', ${new Date(downAt - 20 * SECOND)}, ${new Date(downAt + 2 * MINUTE)}, false, 3, 'exit-code', 1,
            ${new Date(downAt + 2 * MINUTE)}, ${new Date(downAt + 2 * MINUTE)})
  `;
  await sql`
    INSERT INTO deliveries (system, kind, subject, alert_since, pushed_at, closed_at, recovered_at)
    VALUES ('server-1', 'service_down', 'caddy', ${new Date(downAt)}, ${new Date(downAt + MINUTE)},
            ${new Date(downAt + 130 * SECOND)}, ${new Date(downAt + 130 * SECOND)})
  `;
};

// A stop of syncthing that began at `stoppedAt` and lasted `downMs`.
const syncthingStop = (
  stoppedAt: number,
  downMs: number,
  over: Partial<SentServiceStop> = {},
): SentServiceStop => ({
  exitStatus: 0,
  ongoing: false,
  restarts: 0,
  result: 'success',
  service: 'syncthing',
  startedAt: stoppedAt + downMs,
  stoppedAt,
  ...over,
});

// Service stops of the workstation's syncthing, each Report sent and received as
// its Collector would: a killed one that arrived hours late, a restart storm that
// failed, a clean stop and one whose result systemd forgot, and one that ran again
// after one automatic restart minutes ago.
const seedServiceStops = async (sql: SQL, now: number) => {
  const base = report(SYSTEM, []);
  const workstation = PROFILES.find((profile) => profile.name === SYSTEM);
  if (workstation === undefined) {
    throw new Error(`No profile for ${SYSTEM}.`);
  }
  const send = (sentAt: number, delayMs: number, stops: Omit<SentServiceStop, 'service'>[]) =>
    storeReport(sql, {
      onWarn: (message) => console.warn(message),
      receivedAt: sentAt + delayMs,
      report: {
        ...base,
        // report() names darwin; keep the platform the workstation's Vitals set.
        collector: { ...base.collector, platform: workstation.platform },
        sentAt,
        serviceStops: { stops: stops.map((stop) => ({ ...stop, service: 'syncthing' })) },
      },
      token: `seed-token-${SYSTEM}`,
    });
  await send(now - 9 * DAY + 3 * MINUTE, 6 * HOUR, [
    syncthingStop(now - 9 * DAY, 3 * MINUTE, { exitStatus: 9, result: 'signal' }),
  ]);
  await send(now - 2 * DAY + 45 * MINUTE, 2 * SECOND, [
    syncthingStop(now - 2 * DAY, 44 * MINUTE, { exitStatus: 1, restarts: 12, result: 'exit-code' }),
  ]);
  await send(now - 19 * HOUR, 2 * SECOND, [
    syncthingStop(now - 20 * HOUR, SECOND, { exitStatus: null, result: null }),
    syncthingStop(now - 19 * HOUR - 5 * MINUTE, 2 * SECOND),
  ]);
  await send(now - 3 * MINUTE, 2 * SECOND, [
    syncthingStop(now - 4 * MINUTE, 30 * SECOND, {
      exitStatus: 1,
      restarts: 1,
      result: 'exit-code',
    }),
  ]);
};

// The Collector's own release rolled out to every paired System awake 2.5
// hours ago, each restarting it once; and the versions of two of the
// workstation's Services, each with a newer upstream release found days ago,
// so the Maintenance card has Services with an update.
const seedVersions = async (sql: SQL, now: number) => {
  const rollout = now - 2.5 * HOUR;
  const systems = ['server-1', 'gateway-1', SYSTEM];
  await sql`
    DELETE FROM service_versions
    WHERE service IN ('heimdall-collector', 'ollama') OR (system = ${SYSTEM} AND service = 'syncthing')
  `;
  await sql`
    INSERT INTO upstream_checks (upstream, releases, checked_at, succeeded_at, next_check_at) VALUES
      ('github:example/collector', '{"":"0.10.2"}', ${new Date(now - HOUR)}, ${new Date(now - HOUR)}, ${new Date(now + 5 * HOUR)}),
      ('github:example/ollama', '{"":"0.6.0"}', ${new Date(now - HOUR)}, ${new Date(now - HOUR)}, ${new Date(now + 5 * HOUR)})
  `;
  await sql`
    INSERT INTO upstream_releases (upstream, version, first_found_at) VALUES
      ('github:example/collector', '0.10.2', ${new Date(now - 40 * MINUTE)}),
      ('github:example/ollama', '0.6.0', ${new Date(now - 12 * DAY)})
  `;
  for (const [index, system] of systems.entries()) {
    const at = rollout + index * MINUTE;
    // oxlint-disable-next-line no-await-in-loop -- three Systems.
    await sql`
      INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
        (${system}, 'heimdall-collector', '0.10.0', 'github:example/collector', ${new Date(now - 6 * DAY)}),
        (${system}, 'heimdall-collector', '0.10.1', 'github:example/collector', ${new Date(at)})
    `;
    // oxlint-disable-next-line no-await-in-loop -- three Systems.
    await sql`
      INSERT INTO service_stops (system, service, stopped_at, started_at, ongoing, restarts, result, exit_status, sent_at, received_at)
      VALUES (${system}, 'heimdall-collector', ${new Date(at - 20 * SECOND)}, ${new Date(at)}, false, 0, 'success', 0,
              ${new Date(at + MINUTE)}, ${new Date(at + MINUTE)})
    `;
  }
  await sql`
    INSERT INTO service_versions (system, service, version, upstream, first_seen_at) VALUES
      (${SYSTEM}, 'ollama', '0.5.1', 'github:example/ollama', ${new Date(now - 20 * DAY)}),
      (${SYSTEM}, 'syncthing', '1.29.0', null, ${new Date(now - 20 * DAY)}),
      (${SYSTEM}, 'syncthing', '1.29.2', null, ${new Date(now - 5 * HOUR)})
  `;
};

// The tables the seed empties before it writes. The cascade also empties the tables
// that refer to these. It does not reach every table the seed writes: the rows of
// `hub_settings`, `hub_settings_areas`, `fetched_model_prices` and
// `fetched_price_applies`, among others, survive a second seed.
const TABLES = [
  'systems',
  'paired_systems',
  'pairing_codes',
  'change_records',
  'kept_repositories',
  'transcript_generations',
  'projected_sessions',
  'projected_subagents',
  'projected_requests',
  'projected_tool_calls',
  'current_parsers',
  'model_prices',
  'upstream_checks',
];

// The seed replaces what a scratch database holds, so before it creates or
// empties anything it refuses a database that holds tables but is no Hub's,
// and a Hub's database with a System it did not seed.
const refuseUnlessScratch = async (sql: SQL) => {
  const [schema]: { hub: boolean; tables: number }[] = await sql`
    SELECT count(*)::int AS tables, to_regclass('public.systems') IS NOT NULL AS hub
    FROM pg_tables WHERE schemaname = 'public'
  `;
  const { hub = false, tables = 0 } = schema ?? {};
  if (tables > 0 && !hub) {
    throw new Error('Refusing to seed a database that holds tables but no Hub schema.');
  }
  if (!hub) {
    return;
  }
  const seeded = new Set([...PROFILES.map(({ name }) => name), ...COLLECTOR_SYSTEMS]);
  const rows: { name: string }[] = await sql`SELECT name FROM systems`;
  const others = rows.map(({ name }) => name).filter((name) => !seeded.has(name));
  if (others.length > 0) {
    throw new Error(`Refusing to reset a database that holds other Systems: ${others.join(', ')}.`);
  }
};

const seed = async (url: URL) => {
  console.warn(
    `This replaces the Heimdall data in database "${url.pathname.slice(1)}" on ${url.host}. Use a scratch database, never a real Hub's.`,
  );
  const sql = new SQL(url.href);
  try {
    await fill(sql);
  } finally {
    await sql.close();
  }
};

const fill = async (sql: SQL) => {
  const now = Date.now();
  await refuseUnlessScratch(sql);
  await migrate(sql);
  await sql.unsafe(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  // Before any Session, so a Hub run on this database keeps them listed.
  await seedParsers(sql);
  await syncPrices(sql, { bundled: BUNDLED_PRICES, configured: [] });
  // What a Hub records when it starts: its settings and their sources, and
  // the Condition limits with what each level set.
  await seedHubSettings(sql, now);
  for (const { name } of PROFILES) {
    // oxlint-disable-next-line no-await-in-loop -- seven Systems.
    await storeToken(sql, { pairedAt: now - 8 * DAY, system: name, token: `seed-token-${name}` });
  }
  const provisioned = await provisionedBySystem(now);
  // Sections some Systems sent hours before their last Report, so the evidence
  // behind their Conditions is old.
  const earlier = new Map([['laptop-1', laptopEarlierSections(now)]]);
  await Promise.all(
    PROFILES.map((profile) =>
      sendVitals(sql, profile, now, {
        earlier: earlier.get(profile.name),
        provisioned: provisioned.get(profile.name),
      }),
    ),
  );
  await seedServiceStops(sql, now);
  await seedVersions(sql, now);
  await seedConditions(sql, now);
  await seedSessions(sql, now);
  await seedWorkSession(sql, now);
  await seedRecentSessions(sql, now);
  // A local model that no price list has.
  await timeline(now).addSession(sql, {
    harness: 'codex',
    id: 'local-model',
    model: 'local-coder-30b',
    requests: [-7200, -7100, -7000],
    system: SYSTEM,
  });
  await seedRoleSplit(sql, now);
  await seedLaunchTree(sql, now);
  await unpair(sql, UNPAIRED_SYSTEM, now);
  await seedRetired(sql, now, UNPAIRED_SYSTEM);
  await seedCollectors(sql, now);
  // Stores the seeded Sessions' stretches and totals, as a running Hub would.
  await refreshSessionInsight(sql, { budgetMs: Number.POSITIVE_INFINITY });
  const overview = await readFleetGlance(sql, { now, unpaired: true });
  for (const lane of [...overview.lanes, ...overview.unpairedLanes]) {
    console.log(`${lane.name}: ${lane.status}`);
  }
  const confirmed = overview.attention.filter(({ evidence }) => evidence === 'current');
  console.log(
    `${confirmed.length} confirmed and ${overview.attention.length - confirmed.length} unconfirmed items need you.`,
  );
};

const configured = process.env.HEIMDALL_DATABASE_URL;
if (configured === undefined || configured === '') {
  console.error('Set HEIMDALL_DATABASE_URL to a scratch PostgreSQL database for the seed to fill.');
  process.exit(1);
}
await seed(new URL(configured));
