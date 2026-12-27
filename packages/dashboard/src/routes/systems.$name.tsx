import { createFileRoute } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { BucketInspector } from '../components/bucket-inspector.tsx';
import { InZone, PhraseText } from '../components/date-time.tsx';
import { EmptyFleetScene } from '../components/fleet-scenes.tsx';
import { NotFoundPage } from '../components/page-states.tsx';
import { RangePicker } from '../components/range-picker.tsx';
import { RecordedPanel } from '../components/recorded-panel.tsx';
import { SampleInspector } from '../components/sample-inspector.tsx';
import { SampleSheet } from '../components/sample-sheet.tsx';
import { SystemActivity } from '../components/system-activity.tsx';
import { SystemCharts } from '../components/system-charts.tsx';
import { SystemFacts } from '../components/system-facts.tsx';
import { SystemGlance } from '../components/system-glance.tsx';
import { SystemNavigationHeader } from '../components/system-navigation.tsx';
import { SystemMaintenance, SystemOpenConditions } from '../components/system-open-conditions.tsx';
import { SystemOverview } from '../components/system-overview.tsx';
import {
  SilenceAlertsButton,
  SystemSilence,
  SystemSilenceProvider,
} from '../components/system-silence.tsx';
import { UnpairedBanner } from '../components/unpaired-banner.tsx';
import { spanHolding } from '../lib/bucket-edges.ts';
import { headerLine } from '../lib/detail.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { atFromSearch } from '../lib/range.ts';
import { loadSystem } from '../lib/system-load.ts';
import { chartLayouts, desktopTab, layoutChange, systemSearch } from '../lib/system-search.ts';
import type { ChartGroup, ChartLayout } from '../lib/system-search.ts';
import { formatBucket, formatClockSeconds, formatDate } from '../lib/time.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { isLongRange } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import { getBucket, getSample, getSystemDetail } from '../server/system-detail-fn.ts';
import type { BucketInspection, SampleInspection } from '../server/system-detail-types.ts';

// What the inspector shows: the sample nearest the pinned time up to 7 d, and
// over 30 d and 1 y the bucket holding it, where most raw samples are gone.
type Inspected = { bucket: BucketInspection | null; sample: SampleInspection | null };

const NOTHING: Inspected = { bucket: null, sample: null };

// The zone a range is read in: the viewer's over 30 d and 1 y, whose buckets
// are its local days; none up to 7 d, whose buckets the zone does not move,
// so the zone arriving in the URL reads nothing again there.
const zoneOf = (range: Range, zone: string | undefined) => (isLongRange(range) ? zone : undefined);

// The bucket of the loaded page's `edges` that holds `at`, or the newest, so a
// pin inspects the bar drawn even when the page has been open past local
// midnight. Undefined before the page's edges are known.
const drawnBucket = (edges: readonly number[] | undefined, at: number | undefined) => {
  const [first, last] = [edges?.[0], edges?.at(-1)];
  if (first === undefined || last === undefined || last <= first) {
    return undefined;
  }
  return spanHolding(edges ?? [], Math.min(last - 1, Math.max(first, at ?? last - 1)));
};

const readInspected = async (
  name: string,
  at: number | undefined,
  range: Range,
  timeZone: string | undefined,
  edges?: readonly number[],
): Promise<Inspected> =>
  isLongRange(range)
    ? {
        bucket: await getBucket({
          data: { at, name, range, span: drawnBucket(edges, at), timeZone },
        }),
        sample: null,
      }
    : { bucket: null, sample: await getSample({ data: { at, name } }) };

// The layouts a page renders for the width it knows: both until the window
// says which it is, then only the one it shows.
export const shownLayouts = (wide: boolean | undefined) => ({
  phone: wide !== true,
  wide: wide !== false,
});

// What the phone's Inspect button opens: the pinned sample's time, or the
// pinned bucket's span over a long range, else the newest.
function InspectWords({ bucket, t }: { bucket: BucketInspection | null; t: number | undefined }) {
  if (t === undefined) {
    return <>Inspect the newest {bucket === null ? 'sample' : 'bucket'}</>;
  }
  return (
    <>
      Inspect{' '}
      <InZone>
        {(zone) =>
          bucket === null
            ? `${formatDate(t, zone)} ${formatClockSeconds(t, zone)}`
            : formatBucket(bucket.t, bucket.end, zone)
        }
      </InZone>
    </>
  );
}

