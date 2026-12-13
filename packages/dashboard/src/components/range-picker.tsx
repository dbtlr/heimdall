import { Link } from '@tanstack/react-router';

import { RANGE_LABELS } from '../lib/range.ts';
import { cn } from '../lib/utils.ts';
import { isLongRange, RANGES } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';

// The two kinds of range, each its own segment: up to 7 d the charts and the
// inspector read 5-minute samples; 30 d and 1 y read rollups, and the
// inspector a bucket.
const GROUPS = [
  { label: '5-minute samples', ranges: RANGES.filter((range) => !isLongRange(range)) },
  { label: 'rollups', ranges: RANGES.filter((range) => isLongRange(range)) },
];

// The segmented control that picks how far back the page looks. The range
// lives in the URL, so a link to a range shares it. From 1024 px up each
// segment is named.
export function RangePicker({ current, daily = false }: { current: Range; daily?: boolean }) {
  const groups = daily ? [{ label: '', ranges: ['7d', '30d', '1y'] as const }] : GROUPS;
  const dailyLabels: Partial<Record<Range, string>> = {
    '1y': '1 year',
    '30d': '30 days',
    '7d': '7 days',
  };
  return (
    <nav
      aria-label="Range"
      className={cn('flex items-center gap-2 text-[13px]', daily ? 'w-full sm:w-auto' : 'ml-auto')}
    >
      {groups.map((group) => (
        <div className={cn('flex items-center gap-2', daily && 'w-full')} key={group.label}>
          {group.label && (
            <span className="hidden text-[11px] text-dim lg:inline">{group.label}</span>
          )}
          <div className={cn('inline-flex overflow-hidden rounded-md border', daily && 'w-full')}>
            {group.ranges.map((range) => (
              <Link
                aria-current={range === current ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center px-[11px] py-1 text-muted-foreground',
                  range === current && 'bg-secondary text-foreground',
                  daily && 'flex-1 justify-center whitespace-nowrap sm:px-4',
                  daily && range === current && 'font-semibold shadow-[inset_0_-2px_var(--select)]',
                )}
                key={range}
                resetScroll={false}
                search={(previous) => ({ ...previous, range })}
                to="."
              >
                {daily ? dailyLabels[range] : RANGE_LABELS[range]}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}
