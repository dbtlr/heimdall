// The Agents page's running strip: how its bins of requests read.

import { formatClock } from './time.ts';

// The bins as a sentence for the strip's text alternative: each bin from the
// Session's first, by its start time, and when the Session began when that was
// inside the hour. A bin before it began has no count, so it is left out.
export const recentWords = (
  bins: readonly (number | null)[],
  edges: readonly number[],
  timeZone: string,
): string => {
  const counted = bins.flatMap((requests, index) =>
    requests === null ? [] : [`${formatClock(edges[index] ?? 0, timeZone)} ${String(requests)}`],
  );
  const first = bins.findIndex((requests) => requests !== null);
  const started = first > 0 ? ` Started ${formatClock(edges[first] ?? 0, timeZone)}.` : '';
  return `Requests per 5 minutes: ${counted.join(', ')}.${started}`;
};

// The most requests any shown Session had in one bin, which every strip's bars
// scale to; at least 1, so a quiet hour draws no full bars.
export const recentMost = (sessions: readonly { recentRequests: readonly (number | null)[] }[]) =>
  Math.max(1, ...sessions.flatMap(({ recentRequests }) => recentRequests.map((n) => n ?? 0)));
