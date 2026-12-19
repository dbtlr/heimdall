import { Link } from '@tanstack/react-router';

import type { ActivityView } from '../lib/activity-return.ts';

const BACK = 'flex min-h-11 items-center text-base text-primary';

// The way back from a Service or Condition page. Opened from Activity, it
// returns to Activity's range, filters and pin, and the System keeps a link of
// its own; otherwise it is the page's usual way back, `fallback`.
export function EvidenceBack({
  fallback,
  system,
  view,
}: {
  fallback: { label: string; to: '/services' } | { label: string; to: '/systems/$name' };
  system: string;
  view: ActivityView | undefined;
}) {
  if (view === undefined) {
    return fallback.to === '/services' ? (
      <Link className={BACK} to="/services">
        ‹ {fallback.label}
      </Link>
    ) : (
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
