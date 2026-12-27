import { createFileRoute } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useRef } from 'react';

import { ActiveServiceFilters, ServicesFilters } from '../components/service-filters.tsx';
import { ServicesTable } from '../components/services-table.tsx';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { filterServices, servicesSearch } from '../lib/services.ts';
import type { ServiceFilters } from '../lib/services.ts';
import { getServices } from '../server/services-fn.ts';

export const Route = createFileRoute('/services')({
  component: ServicesPage,
  head: titled('Services'),
  loader: keepReadings(() => getServices()),
  validateSearch: (search: { status?: unknown; system?: unknown } & SearchSchemaInput) =>
    servicesSearch(search),
});

function ServicesPage() {
  const filterRef = useRef<HTMLButtonElement>(null);
  const { now, services } = Route.useLoaderData();
  const search = Route.useSearch();
  const filters = { status: search.status ?? [], system: search.system ?? [] };
  const navigate = Route.useNavigate();
  const rows = filterServices(services, filters);
  const change = (next: ServiceFilters) => {
    void navigate({
      resetScroll: false,
      search: {
        status: (next.status.length > 0 && next.status) || undefined,
        system: (next.system.length > 0 && next.system) || undefined,
      },
    });
  };
  return (
    <>
      <main className={`${contentFrame('narrow')} pb-8`}>
        <header className="flex items-center justify-between gap-3 py-5 sm:pt-6">
          <div>
            <h1 className="text-2xl font-semibold">Services</h1>
            <p aria-live="polite" className="text-sm text-muted-foreground">
              {rows.length} of {services.length} Services
            </p>
          </div>
          <ServicesFilters
            filterRef={filterRef}
            filters={filters}
            onChange={change}
            rows={services}
          />
        </header>
        <ActiveServiceFilters filterRef={filterRef} filters={filters} onChange={change} />
        <ServicesTable filters={filters} now={now} rows={rows} />
        {rows.length === 0 && (
          <p className="py-8 text-center text-muted-foreground">
            {services.length === 0
              ? 'No recorded Service on a paired System.'
              : 'No Services match these filters.'}
          </p>
        )}
      </main>
    </>
  );
}
