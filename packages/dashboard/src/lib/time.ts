// Times and positions on the overview's time axis. Every time is epoch
// milliseconds, formatted in the zone the caller names: the viewer's own, known
// only in the browser.

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatter = (timeZone: string, options: Intl.DateTimeFormatOptions) => {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-GB', { ...options, timeZone });
    formatters.set(key, found);
  }
  return found;
};

// The time of day as 24-hour "HH:MM".
export const formatClock = (t: number, timeZone: string): string =>
  formatter(timeZone, { hour: '2-digit', hourCycle: 'h23', minute: '2-digit' }).format(t);

// The time of day as 24-hour "HH:MM:SS".
export const formatClockSeconds = (t: number, timeZone: string): string =>
  formatter(timeZone, {
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    second: '2-digit',
  }).format(t);

// The weekday as "Mon".
export const formatWeekday = (t: number, timeZone: string): string =>
  formatter(timeZone, { weekday: 'short' }).format(t);

type LocalDay = { day: number; month: number; year: number };

const localDay = (t: number, timeZone: string): LocalDay => {
  const parts = formatter(timeZone, { day: 'numeric', month: 'numeric', year: 'numeric' })
    .formatToParts(t)
    .reduce<Record<string, number>>((found, part) => {
      found[part.type] = Number(part.value);
      return found;
    }, {});
  return { day: parts.day ?? 1, month: parts.month ?? 1, year: parts.year ?? 1970 };
};

// How many days since 1970-01-01 the local calendar day of `t` is.
export const localDayNumber = (t: number, timeZone: string): number => {
  const { day, month, year } = localDay(t, timeZone);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
};

// The date as "19 Oct".
export const formatDate = (t: number, timeZone: string): string =>
  formatter(timeZone, { day: 'numeric', month: 'short' }).format(t);

// The date with its year, as "19 Oct 2025".
export const formatDateYear = (t: number, timeZone: string): string =>
  formatter(timeZone, { day: 'numeric', month: 'short', year: 'numeric' }).format(t);

// The month as "Oct", or "Jan 2026" with its year.
export const formatMonth = (t: number, timeZone: string, withYear = false): string =>
  formatter(timeZone, withYear ? { month: 'short', year: 'numeric' } : { month: 'short' }).format(
    t,
  );

// The local calendar year and month (1 to 12) of `t`.
export const localMonth = (t: number, timeZone: string): { month: number; year: number } => {
  const { month, year } = localDay(t, timeZone);
  return { month, year };
};

// A long range's bucket from `start` to `end` as the charts and the inspector
// name it: its local day, "Wed 12 Aug", with the year when `withYear` asks,
// for a day of 23 hours or more, else the day and its clock span, "Wed 12 Aug
// 15:00–18:00".
export const formatBucket = (
  start: number,
  end: number,
  timeZone: string,
  withYear = false,
): string => {
  const day = `${formatWeekday(start, timeZone)} ${(withYear ? formatDateYear : formatDate)(start, timeZone)}`;
  return end - start >= 23 * 3_600_000
    ? day
    : `${day} ${formatClock(start, timeZone)}–${formatClock(end, timeZone)}`;
};

// The weekday and date as "Sunday 19 Oct".
export const formatDayHeading = (t: number, timeZone: string): string =>
  `${formatter(timeZone, { weekday: 'long' }).format(t)} ${formatDate(t, timeZone)}`;

// The local hour (0 to 23) and minute of `t`.
export const localHourMinute = (t: number, timeZone: string): { hour: number; minute: number } => {
  const [hour = '0', minute = '0'] = formatClock(t, timeZone).split(':');
  return { hour: Number(hour), minute: Number(minute) };
};

// The minutes since local midnight that `t` reads as.
const minuteOfDay = (t: number, timeZone: string): number => {
  const { hour, minute } = localHourMinute(t, timeZone);
  return hour * 60 + minute;
};

