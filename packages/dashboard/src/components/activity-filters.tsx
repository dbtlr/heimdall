import { Link } from '@tanstack/react-router';

import { ACTIVITY_KINDS, ACTIVITY_RANGES } from '../server/activity-types.ts';
import type { ActivityKind, ActivityRange } from '../server/activity-types.ts';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

export const KIND_NAMES: Record<ActivityKind, string> = {
  alert: 'Alerts sent',
  condition: 'Conditions',
  drift: 'Drift',
  stop: 'Service stops',
  version: 'Versions',
};

const RANGE_NAMES: Record<ActivityRange, string> = { '24h': '24 h', '30d': '30 d', '7d': '7 d' };

// A kind's count, readable at zero: a link that would show nothing stays usable.
const Count = ({ value }: { value: number }) => (
  <span className="font-normal text-muted-foreground tabular-nums">{value}</span>
);

// A chip per kind, with a count of what it would show, and All with its own
// count of the lines every kind shows, which is not the kinds' sum when a line
// merges kinds; the kind lives in the URL, so a link to a kind shares it.
export function KindChips({
  counts,
  current,
}: {
  counts: { kind: Record<ActivityKind, number>; total: number };
  current: ActivityKind | undefined;
}) {
  return (
    <ViewLinks label="Kind">
      <Link
        {...viewLink(current === undefined)}
        resetScroll={false}
        search={(previous) => ({ ...previous, kind: undefined })}
        to="."
      >
        <ViewLinkLabel>
          All <Count value={counts.total} />
        </ViewLinkLabel>
      </Link>
      {ACTIVITY_KINDS.map((kind) => (
        <Link
          {...viewLink(kind === current)}
          key={kind}
          resetScroll={false}
          search={(previous) => ({ ...previous, kind })}
          to="."
        >
          <ViewLinkLabel>
            {KIND_NAMES[kind]} <Count value={counts.kind[kind]} />
          </ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

// The System filter: every System, with what it would show.
export function SystemSelect({
  counts,
  current,
  onChange,
  unpaired,
}: {
  counts: Record<string, number>;
  current: string | undefined;
  onChange: (system: string | undefined) => void;
  unpaired: ReadonlySet<string>;
}) {
  const systems = Object.keys(counts).toSorted((a, b) => a.localeCompare(b));
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className="sr-only">System</span>
      <select
        className="min-h-11 max-w-full rounded-md border bg-secondary px-2 text-sm text-foreground"
        onChange={(event) => {
          onChange(event.target.value === '' ? undefined : event.target.value);
        }}
        value={current ?? ''}
      >
        <option value="">All Systems</option>
        {[...new Set([...systems, ...(current === undefined ? [] : [current])])].map((system) => (
          <option key={system} value={system}>
            {system}
            {unpaired.has(system) ? ' · Unpaired' : ''} ({counts[system] ?? 0})
          </option>
        ))}
      </select>
    </label>
  );
}

// The links that pick how far back the page looks.
export function ActivityRangePicker({ current }: { current: ActivityRange }) {
  return (
    <ViewLinks label="Range">
      {ACTIVITY_RANGES.map((range) => (
        <Link
          {...viewLink(range === current)}
          key={range}
          resetScroll={false}
          search={(previous) => ({ ...previous, range })}
          to="."
        >
          <ViewLinkLabel>{RANGE_NAMES[range]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}
