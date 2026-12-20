import { Link } from '@tanstack/react-router';
import type { RefObject } from 'react';

import { ACTIVITY_KINDS, ACTIVITY_RANGES } from '../server/activity-types.ts';
import type { ActivityKind, ActivityRange } from '../server/activity-types.ts';
import { ActiveFilters } from './patterns/active-filters.tsx';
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

// Offer every lane, even when it has Vitals or Sessions but no changes.
export function SystemSelect({
  counts,
  current,
  filterRef,
  onChange,
  systems,
  unpaired,
}: {
  counts: Record<string, number>;
  current: string | undefined;
  filterRef?: RefObject<HTMLSelectElement | null>;
  onChange: (system: string | undefined) => void;
  systems: readonly string[];
  unpaired: ReadonlySet<string>;
}) {
  const options =
    current === undefined || systems.includes(current) ? systems : [...systems, current];
  return (
    <label className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">System</span>
      <select
        ref={filterRef}
        className="min-h-11 max-w-full rounded-md border bg-secondary px-2 text-sm text-foreground"
        onChange={(event) => {
          onChange(event.target.value === '' ? undefined : event.target.value);
        }}
        value={current ?? ''}
      >
        <option value="">All Systems</option>
        {options.map((system) => (
          <option key={system} value={system}>
            {system}
            {unpaired.has(system) ? ', unpaired' : ''} (
            {Object.hasOwn(counts, system) ? counts[system] : 0})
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

// The kind and System filters in force, each removable on its own, with Clear
// all when both are. `onChange` writes the URL.
export function ActiveActivityFilters({
  filterRef,
  kind,
  onChange,
  system,
}: {
  filterRef?: RefObject<HTMLSelectElement | null>;
  kind: ActivityKind | undefined;
  onChange: (filters: { kind?: ActivityKind | undefined; system?: string | undefined }) => void;
  system: string | undefined;
}) {
  return (
    <ActiveFilters
      filterRef={filterRef}
      onClear={() => {
        onChange({ kind: undefined, system: undefined });
      }}
      pills={[
        ...(kind === undefined
          ? []
          : [
              { key: 'kind', label: KIND_NAMES[kind], remove: () => onChange({ kind: undefined }) },
            ]),
        ...(system === undefined
          ? []
          : [
              {
                key: 'system',
                label: `System ${system}`,
                remove: () => onChange({ system: undefined }),
              },
            ]),
      ]}
    />
  );
}
