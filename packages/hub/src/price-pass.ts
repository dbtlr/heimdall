import type { SQL } from 'bun';

import { dailyFetch, updateFetchedPrices } from './fetched-prices.ts';
import type { AppliedPrices } from './fetched-prices.ts';
import type { PassSchedule } from './hub-status.ts';
import type { Fetch } from './outbound-http.ts';
import type { PriceSettings } from './price-settings.ts';
import type { RunningSettingsOf } from './stored-settings.ts';

// `serve`'s price pass. `look` runs every few seconds and acts on the price settings
// in use: it runs the pass once an interval, and at once when they change. So a new
// list is fetched without waiting out the day the last one was fetched in, and a model
// whose override was removed takes the price that the list has for it. While fetching is
// off, the pass is recorded as off and never runs.
export const pricePass = ({
  fetch,
  now,
  onApplied,
  running,
  schedule,
  signal,
  sql,
  status,
}: {
  fetch: Fetch;
  now: () => number;
  // Told what a fetch added and skipped.
  onApplied: (applied: AppliedPrices) => Promise<void>;
  running: Pick<RunningSettingsOf<PriceSettings>, 'inForce'>;
  schedule: PassSchedule;
  signal: AbortSignal;
  sql: SQL;
  status: {
    pass: (name: 'prices', task: () => Promise<unknown>) => Promise<void>;
    reset: (name: 'prices', schedule: PassSchedule) => Promise<void>;
  };
}) => {
  // The settings the latest run was for, and when it finished. Each version that the
  // Hub takes up is an object of its own.
  let last: { finishedAt: number; settings: PriceSettings | undefined } | undefined;
  const fetchDaily = dailyFetch({ now });

  return {
    look: async (): Promise<void> => {
      const inForce = running.inForce();
      const settings = 'value' in inForce ? inForce.value : undefined;
      const source = settings?.source;
      const wasOff = last?.settings?.source.kind === 'off';
      const elapsed = last === undefined ? undefined : now() - last.finishedAt;
      const isDue =
        elapsed === undefined ||
        last?.settings !== settings ||
        elapsed < 0 ||
        elapsed >= schedule.intervalMs;
      if (!isDue) {
        return;
      }
      if (source?.kind === 'off') {
        if (!wasOff) {
          await status.reset('prices', { ...schedule, off: true });
        }
        last = { finishedAt: now(), settings };
        return;
      }
      if (wasOff) {
        await status.reset('prices', schedule);
      }
      try {
        await status.pass('prices', async () => {
          if (source === undefined) {
            throw new Error(
              `The prices are not loaded. ${'why' in inForce ? inForce.why : ''}`.trim(),
            );
          }
          await fetchDaily(settings, async () => {
            const applied = await updateFetchedPrices({ fetch, signal, source: source.url, sql });
            await onApplied(applied);
            return applied.sourceChanged !== true;
          });
        });
      } finally {
        last = { finishedAt: now(), settings };
      }
    },
  };
};
