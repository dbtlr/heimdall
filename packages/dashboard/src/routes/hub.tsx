import { createFileRoute, Link } from '@tanstack/react-router';

import { HubStatusContent } from '../components/hub-status.tsx';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { getHubStatus } from '../server/hub-status-fn.ts';

export const Route = createFileRoute('/hub')({
  component: Hub,
  head: titled('Hub status'),
  loader: keepReadings(() => getHubStatus()),
});

function Hub() {
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <Link className="mt-1 flex min-h-11 items-center text-sm text-link lg:hidden" to="/more">
        ‹ More
      </Link>
      <HubStatusContent status={Route.useLoaderData()} />
    </main>
  );
}
