import { createFileRoute, Outlet, useParams } from '@tanstack/react-router';

import { AccessContent } from '../components/access.tsx';
import type { AccessView } from '../components/access.tsx';
import { accessTitle, readCursor } from '../lib/access.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { getAccess } from '../server/access-fn.ts';
import type { AccessRead } from '../server/access-types.ts';

// `before` starts a page of older changes. Anything else is the newest page.
const accessSearch = ({ before }: { before?: unknown }): { before?: string } =>
  typeof before === 'string' && readCursor(before) !== undefined ? { before } : {};

// Access and every address under it: one page that stays mounted as its parts
// open, so a draft, or a value shown once, outlives a step between them.
export const Route = createFileRoute('/access')({
  component: Access,
  // It has the names that the pages under it are titled by.
  head: ({
    loaderData,
    match,
    params,
  }: {
    loaderData?: AccessRead | undefined;
    match: TitledMatch;
    params: { clientId?: string; deviceId?: string };
  }) => pageHead(match, accessTitle(loaderData, params)),
  loader: keepReadings(({ deps }: { deps: { before?: string } }) =>
    getAccess({ data: { after: readCursor(deps.before) } }),
  ),
  loaderDeps: ({ search }) => search,
  validateSearch: accessSearch,
});

const viewOf = ({ clientId, deviceId }: { clientId?: string; deviceId?: string }): AccessView => {
  if (clientId !== undefined) {
    return { id: clientId, kind: 'client' };
  }
  return deviceId === undefined ? { kind: 'overview' } : { id: deviceId, kind: 'device' };
};

function Access() {
  const { before } = Route.useSearch();
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <AccessContent
        isLatest={before === undefined}
        read={Route.useLoaderData()}
        view={viewOf(useParams({ strict: false }))}
      />
      <Outlet />
    </main>
  );
}
