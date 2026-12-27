import { createFileRoute } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';

import { NotFoundPage } from '../components/page-states.tsx';
import { ProjectDossier, ProjectHeader } from '../components/project-dossier.tsx';
import { agentsSearch } from '../lib/agents-search.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import type { AgentsRange } from '../server/agents-overview-types.ts';
import { getProjectView } from '../server/project-view-fn.ts';

type ProjectDeps = { range: AgentsRange; zone: string | undefined };

export const Route = createFileRoute('/projects/$name')({
  component: ProjectPage,
  head: ({ match, params }: { match: TitledMatch; params: { name: string } }) =>
    pageHead(match, params.name, 'Project not found'),
  loader: keepReadings(({ params, deps }: { params: { name: string }; deps: ProjectDeps }) =>
    getProjectView({
      data: { name: params.name, range: deps.range, timeZone: deps.zone ?? 'UTC' },
    }),
  ),
  loaderDeps: ({ search }) => ({ range: search.range, zone: search.zone }),
  notFoundComponent: () => (
    <NotFoundPage title="Project not found">
      <p>The Hub holds no such project. Check the address or go back to your overview.</p>
    </NotFoundPage>
  ),
  // The Agents view the page was opened from, which its way back restores,
  // and the period it shares with it: 30 days for a direct link.
  validateSearch: (search: Record<string, unknown> & SearchSchemaInput) =>
    agentsSearch({ ...search, range: search.range ?? '30d' }),
});

function ProjectPage() {
  const view = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const zone = useTimeZone();
  useEffect(() => {
    if (zone !== undefined && search.zone !== zone) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, zone }),
      });
    }
  }, [navigate, search.zone, zone]);
  const ready = zone !== undefined && view.overview.timeZone === zone;
  return (
    <main className={`${contentFrame('wide')} space-y-5 py-4 sm:py-6`}>
      <ProjectHeader range={search.range} timeZone={ready ? zone : undefined} view={view} />
      {ready ? (
        <ProjectDossier view={view} />
      ) : (
        <p className="py-5 text-muted-foreground" role="status">
          Loading requests in your time zone…
        </p>
      )}
    </main>
  );
}
