// Where a trace on the shared axis has no reading, and why, as far as the
// evidence says. A gap is missing Reports unless the System sleeps and the Hub
// has not heard from it since: only that quiet time, from the last contact up
// to now, is known sleep. Earlier gaps stay missing, even on a laptop.

import type { Gap } from '../server/fleet-overview-types.ts';
import type { Window } from './time.ts';

// The shaded interval is clipped to the axis. Its label needs the actual last contact.
export type AxisBreak = Gap & ({ kind: 'asleep'; since: number } | { kind: 'missing' });

// `gaps` within `window`, split at `asleepSince`, the System's last contact
// when it is asleep now, else undefined; then the sleep from there to the
// window's end. Each break is clipped to the window, in order of time.
export const axisBreaks = (
  gaps: readonly Gap[],
  { asleepSince, window }: { asleepSince: number | undefined; window: Window },
): AxisBreak[] => {
  const until = asleepSince ?? window.to;
  const breaks = gaps.flatMap((gap): AxisBreak[] => {
    const from = Math.max(gap.from, window.from);
    const to = Math.min(gap.to, until, window.to);
    return to > from ? [{ from, kind: 'missing', to }] : [];
  });
  if (asleepSince !== undefined && asleepSince < window.to) {
    breaks.push({
      from: Math.max(asleepSince, window.from),
      kind: 'asleep',
      since: asleepSince,
      to: window.to,
    });
  }
  return breaks;
};
