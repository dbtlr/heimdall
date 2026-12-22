import type { SilenceSetter } from '@heimdall/schema';

// A silence holding a System's alert delivery. It changes no status, count, or
// Condition. Times are epoch milliseconds.
export type Silence = {
  // What clearing it names; undefined while the Hub predates silence ids.
  id: string | undefined;
  setAt: number;
  // By the name it has now or had last; `unknown` for a silence older than the
  // Hub's record of setters.
  setBy: SilenceSetter;
  until: number;
};
