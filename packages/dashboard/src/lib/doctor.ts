import { DAY_MS, SCALE_GROUPS } from '../server/scale-types.ts';
import type { ScaleRead, ScaleReading, Statistic } from '../server/scale-types.ts';
import { formatClock, formatDateYear, formatSpan } from './time.ts';

export const names: Record<Statistic, string> = {
  abort: 'Aborted passes',
  eligible: 'Eligible Sessions',
  longest_pressure_run: 'Longest pressure run',
  max_requests: 'Maximum requests per Session',
  oldest_wait_ms: 'Oldest wait',
  peak_eligible: 'Peak eligible backlog',
  peak_ms: 'Peak duration',
  pending_ranges: 'Pending ranges',
  requests: 'Requests',
  session_failure: 'Passes with Session failures',
  sessions: 'Sessions',
  set_aside: 'Sessions set aside',
  success: 'Successful passes',
};

export const passSummary = (statistic: Statistic) =>
  SCALE_GROUPS[2].items.some((item) => item === statistic);
export const stamp = (time: number) =>
  `${formatDateYear(time, 'UTC')}, ${formatClock(time, 'UTC')} UTC`;

export const amount = (value: number, statistic: Statistic, lowerBound = false) => {
  if (statistic === 'peak_ms' || statistic === 'oldest_wait_ms') {
    const round = lowerBound ? Math.floor : Math.round;
    if (value < 1000) {
      return `${String(round(value))} ms`;
    }
    if (value < 60000) {
      return `${String(round(value / 100) / 10)} s`;
    }
    return formatSpan(value);
  }
  const n = value.toLocaleString('en-US');
  if (statistic === 'longest_pressure_run') {
    return `${n} ${value === 1 ? 'pass' : 'passes'}`;
  }
  if (statistic === 'peak_eligible') {
    return `${n} ${value === 1 ? 'Session' : 'Sessions'}`;
  }
  return n;
};

export const readingText = (
  row: Pick<ScaleReading, 'statistic' | 'quality' | 'value'> | undefined,
) => {
  if (row?.quality === 'inapplicable') {
    return 'Not applicable';
  }
  if (row?.value == null) {
    return 'Unknown';
  }
  const lowerBound = row.quality === 'lower_bound';
  return (lowerBound ? 'At least ' : '') + amount(row.value, row.statistic, lowerBound);
};

// Passes describe the UTC day they finished. Point samples are taken at
// the following check. Never bridge an absent day with an adjacent value.
export const dailyReadings = (data: ScaleRead, statistic: Statistic) => {
  const rows = new Map(data.history.map((row) => [row.day, row]));
  const shift = passSummary(statistic) ? 0 : DAY_MS;
  return Array.from({ length: 1 + (data.to - data.from) / DAY_MS }, (_, i) => {
    const day = data.from + i * DAY_MS;
    const row = rows.get(day);
    return { row, t: day + shift, value: row?.value ?? null };
  });
};
export type DailyPoint = ReturnType<typeof dailyReadings>[number];