// The local midnight that starts the day holding `t`. On a day the zone's
// offset changed, stepping back by the local time misses midnight by the
// change, so the guess is corrected by the time it reads as, the nearer way.
export const localMidnight = (t: number, timeZone: string): number => {
  const guess = Math.floor(t / 60_000) * 60_000 - minuteOfDay(t, timeZone) * 60_000;
  const off = minuteOfDay(guess, timeZone);
  return guess - (off > 12 * 60 ? off - 24 * 60 : off) * 60_000;
};

// A time `days` local days away from now: "HH:MM" on the same day, "Mon 14:02"
// within a week, else "Tue 20 Oct 14:02", so a far time never reads as this week.
const formatDaysAway = (t: number, days: number, timeZone: string): string => {
  if (days === 0) {
    return formatClock(t, timeZone);
  }
  const date =
    days < 7 ? '' : ` ${formatter(timeZone, { day: 'numeric', month: 'short' }).format(t)}`;
  return `${formatWeekday(t, timeZone)}${date} ${formatClock(t, timeZone)}`;
};

// A time up to `now`: "HH:MM" on the same local day, "Mon 14:02" within the
// week before, else "Tue 20 Oct 14:02".
export const formatWhen = (t: number, now: number, timeZone: string): string =>
  formatDaysAway(t, localDayNumber(now, timeZone) - localDayNumber(t, timeZone), timeZone);

// "Today 14:02" for a time on the same local day as `now`, else "19 Oct 14:02".
export const formatDated = (t: number, now: number, timeZone: string): string =>
  `${localDayNumber(t, timeZone) === localDayNumber(now, timeZone) ? 'Today' : formatDate(t, timeZone)} ${formatClock(t, timeZone)}`;

// A time that may be weeks before `now`: "HH:MM" on the same local day,
// "Yesterday 14:02" on the day before, else "10 Nov 14:02", so an older time
// never reads as this week's.
export const formatPast = (t: number, now: number, timeZone: string): string => {
  const days = localDayNumber(now, timeZone) - localDayNumber(t, timeZone);
  if (days === 0) {
    return formatClock(t, timeZone);
  }
  return `${days === 1 ? 'Yesterday' : formatDate(t, timeZone)} ${formatClock(t, timeZone)}`;
};

// A Session's last request, or its end, beside its start: the clock alone on
// the start's local day, else dated as `formatPast` dates it, with Today written out, so a
// Session that crosses midnight never reads as ending before it began.
export const formatLastRequest = (
  first: number,
  last: number,
  now: number,
  timeZone: string,
): string => {
  if (localDayNumber(last, timeZone) === localDayNumber(first, timeZone)) {
    return formatClock(last, timeZone);
  }
  return localDayNumber(last, timeZone) === localDayNumber(now, timeZone)
    ? `Today ${formatClock(last, timeZone)}`
    : formatPast(last, now, timeZone);
};

// A time near or after `now`: "HH:MM" on the same local day, "Mon 14:02" on
// another day within a week, else "Tue 20 Oct 14:02".
export const formatAhead = (t: number, now: number, timeZone: string): string =>
  formatDaysAway(t, localDayNumber(t, timeZone) - localDayNumber(now, timeZone), timeZone);

// How a time is written: a clock time, with or without seconds, a weekday, or
// `when`, the clock time or the weekday and clock time relative to `now`,
// dated from a week before, or `ahead`, the same for a time after `now`, dated
// beyond the coming week, or `dated`, Today or the date before the clock time,
// or `date` alone, with its year if `now` is given and falls in another.
export type TimeFormat =
  | { format: 'clock' | 'clockSeconds' | 'weekday' }
  | { format: 'date'; now?: number }
  | { format: 'ahead' | 'dated' | 'when'; now: number };