export const Route = createFileRoute('/systems/$name')({
  component: SystemPage,
  head: ({ match, params }: { match: TitledMatch; params: { name: string } }) =>
    pageHead(match, params.name, 'System not found'),
  // Tab and sample selection reuse the loaded history; only range reloads it.
  loader: keepReadings(
    async ({
      deps,
      location,
      params,
    }: {
      deps: { range: Range; zone: string | undefined };
      location: { search: Record<string, unknown> };
      params: { name: string };
    }) => {
      const at = atFromSearch(location.search);
      const { inspected, page } = await loadSystem({
        inspect: (edges) => readInspected(params.name, at, deps.range, deps.zone, edges),
        page: () =>
          getSystemDetail({ data: { name: params.name, range: deps.range, timeZone: deps.zone } }),
        range: deps.range,
      });
      return { ...page, at, inspected };
    },
  ),
  loaderDeps: ({ search }) => ({ range: search.range, zone: zoneOf(search.range, search.zone) }),
  notFoundComponent: () => (
    <NotFoundPage title="System not found">
      <p>No System has that name. Check the address or go back to your overview.</p>
    </NotFoundPage>
  ),
  validateSearch: (search: Record<string, unknown> & SearchSchemaInput) => systemSearch(search),
});

// The sample or bucket at `at`: the one the loader read, until `at` moves off
// it, and whether reading the one asked for failed. `range` is the loaded
// range, which decides which of the two is read.
const useInspected = (
  name: string,
  range: Range,
  zone: string | undefined,
  at: number | undefined,
  loadedAt: number | undefined,
  loaded: Inspected,
  edges: readonly number[] | undefined,
) => {
  const [shown, setShown] = useState({ at: loadedAt, failed: false, inspected: loaded, name });
  useEffect(() => {
    setShown({ at: loadedAt, failed: false, inspected: loaded, name });
  }, [loadedAt, loaded, name]);
  useEffect(() => {
    if (at === shown.at && name === shown.name) {
      return undefined;
    }
    let current = true;
    const read = async () => {
      try {
        const inspected = await readInspected(name, at, range, zone, edges);
        if (current) {
          setShown({ at, failed: false, inspected, name });
        }
      } catch {
        if (current) {
          setShown({ at, failed: true, inspected: NOTHING, name });
        }
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [at, edges, name, range, shown.at, shown.name, zone]);
  const loading = at !== shown.at || name !== shown.name;
  return {
    failed: !loading && shown.failed,
    inspected: name === shown.name ? shown.inspected : NOTHING,
    loading,
  };
};

function SystemPage() {
  const {
    activity,
    at,
    attention,
    detail,
    navigation,
    records,
    inspected: loadedInspected,
  } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const timeZone = useTimeZone();
  useEffect(() => {
    if (timeZone !== undefined && search.zone !== timeZone) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, zone: timeZone }),
      });
    }
  }, [navigate, search.zone, timeZone]);
  const { failed, inspected, loading } = useInspected(
    detail.name,
    detail.range,
    zoneOf(detail.range, search.zone),
    search.at,
    at,
    loadedInspected,
    detail.edges,
  );
  const { bucket, sample } = inspected;
  const header = headerLine(detail, detail.now);
  const charts = search.tab === 'vitals' || search.tab === 'sessions';
  const overview = desktopTab(search.tab) === 'overview';
  const select = (t: number) => {
    void navigate({
      replace: true,
      resetScroll: false,
      search: (previous) => ({ ...previous, at: Math.round(t) }),
    });
  };
  const layouts = chartLayouts(search);
  const changeLayout = (group: ChartGroup, layout: ChartLayout) => {
    void navigate({
      replace: true,
      resetScroll: false,
      search: (previous) => layoutChange(previous, group, layout),
    });
  };
  // Which layout the window shows, so the other leaves the page and its charts
  // never measure a hidden box; both render until the window is known.
  const { phone, wide } = shownLayouts(useDesktopWide());
  const navigationHeader = (
    <SystemNavigationHeader
      action={<SilenceAlertsButton />}
      current={detail.name}
      layouts={{ cpuMemory: search.cpuMemory, harnesses: search.harnesses }}
      range={detail.range}
      systems={navigation}
      tab={search.tab}
    />
  );
  // A paired System the Hub has never heard from has no tab to show yet.
  if (detail.paired && detail.lastSeenAt === undefined) {
    return (
      <SystemSilenceProvider detail={detail}>
        {navigationHeader}
        <main className={`${contentFrame('wide')} pb-8`}>
          <p className="py-3 text-sm text-muted-foreground">{header.lead}</p>
          <SystemSilence />
          <EmptyFleetScene
            current={detail.name}
            empty={{ kind: 'waiting', names: [detail.name] }}
            heading="h2"
          />
        </main>
      </SystemSilenceProvider>
    );
  }
  const inspectedAt = bucket?.t ?? sample?.t;
  const closeSample = () => {
    if (search.at !== undefined) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, at: undefined }),
      });
    }
  };
  return (
    <SystemSilenceProvider detail={detail}>
      {navigationHeader}
      <main className={`${contentFrame('wide')} pb-8`}>
        <p className="py-3 text-sm text-muted-foreground">
          {header.lead}
          <PhraseText phrase={header.tail} />
        </p>
        {!detail.paired && <UnpairedBanner name={detail.name} />}
        <SystemSilence />
        {overview && wide && (
          <div className="hidden lg:block">
            <SystemOverview
              at={search.at}
              attention={attention}
              bucket={bucket}
              detail={detail}
              failed={failed}
              layouts={layouts}
              loading={loading}
              onLayout={changeLayout}
              onSelect={select}
              recorded={records.recorded}
              sample={sample}
            />
          </div>
        )}
        {/* The phone keeps the Now, Vitals, and Sessions tabs; a wide screen has the Overview. */}
        {search.tab === 'now' && (
          <div className="lg:hidden">
            <SystemOpenConditions items={attention} key={detail.name} now={detail.now} />
            <SystemMaintenance items={attention} now={detail.now} />
            <SystemGlance detail={detail} />
          </div>
        )}
        {charts && phone && (
          <div className="lg:hidden">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                {search.tab === 'vitals' ? 'Vitals' : 'Sessions'}
              </h2>
              <RangePicker current={detail.range} />
            </div>
            <div className="min-w-0">
              <SystemCharts
                at={search.at}
                attention={attention}
                bucket={bucket}
                detail={detail}
                layouts={layouts}
                onLayout={changeLayout}
                onSelect={select}
                sample={sample}
                view={search.tab === 'vitals' ? 'vitals' : 'sessions'}
              />
              <button
                className="my-3 min-h-11 rounded-lg border px-3 text-base text-primary"
                onClick={() => select(inspectedAt ?? detail.now)}
                type="button"
              >
                <InspectWords bucket={bucket} t={inspectedAt} />
              </button>
            </div>
            {search.tab === 'vitals' && (
              <SystemFacts detail={{ ...detail, harnesses: undefined }} />
            )}
          </div>
        )}
        {search.tab === 'records' && (
          <>
            <h2 className="text-base font-semibold">Records</h2>
            {detail.harnesses !== undefined && (
              <SystemFacts detail={{ ...detail, latest: undefined }} />
            )}
            <RecordedPanel now={detail.now} recorded={records.recorded} system={detail.name} />
          </>
        )}
        {search.tab === 'activity' && <SystemActivity activity={activity} system={detail.name} />}
      </main>
      {overview && (
        <SampleSheet
          onClose={closeSample}
          open={search.at !== undefined}
          title={detail.long === undefined ? 'Vitals sample' : 'Vitals bucket'}
        >
          {detail.long === undefined ? (
            <SampleInspector failed={failed} loading={loading} sample={sample} />
          ) : (
            <BucketInspector bucket={bucket} failed={failed} loading={loading} />
          )}
        </SampleSheet>
      )}
    </SystemSilenceProvider>
  );
}
