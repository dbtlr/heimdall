// What the dashboard's read routes share: their plain-text answers, the
// `unpaired` parameter, and the times their parameters take.

export const UNAVAILABLE = 'The dashboard cannot answer right now; try again later.';

export const plain = (status: number, body: string) =>
  new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' }, status });

// Whether `?unpaired=include`, given any number of times, adds the Systems that
// were unpaired; a 400 for any other value.
export const unpairedParam = (url: URL): boolean | Response => {
  const unpaired = url.searchParams.getAll('unpaired');
  if (unpaired.some((value) => value !== 'include')) {
    return plain(400, 'The only value for unpaired is include: ?unpaired=include.');
  }
  return unpaired.length > 0;
};

export const singleParamError = (name: string) => `Give ${name} once, with a non-empty value.`;

// A route's own parameters, each given at most once and never empty, or a
// 400 naming the first that is not.
export const singleParams = <K extends string>(
  url: URL,
  names: readonly K[],
): Partial<Record<K, string>> | Response => {
  const params: Partial<Record<K, string>> = {};
  for (const name of names) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1 || values.some((value) => value === '')) {
      return plain(400, singleParamError(name));
    }
    if (values[0] !== undefined) {
      params[name] = values[0];
    }
  }
  return params;
};

// A date, `T`, and a time to the minute or second with optional fractions,
// then `Z` or an offset.
const ISO_TIME =
  /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// A parameter's instant, or undefined unless it is an ISO_TIME whose date and
// hour exist: Date.parse alone rolls 2026-02-30 over to March and 24:00 over
// to the next day.
export const instantOf = (value: string): Date | undefined => {
  const match = ISO_TIME.exec(value);
  const at = Date.parse(value);
  if (match === null || !Number.isFinite(at)) {
    return undefined;
  }
  const [year, month, day, hour] = match.slice(1, 5).map(Number);
  if (year === undefined || month === undefined || day === undefined || hour === undefined) {
    return undefined;
  }
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  const exists = calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day && hour < 24;
  return exists ? new Date(at) : undefined;
};

// A time window's bound as written: the whole millisecond it falls in and its
// finer digits, without trailing zeros.
export type Bound = { at: Date; finer: string };

// An ISO_TIME parameter's instant at the precision written, or undefined as
// instantOf answers.
export const boundOf = (value: string): Bound | undefined => {
  if (instantOf(value) === undefined) {
    return undefined;
  }
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  const second = Date.parse(value.replace(/\.\d+/, ''));
  return {
    at: new Date(second + Number(fraction.slice(0, 3).padEnd(3, '0'))),
    finer: fraction.slice(3).replace(/0+$/, ''),
  };
};

// How `to` minus `from` compares with `span` milliseconds, at full precision:
// negative, zero or positive.
export const compareSpan = (from: Bound, to: Bound, span: number): number => {
  const whole = to.at.getTime() - from.at.getTime() - span;
  if (whole !== 0 || to.finer === from.finer) {
    return whole;
  }
  return to.finer > from.finer ? 1 : -1;
};

// The microseconds past `at` of the first microsecond at or after the bound,
// from 0 to 1,000. PostgreSQL times hold microseconds, so `>=` and `<` against
// that instant answer as they would against the bound itself. `>` and `<=` do
// not.
export const microsecondsUp = ({ finer }: Bound): number =>
  Number(finer.slice(0, 3).padEnd(3, '0')) + (finer.length > 3 ? 1 : 0);

// That instant in UTC, with three fractional digits, or six when finer.
export const boundText = (bound: Bound): string => {
  const up = microsecondsUp(bound);
  const iso = new Date(bound.at.getTime() + Math.floor(up / 1000)).toISOString();
  const rest = up % 1000;
  return rest === 0 ? iso : `${iso.slice(0, -1)}${String(rest).padStart(3, '0')}Z`;
};
