import { createFileRoute, Link } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';

import { ConditionGlyph } from '../components/condition-glyph.tsx';
import { Measurement } from '../components/doctor.tsx';
import { RangePicker } from '../components/range-picker.tsx';
import { names, readingText, stamp } from '../lib/doctor.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { formatDateYear } from '../lib/time.ts';
import { useOpenedPage } from '../lib/use-opened-page.ts';
import { getScale } from '../server/scale-fn.ts';
import { SCALE_GROUPS, scaleSearch } from '../server/scale-types.ts';
import type { ScaleRead, Statistic } from '../server/scale-types.ts';

export const Route = createFileRoute('/doctor')({
  component: Doctor,
  head: titled('Doctor'),
  loader: keepReadings(({ deps }: { deps: ReturnType<typeof scaleSearch> }) =>
    getScale({ data: deps }),
  ),
  loaderDeps: ({ search }) => search,
  validateSearch: (search: { range?: unknown; statistic?: unknown } & SearchSchemaInput) =>
    scaleSearch(search),
});

// The anchor of a measurement's row in the list, which its page's way back
// names, so the router scrolls to the row that leaving a measurement focuses.
const measurementAnchor = (statistic: Statistic) => `measurement-${statistic}`;

// The list of measurements beside the overview. Leaving a measurement focuses its
// row's link, whichever way back was taken.
function OtherMeasurements({ data }: { data: ScaleRead }) {
  const { range } = Route.useSearch();
  const day = data.latest.at(-1)?.day;
  return (
    <section className="mt-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="font-semibold">Other measurements</h2>
        <span className="text-[13px] text-muted-foreground">
          Latest check · Unevaluated (no limits)
        </span>
      </div>
      <div className="mt-5 grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
        {SCALE_GROUPS.map((group) => (
          <section
            className={
              group.name === 'Refresh passes'
                ? 'sm:col-start-2 sm:row-span-2 sm:row-start-1 xl:col-auto xl:row-auto'
                : undefined
            }
            key={group.name}
          >
            <h3 className="mb-2 text-sm font-semibold">
              {group.name}
              {group.name === 'Refresh passes' && day !== undefined && (
                <span className="text-[13px] font-normal text-muted-foreground">
                  {' '}
                  · {formatDateYear(day, 'UTC')} UTC
                </span>
              )}
            </h3>
            <ul>
              {group.items.map((statistic) => {
                const reading = data.latest.find(
                  (row) => row.statistic === statistic && row.day === day,
                );
                return (
                  <li className="border-t" key={statistic}>
                    <Link
                      className="flex min-h-11 items-center gap-2 py-2 text-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                      data-opens={statistic}
                      id={measurementAnchor(statistic)}
                      to="/doctor"
                      search={{ range, statistic }}
                    >
                      <span className="mr-auto">{names[statistic]}</span>
                      <span className="flex items-center gap-1.5 text-right font-medium tabular-nums">
                        {!reading || reading.quality === 'unknown' ? (
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <ConditionGlyph kind="unknown" />
                            Unknown
                          </span>
                        ) : (
                          readingText(reading)
                        )}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-link" aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

function Doctor() {
  const data = Route.useLoaderData();
  const { range, statistic } = Route.useSearch();
  const overview = statistic === 'max_requests';
  const latest = data?.latest.at(-1);
  const opened = useOpenedPage(overview ? false : statistic);
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      {/* Keyed apart, so one way back never keeps the focus that the other had. */}
      {overview ? (
        <Link
          className="mt-1 flex min-h-11 items-center text-sm text-link lg:hidden"
          key="more"
          to="/more"
        >
          ‹ More
        </Link>
      ) : (
        <Link
          activeOptions={{ includeHash: true }}
          className="mt-1 flex min-h-11 items-center text-sm text-link"
          hash={measurementAnchor(statistic)}
          key="measurements"
          to="/doctor"
          search={{ range }}
        >
          ‹ All measurements
        </Link>
      )}
      <header className="flex flex-wrap items-center justify-between gap-3 pb-4 sm:py-5">
        <div>
          <h1 className="text-2xl font-semibold">Doctor</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Hub capacity{latest && ` · Nightly check ${stamp(latest.observedAt)}`}
          </p>
        </div>
        <RangePicker current={range} daily />
      </header>
      {data === null && <p>Upgrade the Hub to record nightly scale levels.</p>}
      {data && !latest && <p>No nightly measurements yet. The Hub checks after midnight UTC.</p>}
      {data && latest && (
        <>
          {latest.day < data.to && (
            <p className="mb-4 text-sm">
              No newer check recorded. Showing the last available measurements.
            </p>
          )}
          {/* The overview shows a measurement of its own, which nobody opened. */}
          <div {...(overview ? {} : opened.page)}>
            <Measurement key={statistic} data={data} statistic={statistic} />
          </div>
          {overview && (
            <div {...opened.list}>
              <OtherMeasurements data={data} />
            </div>
          )}
        </>
      )}
    </main>
  );
}
