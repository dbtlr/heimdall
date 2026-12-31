import type { AnyRouter } from '@tanstack/react-router';

import { isLoadRunning } from './refresh.ts';

const LOOK_EVERY_MS = 20;

// Reads the page again, and answers once it shows what came of that, or that it failed.
// The router's `invalidate` answers while a page that already has data is still being read,
// so this waits for that read, or for one that took it over. The router can wait by itself,
// with `sync`, but then it scrolls back to where the page was when the read began.
export const rereadPage = async (router: AnyRouter): Promise<void> => {
  await router.invalidate();
  while (isLoadRunning(router.state)) {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, LOOK_EVERY_MS);
    // oxlint-disable-next-line no-await-in-loop -- one look after the other.
    await promise;
  }
};
