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
