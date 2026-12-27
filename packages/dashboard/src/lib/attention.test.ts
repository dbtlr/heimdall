import { describe, expect, test } from 'bun:test';

import type { ConditionLevel } from '@heimdall/schema';

import type { Attention, AttentionFacts } from '../server/attention-types.ts';
import {
  anchorOf,
  attentionMark,
  evidenceWords,
  isConfirmed,
  isMaintenanceNote,
  laneSummary,
  nextSteps,
  rankAttention,
  subjectText,
  withoutNotesShownElsewhere,
} from './attention.ts';

const NOW = Date.UTC(2026, 9, 6, 16, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const DRIFT: AttentionFacts = {
  kind: 'drift',
  othersMatching: 0,
  reason: 'The file differs from its record.',
  record: 'dotfiles',
  sha256: '3f9a7c0d11aa22bb33cc44dd55ee66ff77889900aabbccddeeff00112233c21e',
  state: 'drifted',
};

type AttentionCommon = Pick<
  Attention,
  'checkedAt' | 'evidence' | 'firstDetected' | 'subject' | 'system' | 'unpaired'
>;
type AttentionOverrides = Partial<AttentionCommon> & { level?: ConditionLevel };

function attention<F extends AttentionFacts>(
  facts: F,
  over?: AttentionOverrides,
): Extract<Attention, { kind: F['kind'] }>;
function attention(facts: AttentionFacts, over: AttentionOverrides = {}): Attention {
  const { level, ...overrides } = over;
  const common: AttentionCommon = {
    checkedAt: NOW - MINUTE,
    evidence: 'current',
    firstDetected: NOW - HOUR,
    subject: '',
    system: 'laptop-1',
    unpaired: false,
    ...overrides,
  };
  if (facts.kind === 'checks_missing' || facts.kind === 'file_unreadable') {
    return { ...common, ...facts };
  }
  return {
    ...common,
    ...facts,
    conditionId: 'condition-1',
    level: level ?? (facts.kind === 'drift' || facts.kind === 'job_overdue' ? 'warning' : 'alert'),
  };
}

const drift = (over: Partial<Extract<AttentionFacts, { kind: 'drift' }>> = {}, subject = '/f') =>
  attention({ ...DRIFT, ...over }, { subject });

const service = (
  supervisor: string,
  target: string | undefined,
  health?: string,
  checks = [
    { check: 'supervisor', detail: 'inactive (dead)', since: NOW - HOUR, state: 'stopped' },
  ],
) =>
  attention(
    {
      checks,
      kind: 'service_down',
      reason: 'Stopped.',
      service: { health, supervisor, target },
    },
    { subject: 'caddy' },
  );

const failing = (scheduler: string, target: string) =>
  attention(
    {
      job: { scheduler, target },
      kind: 'job_failing',
      latestRun: { exitStatus: 3, finished: NOW - HOUR + MINUTE, started: NOW - HOUR },
      reason: 'backup exited with status 3.',
    },
    { subject: 'backup' },
  );

const lowDisk = (level: ConditionLevel = 'alert') =>
  attention(
    { disk: undefined, kind: 'low_disk', reason: '9.0 GiB free of 100.0 GiB (9.0%).' },
    { level, subject: '/' },
  );

const unreadable = (over: AttentionOverrides = {}) =>
  attention(
    { kind: 'file_unreadable', record: 'dotfiles', sha256: 'a71c000000000000000009d4' },
    { evidence: 'unknown', subject: '/etc/sudoers.d/fleet', ...over },
  );

const missing = (set: 'checks' | 'runs') =>
  attention({ kind: 'checks_missing', set }, { checkedAt: NOW - 3 * HOUR, evidence: 'old' });

describe('marks and confirmation', () => {
  test('a failing job whose run the Hub no longer holds does not read as one without a run', () => {
    const lost = attention(
      { job: undefined, kind: 'job_failing', latestRun: undefined, reason: 'Exited with 1.' },
      { subject: 'backup' },
    );
    expect(evidenceWords(lost, NOW)).toMatchObject({
      observed: ['The latest run is unavailable.'],
      observedShort: ['Run unavailable'],
    });
  });

  test('attentionMark uses stored level regardless of evidence; dashboard-only items are unknown', () => {
    const alert = lowDisk('alert');
    expect(attentionMark(alert)).toBe('alert');
    expect(attentionMark({ ...alert, evidence: 'old' })).toBe('alert');
    expect(attentionMark({ ...alert, evidence: 'unknown' })).toBe('alert');
    expect(attentionMark(lowDisk('note'))).toBe('note');
    expect(attentionMark(drift())).toBe('warning');
    expect(attentionMark(unreadable())).toBe('unknown');
    expect(attentionMark(missing('runs'))).toBe('unknown');
  });

  test('only current Hub Conditions are confirmed; dashboard-only kinds are never confirmed', () => {
    expect(isConfirmed(drift())).toBe(true);
    expect(isConfirmed(attention(DRIFT, { evidence: 'old' }))).toBe(false);
    expect(isConfirmed(attention(DRIFT, { evidence: 'unknown' }))).toBe(false);
    expect(isConfirmed(unreadable())).toBe(false);
    expect(isConfirmed(missing('checks'))).toBe(false);
  });
});

describe('anchorOf', () => {
  test('slugifies kind and subject while keeping distinct paths apart', () => {
    expect(anchorOf(drift({}, '/home/someone/.zshrc'))).toBe('drift-home-someone-.zshrc');
    expect(anchorOf(drift({}, '//Etc/Sudoers.d//Fleet_X//'))).toBe('drift-Etc-Sudoers.d-Fleet_X');
    expect(anchorOf(drift({}, '/etc/foo.conf'))).not.toBe(anchorOf(drift({}, '/etc/foo-conf')));
    expect(anchorOf(drift({}, '/A'))).not.toBe(anchorOf(drift({}, '/a')));
    expect(anchorOf(drift({}, '/etc/app/config.toml'))).not.toBe(
      anchorOf(drift({}, '/etc-app/config.toml')),
    );
  });

  test('handles empty subjects and separates dashboard-only anchors', () => {
    expect(
      anchorOf(
        attention({ kind: 'system_stale', lastSeenAt: undefined, reason: 'x', sleeps: false }),
      ),
    ).toBe('system-stale');
    expect(anchorOf(drift({}, '//'))).toBe('drift');
    expect(anchorOf(missing('checks'))).toBe('checks-missing-checks');
    expect(anchorOf(missing('runs'))).toBe('checks-missing-runs');
    expect(anchorOf(unreadable())).toBe('file-unreadable-etc-sudoers.d-fleet');
  });
});

describe('rankAttention', () => {
  test('ranks confirmed by level then newest, separates unconfirmed with Hub Conditions first, and does not mutate input', () => {
    const oldDrift = attention(DRIFT, { firstDetected: 1, subject: 'a' });
    const newDrift = attention(DRIFT, { firstDetected: 2, subject: 'b' });
    const down = { ...service('systemd', 'caddy.service'), firstDetected: NOW };
    const failingJob = failing('launchd', 'x');
    const oldDown = attention(
      { checks: [], kind: 'service_down', reason: 'x', service: undefined },
      { evidence: 'old', firstDetected: 1 },
    );
    const newerUnreadable = unreadable({ firstDetected: 2 });
    const input = [oldDrift, failingJob, newerUnreadable, newDrift, down, oldDown];
    const copy = [...input];

    const { confirmed, unconfirmed } = rankAttention(input);

    expect(confirmed).toEqual([down, failingJob, newDrift, oldDrift]);
    expect(unconfirmed).toEqual([oldDown, newerUnreadable]);
    expect(input).toEqual(copy);
  });

  test('puts items on unpaired Systems last in both confirmed and unconfirmed groups', () => {
    const gone = attention(DRIFT, { firstDetected: NOW, unpaired: true });
    const paired = attention(DRIFT, { firstDetected: 1 });
    const goneDown = attention(
      { checks: [], kind: 'service_down', reason: 'x', service: undefined },
      { unpaired: true },
    );
    const oldGone = attention(DRIFT, { evidence: 'old', unpaired: true });
    const oldPaired = attention(DRIFT, { evidence: 'old', firstDetected: 0 });

    const { confirmed, unconfirmed } = rankAttention([goneDown, gone, paired, oldGone, oldPaired]);

    expect(confirmed).toEqual([paired, goneDown, gone]);
    expect(unconfirmed).toEqual([oldPaired, oldGone]);
  });
});

describe('laneSummary', () => {
  test('leads with the worst actionable Condition even with old evidence, counts more/unconfirmed, and leaves notes healthy', () => {
    const alert = lowDisk('alert');
    const oldAlert = { ...alert, evidence: 'old' as const };
    const warning = lowDisk('warning');
    const note = lowDisk('note');

    expect(laneSummary([oldAlert, warning, note])).toEqual({
      lead: oldAlert,
      more: 1,
      unconfirmed: 1,
    });
    expect(laneSummary([note])).toEqual({ lead: undefined, more: 0, unconfirmed: 0 });
  });

  test('summarizes mixed confirmed and dashboard-only items, and empty/unconfirmed lists', () => {
    const down = service('systemd', 'caddy.service');
    expect(laneSummary([drift(), down, drift({}, '/g'), unreadable(), missing('runs')])).toEqual({
      lead: down,
      more: 2,
      unconfirmed: 2,
    });
    expect(laneSummary([unreadable()])).toEqual({ lead: undefined, more: 0, unconfirmed: 1 });
    expect(laneSummary([])).toEqual({ lead: undefined, more: 0, unconfirmed: 0 });
  });
});

describe('filtering and subjects', () => {
  test('subjectText formats structured subjects, missing sets, and whole-System Conditions', () => {
    expect(subjectText(drift({}, '/etc/x'))).toBe('/etc/x');
    expect(subjectText(missing('checks'))).toBe('Service and file checks');
    expect(subjectText(missing('runs'))).toBe('Job runs');
    expect(subjectText(attention({ kind: 'reports_rejected', reason: 'x' }))).toBe('');
    expect(
      subjectText(
        attention(
          { kind: 'hot_process', reason: 'hot' },
          { level: 'note', subject: JSON.stringify(['boot-1', 42, '123', 'compiler']) },
        ),
      ),
    ).toBe('compiler (PID 42)');
    expect(
      subjectText(attention({ kind: 'clock_skew', reason: 'ahead' }, { subject: 'hub' })),
    ).toBe("Hub's clock");
  });

  test('withoutNotesShownElsewhere excludes paired maintenance and service_restarted notes while keeping alerts, warnings, uncertain evidence, and other notes', () => {
    const restarted = attention(
      { kind: 'service_restarted', reason: 'Stopped once', service: undefined },
      { level: 'note' },
    );
    const pendingNote = attention(
      { kind: 'pending_update', reason: '3 packages' },
      { level: 'note' },
    );
    const rebootNote = attention({ kind: 'reboot_required', reason: 'Reboot' }, { level: 'note' });
    const pendingWarn = attention(
      { kind: 'pending_update', reason: '3 packages' },
      { level: 'warning' },
    );
    const diskNote = lowDisk('note');
    const down = service('systemd', 'caddy.service');
    const uncertain = missing('checks');

    expect(isMaintenanceNote(pendingNote)).toBe(true);
    expect(isMaintenanceNote(rebootNote)).toBe(true);
    expect(isMaintenanceNote(pendingWarn)).toBe(false);
    expect(isMaintenanceNote(diskNote)).toBe(false);
    expect(
      withoutNotesShownElsewhere([
        restarted,
        pendingNote,
        rebootNote,
        pendingWarn,
        diskNote,
        down,
        uncertain,
      ]),
    ).toEqual([pendingWarn, diskNote, down, uncertain]);
  });

  test('notes on unpaired Systems stay in open Conditions and are not maintenance notes', () => {
    const unpairedReboot = attention(
      { kind: 'reboot_required', reason: 'Reboot' },
      { level: 'note', unpaired: true },
    );
    const unpairedRestart = attention(
      { kind: 'service_restarted', reason: 'Stopped once', service: undefined },
      { level: 'note', unpaired: true },
    );

    expect(isMaintenanceNote(unpairedReboot)).toBe(false);
    expect(withoutNotesShownElsewhere([unpairedReboot, unpairedRestart])).toEqual([
      unpairedReboot,
      unpairedRestart,
    ]);
  });

  test('nextSteps safely shell-quotes untrusted service names, URLs, mounts, and paths', () => {
    expect(nextSteps(service('systemd', 'odd $(unit).service')).steps[0]?.commands).toEqual([
      "journalctl -u 'odd $(unit).service' -n 50",
      "sudo systemctl start 'odd $(unit).service'",
    ]);
    expect(
      nextSteps(
        service('systemd-user', 'caddy.service', 'http://127.0.0.1:2019/health?a=1&b=2', [
          { check: 'supervisor', detail: '', since: NOW - HOUR, state: 'up' },
          { check: 'health', detail: 'status 502', since: NOW - HOUR, state: 'unhealthy' },
        ]),
      ).steps[0]?.commands[0],
    ).toBe("curl -i 'http://127.0.0.1:2019/health?a=1&b=2'");
    expect(
      nextSteps(
        attention(
          { disk: undefined, kind: 'low_disk', reason: 'x' },
          { subject: '/Volumes/My Disk' },
        ),
      ).steps[0]?.commands,
    ).toEqual(["df -h '/Volumes/My Disk'"]);
    expect(
      nextSteps(
        attention(
          { kind: 'pending_update', reason: '3 packages' },
          { subject: JSON.stringify(['homebrew', "/Users/o'neil/brew"]) },
        ),
      ).steps[0]?.commands,
    ).toEqual([String.raw`'/Users/o'\''neil/brew/bin/brew' upgrade`]);
  });
});
