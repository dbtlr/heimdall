import type { RetentionWindows } from '@heimdall/schema';
import type { SQL } from 'bun';

import { pruneApprovals, pruneJobRuns, pruneServiceStops, pruneVitals } from './retention.ts';
import type { RunningSettingsOf } from './stored-settings.ts';

// `serve`'s prune: everything the Hub deletes because of its age. A run that is out of
// time is followed by the next at once, each recorded as a pass of its own, so that a
// large backlog never waits an hour.
export const prunePass = ({
  budgetMs,
  now,
  retention,
  signal,
  sql,
  status,
}: {
  // How long one run goes on deleting Vitals, unless it is the usual time.
  budgetMs?: number;
  now: () => number;
  retention: Pick<RunningSettingsOf<RetentionWindows>, 'current' | 'inForce' | 'refresh'>;
  signal: AbortSignal;
  sql: SQL;
  status: { pass: (name: 'prune', task: () => Promise<unknown>) => Promise<void> };
}) => {
  // Vitals come last and only with windows in force, so that a Hub without any still
  // prunes the rest before it says why.
  const pruneAll = async (at: number): Promise<boolean> => {
    await pruneServiceStops(sql, at);
    await pruneJobRuns(sql, at);
    await pruneApprovals(sql, at);
    // So no run deletes by windows older than the ones stored.
    const isNewest = await retention.refresh();
    const windows = retention.inForce();
    if ('why' in windows) {
      throw new Error(`No Vitals were pruned. The Hub has no retention windows: ${windows.why}`);
    }
    if (!isNewest) {
      throw new Error(
        'No Vitals were pruned. The Hub could not load the newest stored retention windows.',
      );
    }
    const { finished } = await pruneVitals(sql, {
      ...(budgetMs !== undefined && { budgetMs }),
      now: at,
      signal,
      windows: retention.current,
    });
    return finished;
  };
  const runOnce = async () => {
    let isFinished = false;
    await status.pass('prune', async () => {
      isFinished = await pruneAll(now());
    });
    return isFinished;
  };
  return {
    run: async (): Promise<void> => {
      let isFinished = await runOnce();
      while (!isFinished && !signal.aborted) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another.
        isFinished = await runOnce();
      }
    },
  };
};
