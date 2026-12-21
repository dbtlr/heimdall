import { Link } from '@tanstack/react-router';

import { RANGE_LABELS } from '../lib/range.ts';
import { cn } from '../lib/utils.ts';
import { isLongRange, RANGES } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

// The two kinds of range, each its own segment: up to 7 d the charts and the
// inspector read 5-minute samples; 30 d and 1 y read rollups, and the
// inspector a bucket.
const GROUPS = [
  { label: '5-minute samples', ranges: RANGES.filter((range) => !isLongRange(range)) },
  { label: 'rollups', ranges: RANGES.filter((range) => isLongRange(range)) },
];

// The links that pick how far back the page looks. The range lives in the URL,
// so a link to a range shares it. A rule and, from 1024 px, a name keep the
// sampled ranges apart from the rollups; `named={false}` keeps only the rule,
// for a picker in a narrow card.
export function RangePicker({
  current,
  daily = false,
  named = true,
}: {
  current: Range;
  daily?: boolean;
  named?: boolean;
}) {
  const groups = daily ? [{ label: '', ranges: ['7d', '30d', '1y'] as const }] : GROUPS;
  const dailyLabels: Partial<Record<Range, string>> = {
    '1y': '1 year',
    '30d': '30 days',
    '7d': '7 days',
  };
  return (
    <ViewLinks className={daily ? 'w-full sm:w-auto' : 'ml-auto'} label="Range">
      {groups.map((group, index) => (
        <div
          className={cn('flex items-center', daily && 'w-full', index > 0 && 'ml-1 border-l pl-1')}
          key={group.label}
        >
          {named && group.label && (
            <span className="hidden px-1.5 text-xs text-muted-foreground lg:inline">
              {group.label}
            </span>
          )}
          {group.ranges.map((range) => (
            <Link
              {...viewLink(range === current, cn(daily && 'flex-1'))}
              key={range}
              resetScroll={false}
              search={(previous) => ({ ...previous, range })}
              to="."
            >
              <ViewLinkLabel>{daily ? dailyLabels[range] : RANGE_LABELS[range]}</ViewLinkLabel>
            </Link>
          ))}
        </div>
      ))}
    </ViewLinks>
  );
}
