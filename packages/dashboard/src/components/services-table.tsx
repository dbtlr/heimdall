import { Link } from '@tanstack/react-router';
import { useId } from 'react';

import { whenAt } from '../lib/phrase.ts';
import type { ServiceStatus, ServiceSummary } from '../lib/services.ts';
import { formatSpanShort } from '../lib/time.ts';
import { PhraseText } from './date-time.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { InstalledVersion } from './service-version.tsx';

// Each status's shared mark: a Service down is an alert, a restart is a note
// whatever the Service's checks say now, and unknown is the hollow ring.
const MARK: Record<ServiceStatus, 'alert' | 'note' | 'unknown' | 'up'> = {
  down: 'alert',
  restarted: 'note',
  unknown: 'unknown',
  up: 'up',
};

// A row's status in words beside its mark, with the evidence for it: how long
// a Service has been down, or when it last restarted.
function StatusLine({ id, now, row }: { id: string; now: number; row: ServiceSummary }) {
  const mark = MARK[row.status];
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm" id={id}>
      {row.status === 'down' && (
        <StatusLabel className="font-semibold text-status-critical-text tabular-nums" mark={mark}>
          Down{row.downSince === undefined ? '' : ` ${formatSpanShort(now - row.downSince)}`}
        </StatusLabel>
      )}
      {row.status === 'restarted' && (
        <StatusLabel className="text-muted-foreground" mark={mark}>
          Restarted
          {row.latestStopAt !== undefined && (
            <PhraseText phrase={[' ', whenAt(row.latestStopAt, now)]} />
          )}
        </StatusLabel>
      )}
      {row.status === 'unknown' && (
        <StatusLabel className="text-muted-foreground" mark={mark}>
          Unknown
        </StatusLabel>
      )}
      {row.status === 'up' && (
        <StatusLabel className="text-muted-foreground" mark={mark}>
          Up
        </StatusLabel>
      )}
    </p>
  );
}

// One Service: a single link covers the row, and its status line describes it,
// so focus announces the status once and reading the row does not repeat it.
// The row names where the link goes, without hover. Long System names and
// versions wrap rather than being cut off.
function ServiceRow({ now, row }: { now: number; row: ServiceSummary }) {
  const statusId = useId();
  return (
    <tr className="relative border-b border-border/60 hover:bg-card focus-within:bg-card">
      <td className="px-2 py-4 align-top sm:px-3">
        <Link
          aria-describedby={statusId}
          className="block font-medium wrap-anywhere after:absolute after:inset-0"
          params={{ name: row.system, service: row.name }}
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

export function ServicesTable({ now, rows }: { now: number; rows: readonly ServiceSummary[] }) {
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
          <ServiceRow key={`${row.system}/${row.name}`} now={now} row={row} />
        ))}
      </tbody>
    </table>
  );
}
