import { createFileRoute, Link } from '@tanstack/react-router';

import { DateTime } from '../components/date-time.tsx';
import { EvidenceBack } from '../components/evidence-back.tsx';
import { NotFoundPage } from '../components/page-states.tsx';
import { ServiceHistory } from '../components/service-history.tsx';
import { ServicePanel } from '../components/service-panel.tsx';
import { AvailabilityCard, StopsTable } from '../components/service-stops.tsx';
import { VitalsWindowCard } from '../components/vitals-window.tsx';
import { activityReturn, servicesReturn, withEvidenceReturn } from '../lib/activity-return.ts';
import type { EvidenceSearch } from '../lib/activity-return.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { supervisorLine } from '../lib/service-detail.ts';
import { getServiceDetail } from '../server/service-detail-fn.ts';

export const Route = createFileRoute('/systems/$name_/services/$service')({
  component: ServicePage,
  head: ({ match, params }: { match: TitledMatch; params: { name: string; service: string } }) =>
    pageHead(match, `${params.service} on ${params.name}`, 'Service not found'),
  loader: keepReadings(
    async ({
      deps,
      params,
    }: {
      deps: { stop: number | undefined };
      params: { name: string; service: string };
    }) =>
      getServiceDetail({ data: { name: params.name, service: params.service, stop: deps.stop } }),
  ),
  // The selected stop is in the URL, so a link to it opens its Vitals. The
  // page it was opened from rides beside it, with its view, for the way back.
  loaderDeps: ({ search }: { search: { stop?: number | undefined } }) => ({ stop: search.stop }),
  notFoundComponent: () => (
    <NotFoundPage title="Service not found">
      <p>The Hub holds no such Service. Check the address or go back to your overview.</p>
    </NotFoundPage>
  ),
  validateSearch: (search: Record<string, unknown>): EvidenceSearch & { stop?: number } => {
    const stop = Number(search.stop);
    return {
      ...withEvidenceReturn(search),
      ...(search.stop !== undefined && Number.isSafeInteger(stop) ? { stop } : {}),
    };
  },
});

function ServicePage() {
  const detail = Route.useLoaderData();
  const search = Route.useSearch();
  const back = activityReturn(search);
  const { now, recorded, selection, service, system, unit } = detail;
  const where = recorded === undefined ? undefined : supervisorLine(recorded.supervisor, unit);
  return (
    <>
      <main
        className={`${contentFrame('narrow')} pb-8 lg:grid lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-x-7`}
      >
        <div className="min-w-0">
          <EvidenceBack
            fallback={
              search.from === 'maintenance'
                ? { label: 'Maintenance', to: '/maintenance' }
                : { label: 'Services', search: servicesReturn(search), to: '/services' }
            }
            system={detail.system}
            view={back}
          />
          <header className="min-w-0">
            <h1 className="text-2xl leading-tight font-semibold wrap-anywhere">{service}</h1>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              <Link
                activeOptions={{ exact: true }}
                className="text-primary"
                params={{ name: system }}
                to="/systems/$name"
              >
                {system}
              </Link>
              {where !== undefined && <> · {where}</>}
            </p>
          </header>
          {/* The same evidence as the wide screen's side panel, under the title. */}
          <div className="mt-3 lg:hidden">
            <ServicePanel detail={detail} />
          </div>
          <AvailabilityCard detail={detail} />
          <div className="mt-[14px] grid gap-[14px] xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:items-start">
            <StopsTable detail={detail} />
            {selection !== undefined && (
              <VitalsWindowCard
                shade={selection.span}
                title={
                  <>
                    Around the stop · <DateTime at={selection.span.from} format="dated" now={now} />
                  </>
                }
                vitals={selection.vitals}
              />
            )}
          </div>
          <ServiceHistory detail={detail} />
          <p className="mt-4 text-xs text-muted-foreground">
            Stop times use the System&apos;s clock. Version changes and upstream checks use the
            Hub&apos;s.
          </p>
        </div>
        <aside className="hidden lg:sticky lg:top-6 lg:block">
          <ServicePanel detail={detail} />
        </aside>
      </main>
    </>
  );
}
