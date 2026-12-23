import { InvalidSettingsSchema, LockedSettingsSchema, StaleVersionSchema } from '@heimdall/schema';
import type { LimitProblem, LockedSetting } from '@heimdall/schema';

import type { Sent } from './operator.ts';

// Why the Hub did not make a change to a Hub setting, or may have. Every area's
// editor keeps its draft with one of these.
export type SettingRefusal<Draft> =
  // Settings that would not hold together, or a value the Hub does not take.
  | { kind: 'invalid'; problems: readonly LimitProblem[] }
  | { kind: 'locked'; locked: readonly LockedSetting[] }
  // The answer was lost, so the change may have been made. `sent` is the draft it
  // was made of.
  | { error: string; kind: 'lost'; sent: Draft }
  | { error: string; kind: 'other' }
  // The preview of a deletion was too old to confirm.
  | { error: string; kind: 'review' }
  // Somebody else stored `version` after the page was read.
  | { kind: 'stale'; version: number };

// What an editor says once the page shows a change whose answer was lost.
export const FOUND = 'The answer was lost, but the Hub has the change.';

// Why the Hub did not make the change that `draft` came to, or may have.
export const refusalOf = <Draft>(
  sent: Exclude<Sent<unknown>, { kind: 'done' }>,
  draft: Draft,
): SettingRefusal<Draft> => {
  if (sent.kind === 'unknown') {
    return { error: sent.error, kind: 'lost', sent: draft };
  }
  const invalid = InvalidSettingsSchema.safeParse(sent.details).data;
  const locked = LockedSettingsSchema.safeParse(sent.details).data;
  const stale = StaleVersionSchema.safeParse(sent.details).data;
  if (sent.code === 'invalid_settings' && invalid !== undefined) {
    return { kind: 'invalid', problems: invalid.problems };
  }
  if (sent.code === 'locked' && locked !== undefined) {
    return { kind: 'locked', locked: locked.locked };
  }
  if (sent.code === 'review_required') {
    return { error: sent.error, kind: 'review' };
  }
  if (sent.code === 'stale_version' && stale !== undefined) {
    return { kind: 'stale', version: stale.storedVersion };
  }
  return { error: sent.error, kind: 'other' };
};
