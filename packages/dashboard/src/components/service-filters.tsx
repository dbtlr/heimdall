import { deepEqual } from '@tanstack/react-router';
import { useState } from 'react';
import type { RefObject } from 'react';

import { filterServices, SERVICE_STATUS_FILTERS, serviceFilterCounts } from '../lib/services.ts';
import type { ServiceFilters, ServiceStatusFilter, ServiceSummary } from '../lib/services.ts';
import { ActiveFilters } from './patterns/active-filters.tsx';
import { FilterDialog } from './patterns/filter-dialog.tsx';

const STATUS_NAMES: Record<ServiceStatusFilter, string> = {
  down: 'Down',
  restarted: 'Restarted',
  unknown: 'Unknown',
  up: 'Up',
  updates: 'Updates',
};
const emptyFilters = (): ServiceFilters => ({ status: [], system: [] });
const isStatus = (value: string): value is ServiceStatusFilter =>
  SERVICE_STATUS_FILTERS.some((known) => known === value);
const without = <T,>(values: T[], value: T) => values.filter((item) => item !== value);

type FilterProps = {
  filterRef?: RefObject<HTMLButtonElement | null>;
  filters: ServiceFilters;
  onChange: (filters: ServiceFilters) => void;
};

const withGroup = (filters: ServiceFilters, group: string, values: string[]): ServiceFilters => {
  if (group === 'status') {
    return { ...filters, status: values.filter(isStatus) };
  }
  return group === 'system' ? { ...filters, system: values } : filters;
};

// Each count applies only the other group's filters to that choice.
const groupsFor = (rows: readonly ServiceSummary[], filters: ServiceFilters) => {
  const counts = serviceFilterCounts(rows, filters);
  return [
    {
      choices: SERVICE_STATUS_FILTERS.map((status) => ({
        count: counts.status[status],
        label: STATUS_NAMES[status],
        value: status,
      })),
      key: 'status',
      selected: filters.status,
      title: 'Status',
    },
    {
      choices: Object.keys(counts.system)
        .toSorted((a, b) => a.localeCompare(b))
        .map((system) => ({ count: counts.system[system] ?? 0, label: system, value: system })),
      key: 'system',
      selected: filters.system,
      title: 'System',
    },
  ];
};

export function ActiveServiceFilters({ filterRef, filters, onChange }: FilterProps) {
  return (
    <ActiveFilters
      filterRef={filterRef}
      onClear={() => onChange(emptyFilters())}
      pills={[
        ...filters.status.map((status) => ({
          key: `status:${status}`,
          label: STATUS_NAMES[status],
          remove: () => onChange({ ...filters, status: without(filters.status, status) }),
        })),
        ...filters.system.map((system) => ({
          key: `system:${system}`,
          label: system,
          remove: () => onChange({ ...filters, system: without(filters.system, system) }),
        })),
      ]}
    />
  );
}

const NOUN = { one: 'Service', other: 'Services' };

// Filter on the Services page. Choices stay a draft until Apply hands them to
// `onChange`, which writes the URL.
export function ServicesFilters({
  filterRef,
  filters,
  onChange,
  rows,
}: FilterProps & { rows: readonly ServiceSummary[] }) {
  const [applied, setApplied] = useState(filters);
  const [draft, setDraft] = useState(filters);
  // Back and Forward can change the URL while the sheet stays open.
  // A refresh with the same filters must preserve edits in progress.
  if (!deepEqual(applied, filters)) {
    setApplied(filters);
    setDraft(filters);
  }
  return (
    <FilterDialog
      filterRef={filterRef}
      activeCount={filters.status.length + filters.system.length}
      groups={groupsFor(rows, draft)}
      noun={NOUN}
      onApply={() => onChange(draft)}
      onClear={() => setDraft(emptyFilters())}
      onGroupChange={(group, values) => setDraft(withGroup(draft, group, values))}
      onOpen={() => setDraft(filters)}
      shown={filterServices(rows, draft).length}
      title="Filter Services"
    />
  );
}
