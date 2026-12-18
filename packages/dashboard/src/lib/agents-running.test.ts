import { expect, test } from 'bun:test';

import { recentWords } from './agents-running.ts';

const MIN = 60_000;
const at = (minutes: number) => Date.UTC(2026, 9, 6, 11, 5) + minutes * MIN;

test("a running Session's bins read aloud from its first, leaving out those before it began", () => {
  const edges = [...Array.from({ length: 12 }, (_, index) => at(index * 5)), at(62)];
  const bins = [null, null, null, null, null, null, null, null, null, 1, 0, 4];
  expect(recentWords(bins, edges, 'UTC')).toBe(
    'Requests per 5 minutes: 11:50 1, 11:55 0, 12:00 4. Started 11:50.',
  );
});
