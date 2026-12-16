import { SYSTEM_MAX_STOPS } from '@heimdall/schema';
import type { ServiceStopsRead, SystemServicesRead } from '@heimdall/schema';
import type { SQL } from 'bun';

import { instantOf, plain, singleParams, UNAVAILABLE, unpairedParam } from './read-answer.ts';

type Stop = ServiceStopsRead['stops'][number];

type StopRow = {
  exit_status: number | null;
  ongoing: boolean;
  paired: boolean;
  received_at: Date;
  restarts: number;
  result: string | null;
  sent_at: Date;
  service: string;
  started_at: Date | null;
  stopped_at: Date;
  system: string;
};

const stopsOf = (
  sql: SQL,
  {
    includeUnpaired,
    service,
    system,
  }: { includeUnpaired: boolean; service?: string | undefined; system?: string | undefined },
) => sql`
    FROM service_stops s
    LEFT JOIN paired_systems p ON p.system = s.system
    WHERE (${includeUnpaired} OR p.system IS NOT NULL)
      AND (${system ?? null}::text IS NULL OR s.system = ${system ?? null})
      AND (${service ?? null}::text IS NULL OR s.service = ${service ?? null})
`;

const stopOf = (row: StopRow): SystemServicesRead['stops'][number] => ({
  exitStatus: row.exit_status,
  ongoing: row.ongoing,
  receivedAt: row.received_at.toISOString(),
  restarts: row.restarts,
  result: row.result,
  service: row.service,
  startedAt: row.started_at?.toISOString() ?? null,
  stoppedAt: row.stopped_at.toISOString(),
});

// Stops are observations, read apart from provisioner records (ADR-0011).
export const readServiceStops = async (
  sql: SQL,
  {
    includeUnpaired,
    service,
    since,
    system,
  }: {
    includeUnpaired: boolean;
    service?: string;
    since?: Date;
    system?: string;
  },
): Promise<Stop[]> => {
  const rows: StopRow[] = await sql`
    SELECT s.*, p.system IS NOT NULL AS paired
    ${stopsOf(sql, { includeUnpaired, service, system })}
      AND (${since ?? null}::timestamptz IS NULL OR s.stopped_at >= ${since ?? null})
    ORDER BY s.system COLLATE "C", s.service COLLATE "C", s.stopped_at DESC
  `;
  return rows.map((row) =>
    Object.assign(stopOf(row), {
      paired: row.paired,
      sentAt: row.sent_at.toISOString(),
      system: row.system,
    }),
  );
};

// Count every matching stop even for Services outside the answer. Only the
// newest stops cross the wire, regardless of how often a Service restarted.
export const readStopWindow = async (
  sql: SQL,
  {
    system,
    service,
    from,
    to,
  }: { system: string; service: string | undefined; from: number; to: number },
) => {
  const matches = () => sql`
    ${stopsOf(sql, { includeUnpaired: true, service, system })}
    AND (s.ongoing OR s.stopped_at BETWEEN ${new Date(from)} AND ${new Date(to)})
  `;
  const counts: { service: string; total: number }[] = await sql`
    SELECT s.service, count(*)::int AS total ${matches()} GROUP BY s.service
  `;
  const rows: StopRow[] = await sql`
    SELECT s.*, p.system IS NOT NULL AS paired ${matches()}
    ORDER BY s.stopped_at DESC, s.service COLLATE "C" LIMIT ${SYSTEM_MAX_STOPS}
  `;
  return {
    counts: new Map(counts.map(({ service: name, total }) => [name, total])),
    omitted: counts.reduce((sum, r) => sum + r.total, 0) - rows.length,
    stops: rows.map(stopOf),
  };
};

// Database failures answer 503 and reach the dashboard's error log.
export const serviceStopsAnswer = async ({
  database,
  onError,
  url,
}: {
  database: () => Promise<SQL>;
  onError: (error: unknown) => void;
  url: URL;
}): Promise<Response> => {
  const unpaired = unpairedParam(url);
  if (unpaired instanceof Response) {
    return unpaired;
  }
  const params = singleParams(url, ['system', 'service', 'since'] as const);
  if (params instanceof Response) {
    return params;
  }
  const since = params.since === undefined ? undefined : instantOf(params.since);
  if (params.since !== undefined && since === undefined) {
    return plain(400, 'Give since as an ISO 8601 date and time, such as 2026-10-24T07:40:05Z.');
  }
  const { service, system } = params;
  try {
    const stops = await readServiceStops(await database(), {
      includeUnpaired: unpaired,
      ...(service === undefined ? {} : { service }),
      ...(since === undefined ? {} : { since }),
      ...(system === undefined ? {} : { system }),
    });
    return Response.json({ stops });
  } catch (error) {
    onError(error);
    return plain(503, UNAVAILABLE);
  }
};
