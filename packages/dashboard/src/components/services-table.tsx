import { Link } from '@tanstack/react-router';
import { useId } from 'react';

import { whenAt } from '../lib/phrase.ts';
import type { ServiceStatus, ServiceSummary } from '../lib/services.ts';
import { formatSpanShort } from '../lib/time.ts';
import { ConditionGlyph } from './condition-glyph.tsx';
import { PhraseText } from './date-time.tsx';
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
  return (
    <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted-foreground" id={id}>
      <ConditionGlyph kind={MARK[row.status]} />
      {row.status === 'down' && (
        <span className="font-semibold text-status-critical-text tabular-nums">
          Down{row.downSince === undefined ? '' : ` ${formatSpanShort(now - row.downSince)}`}
        </span>
      )}
      {row.status === 'restarted' && (
        <span>
          Restarted
          {row.latestStopAt !== undefined && (
            <PhraseText phrase={[' ', whenAt(row.latestStopAt, now)]} />
          )}
        </span>
      )}
      {row.status === 'unknown' && <span>Unknown</span>}
      {row.status === 'up' && <span>Up</span>}
    </p>
  );
}

// One Service: a single link covers the row, and its status line describes it,
// so focus announces the status once and reading the row does not repeat it.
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
      </td>
      <td
        className="max-w-36 overflow-hidden px-2 py-4 align-top text-ellipsis whitespace-nowrap text-muted-foreground sm:max-w-none sm:overflow-visible sm:px-3 sm:whitespace-normal sm:wrap-anywhere"
        title={row.system}
      >
        {row.system}
      </td>
      <td
        className="max-w-28 overflow-hidden px-2 py-4 align-top text-ellipsis whitespace-nowrap sm:max-w-none sm:overflow-visible sm:px-3 sm:whitespace-normal sm:wrap-anywhere"
        title={row.version ?? 'unknown'}
      >
        <InstalledVersion version={row.version} />
        {row.update !== undefined && (
          <span className="block overflow-hidden text-sm text-ellipsis text-muted-foreground">
            → {row.update}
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
