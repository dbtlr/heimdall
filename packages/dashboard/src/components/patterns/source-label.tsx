import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';

import { SOURCE_WORDS } from '../../lib/hub-settings.ts';
import type { ValueSource } from '../../lib/hub-settings.ts';
import { formatDate } from '../../lib/time.ts';
import { useTimeZone } from '../../lib/use-time-zone.ts';
import { cn } from '../../lib/utils.ts';

const LABEL =
  'inline-block max-w-full rounded-full border bg-card px-2 text-xs leading-5 wrap-anywhere';

const lowered = (word: string) => `${word.charAt(0).toLowerCase()}${word.slice(1)}`;

// "Alert set", or "Set" where the line holds one value.
const led = (of: string | undefined, word: string) =>
  of === undefined ? word : `${of} ${lowered(word)}`;

// Where a value came from, as a quiet label beside it, or who has locked it: a
// lock says more than the origin under it. A built-in or unknown value stays
// muted, and one somebody chose takes foreground ink. `of` names the value where
// several share the line.
export function SourceLabel({
  at,
  by,
  manager,
  of,
  source,
}: {
  at?: number | undefined;
  by?: string | undefined;
  manager?: string | undefined;
  of?: string | undefined;
  source: ValueSource;
}) {
  const timeZone = useTimeZone();
  if (manager !== undefined) {
    return (
      <span className={cn(LABEL, 'text-foreground')}>
        <Lock aria-hidden="true" className="mr-1 inline size-3 align-[-1px]" />
        {led(of, 'Managed')} by {manager}
      </span>
    );
  }
  let words = led(of, SOURCE_WORDS[source]);
  if (source === 'initial') {
    words = `${of === undefined ? 'Initial' : `${of}: initial`} value`;
  }
  if (by !== undefined) {
    words += source === 'initial' ? ` from ${by}` : ` by ${by}`;
  }
  return (
    <span
      className={cn(
        LABEL,
        source === 'builtin' || source === 'unknown' ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      <span className="sr-only">Source: </span>
      {words}
      {at !== undefined && source !== 'initial' && (
        // The date holds its room until the zone is known, so no line breaks anew.
        <span className={cn(timeZone === undefined && 'invisible')}>
          , <time dateTime={new Date(at).toISOString()}>{formatDate(at, timeZone ?? 'UTC')}</time>
        </span>
      )}
    </span>
  );
}

// "2 changes not applied", which a list row, its inspector and its button bar all
// say of one draft. `one` names a change that is not a plain one.
export const notApplied = (count: number, one = 'change', many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many} not applied`;

// The mark of a draft on a list row: the dashed edge that means "not applied" on
// a field and on a chart too.
export function DraftLabel({ children }: { children: ReactNode }) {
  return (
    <span className="inline-block rounded-full border border-dashed border-foreground px-2 text-xs leading-5 text-muted-foreground">
      {children}
    </span>
  );
}
