import { Link } from '@tanstack/react-router';
import { useId } from 'react';

import { servicesReturnSearch } from '../lib/activity-return.ts';
import type { EvidenceSearch } from '../lib/activity-return.ts';
import { whenAt } from '../lib/phrase.ts';
import type { ServiceFilters, ServiceSummary } from '../lib/services.ts';
import { formatSpanShort } from '../lib/time.ts';
import { PhraseText } from './date-time.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { InstalledVersion } from './service-version.tsx';

// A row's status in words beside its shared mark, with the evidence for it:
// the alert square and how long a Service has been down, the healthy dot for
// up on current checks, or the hollow ring of evidence that is not current,
// for unknown and for up only last known while its System sleeps.
function StatusWord({ now, row }: { now: number; row: ServiceSummary }) {
  if (row.status === 'down') {
    return (
      <StatusLabel className="font-semibold text-status-critical-text tabular-nums" mark="alert">
        Down{row.downSince === undefined ? '' : ` ${formatSpanShort(now - row.downSince)}`}
      </StatusLabel>
    );
  }
  if (row.status === 'unknown') {
    return (
      <StatusLabel className="text-muted-foreground" mark="unknown">
        Unknown
      </StatusLabel>
    );
  }
  if (row.lastKnownAt !== undefined) {
    return (
      <StatusLabel className="text-muted-foreground" mark="unknown">
        Last known up
        <PhraseText phrase={[', checked ', whenAt(row.lastKnownAt, now)]} />
      </StatusLabel>
    );
  }
  return (
    <StatusLabel className="text-muted-foreground" mark="up">
      Up
    </StatusLabel>
  );
}

// A row's status line: its status, then an open restart note as an
// annotation that never changes the status or the row's place.
function StatusLine({ id, now, row }: { id: string; now: number; row: ServiceSummary }) {
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm" id={id}>
      <StatusWord now={now} row={row} />
      {row.restarted && (
        <StatusLabel className="text-muted-foreground" mark="note">
          Restarted
          {row.latestStopAt !== undefined && (
            <PhraseText phrase={[' ', whenAt(row.latestStopAt, now)]} />
          )}
        </StatusLabel>
      )}
    </p>
  );
}

// One Service: a single link covers the row, and its status line describes it,
// so focus announces the status once and reading the row does not repeat it.
// The row names where the link goes, without hover. Long System names and
// versions wrap rather than being cut off. The link carries `back`, the
// filters the list shows, so the Service page's way back keeps them.
function ServiceRow({
  back,
  now,
  row,
}: {
  back: EvidenceSearch;
  now: number;
  row: ServiceSummary;
}) {
  const statusId = useId();
  return (
    <tr className="relative border-b border-border/60 hover:bg-card focus-within:bg-card">
      <td className="px-2 py-4 align-top sm:px-3">
        <Link
          aria-describedby={statusId}
          className="block font-medium wrap-anywhere after:absolute after:inset-0"
          params={{ name: row.system, service: row.name }}
          search={back}
          to="/systems/$name/services/$service"
        >
          {row.name}
        </Link>
        <StatusLine id={statusId} now={now} row={row} />
        <span aria-hidden="true" className="mt-1 block text-[13px] text-link">
          View checks ›
        </span>
      </td>
      <td className="px-2 py-4 align-top text-muted-foreground wrap-anywhere sm:px-3">
        {row.system}
      </td>
      <td className="px-2 py-4 align-top wrap-anywhere sm:px-3">
        <span className="text-[13px]">
          <InstalledVersion version={row.version} />
        </span>
        {row.update !== undefined && (
          <span className="block text-[13px] text-muted-foreground">
            Update <span className="font-mono">{row.update}</span>
          </span>
        )}
      </td>
    </tr>
  );
}

export function ServicesTable({
  filters,
  now,
  rows,
}: {
  filters: ServiceFilters;
  now: number;
  rows: readonly ServiceSummary[];
}) {
  const back = servicesReturnSearch(filters);
  return (
    <table className="w-full border-collapse sm:table-fixed text-left">
      <thead>
        <tr className="border-b text-xs text-muted-foreground">
          <th className="px-2 py-3 sm:w-1/2 sm:px-3 font-medium" scope="col">
            Service
          </th>
          <th className="px-2 py-3 sm:w-1/4 sm:px-3 font-medium" scope="col">
            System
          </th>
          <th className="px-2 py-3 sm:w-1/4 sm:px-3 font-medium" scope="col">
            Version
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <ServiceRow back={back} key={`${row.system}/${row.name}`} now={now} row={row} />
        ))}
      </tbody>
    </table>
  );
}
