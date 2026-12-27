import { Link } from '@tanstack/react-router';

import type { ActivityView, ServicesView } from '../lib/activity-return.ts';

const BACK = 'flex min-h-11 items-center text-base text-primary';

// The way back from a Service or Condition page. Opened from Activity, it
// returns to Activity's range, filters and pin, and the System keeps a link of
// its own; otherwise it is the way back the page gives, `fallback`, which for
// Services carries the filters the page was opened from.
export function EvidenceBack({
  fallback,
  system,
  view,
}: {
  fallback:
    | { label: string; search?: ServicesView | undefined; to: '/services' }
    | { label: string; to: '/maintenance' }
    | { label: string; to: '/systems/$name' };
  system: string;
  view: ActivityView | undefined;
}) {
  if (view === undefined) {
    if (fallback.to === '/services') {
      return (
        <Link className={BACK} search={fallback.search ?? {}} to="/services">
          ‹ {fallback.label}
        </Link>
      );
    }
    if (fallback.to === '/maintenance') {
      return (
        <Link className={BACK} to="/maintenance">
          ‹ {fallback.label}
        </Link>
      );
    }
    return (
      <Link
        activeOptions={{ exact: true }}
        className={BACK}
        params={{ name: system }}
        to="/systems/$name"
      >
        ‹ {fallback.label}
      </Link>
    );
  }
  return (
    <nav aria-label="Back" className="flex flex-wrap items-center gap-x-5">
      <Link className={BACK} search={view} to="/activity">
        ‹ Activity
      </Link>
      <Link
        activeOptions={{ exact: true }}
        className="flex min-h-11 items-center text-sm text-link hover:underline"
        params={{ name: system }}
        to="/systems/$name"
      >
        {system}
      </Link>
    </nav>
  );
}
