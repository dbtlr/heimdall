// A fictional System's six hours for the System chart tests: a CPU peak whose
// high crosses the 90% limit while its mean stays under it, memory near 60%,
// two overlapping Claude Code processes, a Codex one and an unknown Harness,
// missing Reports mid-morning, and known sleep from the last contact on.

import type { Attention } from '../server/attention-types.ts';
import type { ProcessSeries, SystemDetail } from '../server/system-detail-types.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const BUCKET = 5 * MINUTE;
export const GIB = 1024 ** 3;
export const NOW = Date.UTC(2026, 11, 18, 14, 0);
export const FROM = NOW - 6 * HOUR;

// The buckets with Vitals: all but 09:35–09:55 (missing Reports) and the
// time since the last contact at 13:00.
export const MISSING = { from: FROM + 95 * MINUTE, to: FROM + 115 * MINUTE };
export const LAST_SEEN = FROM + 5 * HOUR;
const reported = Array.from({ length: 72 }, (_, index) => FROM + index * BUCKET).filter(
  (t) => (t < MISSING.from || t >= MISSING.to) && t < LAST_SEEN,
);

// The peak's bucket: mean 72%, high 96%, against a 90% limit.
export const PEAK = FROM + 3 * HOUR + 10 * MINUTE;

const process = (
  processId: number,
  harness: string,
  cores: (t: number) => number | null,
): ProcessSeries => ({
  harness,
  pid: 4000 + processId,
  points: reported.map((t) => ({ cores: cores(t), t })),
  processId,
  project: harness === 'other' ? '3 other processes' : `project-${String(processId)}`,
});

export const processes: ProcessSeries[] = [
  process(1, 'claude-code', (t) => (t === PEAK ? 1.5 : 0.4)),
  process(2, 'claude-code', (t) => (t === PEAK ? 0.75 : 0.1)),
  process(3, 'codex', () => 1.25),
  process(4, 'opencode', () => 0.5),
];

export const detail = (more: Partial<SystemDetail> = {}): SystemDetail => ({
  bucketMs: BUCKET,
  changes: [],
  collectorVersion: '0.18.0',
  conditions: [],
  cpu: reported.map((t) =>
    t === PEAK ? { average: 71.6, high: 96.2, low: 55, t } : { average: 30, high: 40, low: 20, t },
  ),
  cpuCores: 8,
  diskTrends: [],
  edges: undefined,
  from: FROM,
  gaps: [
    { from: MISSING.from, to: MISSING.to },
    { from: LAST_SEEN, to: NOW },
  ],
  harnesses: [],
  lastSeenAt: LAST_SEEN,
  latest: {
    cpuBusyPercent: 30,
    disks: [],
    load: [1, 1, 1],
    memoryTotalBytes: 64 * GIB,
    memoryUsedBytes: 38.3 * GIB,
    t: LAST_SEEN - MINUTE,
    uptimeSeconds: 1000,
  },
  limitPercent: { cpu: 90, disk: { alert: 95, note: 80, warning: 90 }, memory: 85 },
  load: reported.map((t) => ({ high: 2, low: 1, t, value: 1.5 })),
  long: undefined,
  memory: reported.map((t) => ({
    highBytes: 40 * GIB,
    lowBytes: 36 * GIB,
    t,
    totalBytes: 64 * GIB,
    usedBytes: 38.4 * GIB,
  })),
  name: 'laptop-1',
  now: NOW,
  paired: true,
  platform: { arch: 'x64', os: 'linux' },
  processes,
  range: '6h',
  sessions: [],
  silencedUntil: undefined,
  sleeps: true,
  status: 'asleep',
  to: NOW,
  ...more,
});

// An open CPU warning on the System, which colors its CPU trace only.
export const cpuWarning: Attention = {
  checkedAt: NOW,
  conditionId: 'c1',
  evidence: 'current',
  firstDetected: PEAK,
  kind: 'high_cpu',
  level: 'warning',
  reason: 'CPU above 90%',
  subject: '',
  system: 'laptop-1',
  unpaired: false,
};
