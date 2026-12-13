const units = {
  abort: 'passes',
  eligible: 'sessions',
  longest_pressure_run: 'passes',
  max_requests: 'requests',
  oldest_wait_ms: 'ms',
  peak_eligible: 'sessions',
  peak_ms: 'ms',
  pending_ranges: 'ranges',
  requests: 'requests',
  session_failure: 'passes',
  sessions: 'sessions',
  set_aside: 'sessions',
  success: 'passes',
  trailing: 'passes',
} as const;

export type Statistic = keyof typeof units;
export type Quality = 'complete' | 'lower_bound' | 'unknown' | 'inapplicable';
export type Measurement = { statistic: Statistic; quality: Quality; value: number | null };

type Level = 'unknown' | 'clear' | 'warning' | 'alert';
export type PriorLevel = {
  level: Level | 'unevaluated';
  level_since: Date | null;
  level_observed_at: Date | null;
};

const limits = { alert_limit: 30_000, warning_limit: 10_000 };

const requestLevel = (value: number): Level => {
  if (value >= limits.alert_limit) {
    return 'alert';
  }
  return value >= limits.warning_limit ? 'warning' : 'clear';
};

// A lower bound can establish danger but cannot confirm that a previous
// level still applies. Keep the time of the last decisive evidence.
export const evaluateScale = (
  { statistic, quality, value }: Measurement,
  observedAt: Date,
  previous?: PriorLevel,
) => {
  const unit = units[statistic];
  if (statistic !== 'max_requests') {
    return {
      alert_limit: null,
      changed_from: null,
      level: 'unevaluated' as const,
      level_observed_at: null,
      level_since: null,
      unit,
      warning_limit: null,
    };
  }
  const before = previous && previous.level !== 'unevaluated' ? previous.level : 'unknown';
  const level = value === null ? 'unknown' : requestLevel(value);
  const raises =
    (level === 'alert' && before !== 'alert') ||
    (level === 'warning' && (before === 'unknown' || before === 'clear'));
  if (level === 'unknown' || (quality !== 'complete' && !(quality === 'lower_bound' && raises))) {
    return {
      unit,
      ...limits,
      changed_from: null,
      level: before,
      level_observed_at: previous?.level_observed_at ?? null,
      level_since: previous?.level_since ?? null,
    };
  }
  return {
    unit,
    ...limits,
    changed_from: level === before || (before === 'unknown' && level === 'clear') ? null : before,
    level,
    level_observed_at: observedAt,
    level_since: level === before ? (previous?.level_since ?? observedAt) : observedAt,
  };
};
