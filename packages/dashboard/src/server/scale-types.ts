export const SCALE_GROUPS = [
  { items: ['sessions', 'requests'], name: 'Archive' },
  { items: ['eligible', 'pending_ranges', 'set_aside', 'oldest_wait_ms'], name: 'Refresh queue' },
  {
    items: [
      'longest_pressure_run',
      'peak_ms',
      'peak_eligible',
      'success',
      'session_failure',
      'abort',
    ],
    name: 'Refresh passes',
  },
] as const;

export const STATISTICS = [
  'max_requests',
  ...SCALE_GROUPS.flatMap((group) => group.items),
] as const;
export type Statistic = (typeof STATISTICS)[number];
export const SCALE_DAYS = { '1y': 365, '30d': 30, '7d': 7 };
export type ScaleRange = keyof typeof SCALE_DAYS;
export const DAY_MS = 86_400_000;

export const scaleSearch = ({
  range,
  statistic,
}: {
  range?: unknown;
  statistic?: unknown;
}): { range: ScaleRange; statistic: Statistic } => ({
  range: range === '7d' || range === '1y' ? range : '30d',
  statistic: STATISTICS.find((name) => name === statistic) ?? 'max_requests',
});

export type ScaleLevel = 'alert' | 'warning' | 'clear' | 'unknown' | 'unevaluated';
export type ScaleReading = {
  day: number;
  observedAt: number;
  statistic: Statistic;
  unit: 'ms' | 'requests' | 'sessions' | 'passes' | 'ranges' | null;
  quality: 'complete' | 'lower_bound' | 'unknown' | 'inapplicable';
  value: number | null;
  warningLimit: number | null;
  alertLimit: number | null;
  level: ScaleLevel;
  levelSince: number | null;
  levelObservedAt: number | null;
  changedFrom: Exclude<ScaleLevel, 'unevaluated'> | null;
};

export type ScaleRead = {
  latest: ScaleReading[];
  history: ScaleReading[];
  confirmed: ScaleReading | undefined;
  from: number;
  to: number;
};
