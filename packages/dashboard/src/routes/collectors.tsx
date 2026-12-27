import { createFileRoute, useLocation } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';

import { CollectorsContent } from '../components/collectors.tsx';
import { validZone } from '../lib/agents-search.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { getCollectors } from '../server/collectors-fn.ts';
import { isLongRange, isRange } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';

// The selected Collector and the range of its process chart, kept in the URL
// so Back and links restore both. `zone` is the viewer's time zone, which the
// page adds once the browser tells it, as the System page does; the 30 d and
// 1 y buckets follow its days.
const collectorsSearch = (search: Record<string, unknown> & SearchSchemaInput) => {
  const zone = validZone(search.zone);
  return {
    ...(typeof search.system === 'string' && search.system !== '' ? { system: search.system } : {}),
    ...(isRange(search.range) ? { range: search.range } : {}),
    ...(zone === undefined ? {} : { zone }),
  };
};

// The zone a range is read in: the viewer's over 30 d and 1 y only, so the
// zone arriving in the URL reads nothing again up to 7 d.
const zoneOf = (range: Range | undefined, zone: string | undefined) =>
  range !== undefined && isLongRange(range) ? zone : undefined;

export const Route = createFileRoute('/collectors')({
  component: Collectors,
  head: titled('Collectors'),
  // Every Collector, with the selected one's process over the range.
  loader: keepReadings(
    ({
      deps,
    }: {
      deps: { range: Range | undefined; system: string | undefined; zone: string | undefined };
    }) => getCollectors({ data: { range: deps.range, system: deps.system, timeZone: deps.zone } }),
  ),
  loaderDeps: ({ search }) => ({
    range: search.range,
    system: search.system,
    zone: zoneOf(search.range, search.zone),
  }),
  validateSearch: collectorsSearch,
});

function Collectors() {
  const { system, zone } = Route.useSearch();
  const navigate = Route.useNavigate();
  const timeZone = useTimeZone();
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (timeZone !== undefined && zone !== timeZone) {
      void navigate({
        hash: (previous) => previous ?? '',
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, zone: timeZone }),
      });
    }
  }, [navigate, timeZone, zone]);
  // Arriving with a row's anchor, as the phone's way back does, focuses that
  // row's link, so keyboard focus resumes where it left.
  useEffect(() => {
    if (hash !== '') {
      document.getElementById(hash.replace(/^#/u, ''))?.focus({ preventScroll: false });
    }
  }, [hash]);
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <CollectorsContent read={Route.useLoaderData()} selected={system} />
    </main>
  );
}
