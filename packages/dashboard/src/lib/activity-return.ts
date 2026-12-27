// The view a Service or Condition page was opened from rides in the evidence
// page's URL beside `from`, so Back, a refresh or a shared link returns to the
// same view: Activity's range, filters and pin beside `from=activity`, the
// Services filters beside `from=services`, or Maintenance, which has no view of
// its own, as `from=maintenance`. `from` decides how the rest reads.

import { activitySearch } from './activity.ts';
import { servicesSearch } from './services.ts';
import type { ServiceFilters } from './services.ts';

export type ActivityView = ReturnType<typeof activitySearch>;

// The Services filters a Service page was opened from, as the Services page's
// own search holds them: a filter left unset is absent.
export type ServicesView = Partial<ReturnType<typeof servicesSearch>>;

// An evidence page's search: the view it was opened from, if any.
export type EvidenceSearch =
  | ({ from?: 'activity' } & Partial<ActivityView>)
  | ({ from: 'services' } & ServicesView)
  | { from: 'maintenance' };

// The search a Service link on Maintenance adds.
export const MAINTENANCE_RETURN = { from: 'maintenance' } as const;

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

// The search a Services row's link adds for `filters`: none while no filter is
// set, since the usual way back already returns to every Service.
export const servicesReturnSearch = (filters: ServiceFilters): EvidenceSearch => {
  const view = servicesSearch(filters);
  return view.status === undefined && view.system === undefined
    ? {}
    : Object.fromEntries(
        Object.entries({ from: 'services', ...view }).filter(([, value]) => value !== undefined),
      );
};

// The Services filters a Service page's URL names, validated as Services
// validates its own; undefined when the page was not opened from Services.
export const servicesReturn = (search: Record<string, unknown>): ServicesView | undefined =>
  search.from === 'services' ? servicesSearch(search) : undefined;

// What an evidence page keeps of its URL's return view, from Activity, Services
// or Maintenance, validated; nothing when it was opened from anywhere else.
export const withEvidenceReturn = (search: Record<string, unknown>): EvidenceSearch => {
  if (search.from === MAINTENANCE_RETURN.from) {
    return MAINTENANCE_RETURN;
  }
  const services = servicesReturn(search);
  return services === undefined
    ? withActivityReturn(search)
    : servicesReturnSearch({ status: services.status ?? [], system: services.system ?? [] });
};
