import { createFileRoute, useLocation } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';

import { CollectorsContent } from '../components/collectors.tsx';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { getCollectors } from '../server/collectors-fn.ts';

// The selected Collector, kept in the URL so Back and links restore it.
const collectorsSearch = (search: { system?: unknown } & SearchSchemaInput) =>
  typeof search.system === 'string' && search.system !== '' ? { system: search.system } : {};

export const Route = createFileRoute('/collectors')({
  component: Collectors,
  // The selection changes no read: every Collector arrives at once.
  loader: keepReadings(() => getCollectors()),
  validateSearch: collectorsSearch,
});

function Collectors() {
  const { system } = Route.useSearch();
  const hash = useLocation({ select: (location) => location.hash });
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