// `t` written as `spec` says, in `timeZone`.
export const formatTime = (t: number, timeZone: string, spec: TimeFormat): string => {
  switch (spec.format) {
    case 'clock': {
      return formatClock(t, timeZone);
    }
    case 'clockSeconds': {
      return formatClockSeconds(t, timeZone);
    }
    case 'date': {
      const isThisYear =
        spec.now === undefined ||
        localMonth(t, timeZone).year === localMonth(spec.now, timeZone).year;
      return (isThisYear ? formatDate : formatDateYear)(t, timeZone);
    }
    case 'weekday': {
      return formatWeekday(t, timeZone);
    }
    case 'when': {
      return formatWhen(t, spec.now, timeZone);
    }
    case 'ahead': {
      return formatAhead(t, spec.now, timeZone);
    }
    case 'dated': {
      return formatDated(t, spec.now, timeZone);
    }
    default: {
      const _exhaustive: never = spec;
      return _exhaustive;
    }
  }
};

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// "7 h 33 min", or "7 h" when the smaller unit is zero.
const pair = (big: number, bigUnit: string, small: number, smallUnit: string) =>
  small === 0
    ? `${String(big)} ${bigUnit}`
    : `${String(big)} ${bigUnit} ${String(small)} ${smallUnit}`;

// A length of time in its largest two units, the smaller dropped when zero:
// "20 s", "4 min", "7 h 33 min", "1 d 2 h".
export const formatSpan = (ms: number): string => {
  if (ms < MINUTE_MS) {
    return `${String(Math.round(ms / SECOND_MS))} s`;
  }
  if (ms < HOUR_MS) {
    return `${String(Math.floor(ms / MINUTE_MS))} min`;
  }
  if (ms < DAY_MS) {
    return pair(Math.floor(ms / HOUR_MS), 'h', Math.floor((ms % HOUR_MS) / MINUTE_MS), 'min');
  }
  return pair(Math.floor(ms / DAY_MS), 'd', Math.floor((ms % DAY_MS) / HOUR_MS), 'h');
};

// The time left on a silence: "2 h", "1 h 31 min", never below "1 min". Rounds up
// to the minute, as `heimdall-hub silence` lists it, so a silence just set for
// 2 h reads as 2 h. formatSpan then shows two units, so from a day on the
// minutes are dropped.
export const silenceLeft = (now: number, until: number): string =>
  formatSpan(Math.max(1, Math.ceil((until - now) / MINUTE_MS)) * MINUTE_MS);

// A length of time in its largest unit only, rounded down: "20 s", "4 min", "7 h",
// "3 d". For a corner where the two-unit form of formatSpan would not fit.
export const formatSpanShort = (ms: number): string => {
  if (ms < MINUTE_MS) {
    return `${String(Math.max(0, Math.floor(ms / SECOND_MS)))} s`;
  }
  if (ms < HOUR_MS) {
    return `${String(Math.floor(ms / MINUTE_MS))} min`;
  }
  if (ms < DAY_MS) {
    return `${String(Math.floor(ms / HOUR_MS))} h`;
  }
  return `${String(Math.floor(ms / DAY_MS))} d`;
};

// A cost as "$4.05", or "cost unknown" when a request was unpriced.
export const formatCost = (costUsd: number | undefined): string =>
  costUsd === undefined ? 'cost unknown' : `$${costUsd.toFixed(2)}`;

export type Window = { from: number; to: number };

// How far across the window `t` falls, in percent: 0 at `from`, 100 at `to`.
export const xPercent = (t: number, { from, to }: Window): number =>
  ((t - from) / (to - from)) * 100;

// Whether `t` is inside the window, edges included.
export const inWindow = (t: number, { from, to }: Window): boolean => t >= from && t <= to;

// How far a pinned sample may lie outside the window and still be marked at
// its edge: the stored sample nearest a time at the window's end can fall just
// past it.
const PIN_EDGE_MS = 5 * 60_000;

// Where to mark the pinned sample at `t`, in percent of the window, held to its
// edges; undefined when `t` lies further outside than a sample's reach.
export const pinnedX = (t: number, window: Window): number | undefined =>
  t < window.from - PIN_EDGE_MS || t > window.to + PIN_EDGE_MS
    ? undefined
    : Math.min(100, Math.max(0, xPercent(t, window)));

// The left edge and width, in percent of the window, of the span `start` to
// `end` clipped to the window.
export const spanBox = (
  { end, start }: { end: number; start: number },
  window: Window,
): { left: number; width: number } => {
  const left = xPercent(Math.max(start, window.from), window);
  const right = xPercent(Math.min(end, window.to), window);
  return { left, width: Math.max(0, right - left) };
};
