// The Activity view a Service or Condition page was opened from: its range,
// filters and pin ride in the evidence page's URL beside `from=activity`, so
// Back, a refresh or a shared link returns to the same view.

import { activitySearch } from './activity.ts';

export type ActivityView = ReturnType<typeof activitySearch>;

// An evidence page's search: the Activity view it was opened from, if any.
export type EvidenceSearch = { from?: 'activity' } & Partial<ActivityView>;

// The search an evidence link adds for `view`; filters left unset stay out.
export const evidenceSearch = (view: ActivityView): EvidenceSearch =>
  Object.fromEntries(
    Object.entries({ from: 'activity', ...view }).filter(([, value]) => value !== undefined),
  );

// The Activity view an evidence page's URL names, validated as Activity
// validates its own; undefined when the page was not opened from Activity.
export const activityReturn = (search: Record<string, unknown>): ActivityView | undefined =>
  search.from === 'activity' ? activitySearch(search) : undefined;

// What an evidence page keeps of its URL's Activity view: the validated view
// with `from=activity`, or nothing when it was not opened from Activity.
export const withActivityReturn = (search: Record<string, unknown>): EvidenceSearch => {
  const view = activityReturn(search);
  return view === undefined ? {} : evidenceSearch(view);
};
