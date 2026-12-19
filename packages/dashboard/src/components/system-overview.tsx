import type { ReactNode } from 'react';

import { formatGiB } from '../lib/detail.ts';
import { resourceLevels } from '../lib/fleet-tile.ts';
import { binMiddle } from '../lib/long-history.ts';
import type { ChartGroup, ChartLayout } from '../lib/system-search.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import type { Attention } from '../server/attention-types.ts';
import { isLongRange } from '../server/fleet-overview-types.ts';
import type {
  BucketInspection,
  Recorded,
  SampleInspection,
  SystemDetail,
} from '../server/system-detail-types.ts';
import { AxisBreaks } from './axis-track.tsx';
import { BucketInspector } from './bucket-inspector.tsx';
import { ChangesLane, ChangesLegend } from './changes-lane.tsx';
import { CostBars } from './cost-bars.tsx';
import { DetailAxis, DetailTrack, SampleSlider, SystemPinLabel } from './detail-track.tsx';
import { FoldedChangesLane } from './folded-changes-lane.tsx';
import { coreCountNote, LoadPlot } from './load-plot.tsx';
import { SampleInspector } from './sample-inspector.tsx';
import { HarnessLegend, SessionLanes } from './session-lanes.tsx';
import {
  BreakKey,
  CpuMemoryGroup,
  GUTTER,
  HarnessGroup,
  resourceColors,
  SessionsReading,
  systemTrack,
} from './system-chart-groups.tsx';
import { SystemDisks, SystemHarnesses } from './system-facts.tsx';
import { SystemMaintenanceLine } from './system-open-conditions.tsx';
import { RailConditions, RailJobs, RailServices } from './system-rail.tsx';
import { TimeAxis } from './time-axis.tsx';

// One chart of the stack: its title and what it shows, a key at the right,
// and the chart under them.
function Chart({
  aside,
  children,
  note,
  title,
}: {
  aside?: ReactNode;
  children: ReactNode;
  note?: string;
  title: string;
}) {
  return (
    <section aria-label={title} className="border-t py-3 first:border-t-0 first:pt-0">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h2 className="text-[13px]">
          <b className="font-semibold">{title}</b>
          {note !== undefined && note !== '' && (
            <span className="text-muted-foreground"> {note}</span>
          )}
        </h2>
        {aside}
      </div>
      {/* The gutter holds a plot's scale, so every chart keeps one x-extent. */}
      <div className={GUTTER}>{children}</div>
    </section>
  );
}

// The gutter's width comes from the card: wider over the long ranges, where
// the folded Conditions lane names a kind and its count in it.
const LONG_GUTTER = '7rem';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// A bucket's width as a chart note says it: "1-day buckets" or "3-hour buckets".
const bucketWords = (bucketMs: number): string =>
  bucketMs >= DAY_MS
    ? `${String(bucketMs / DAY_MS)}-day buckets`
    : `${String(bucketMs / HOUR_MS)}-hour buckets`;

// The range in words for a count over it.
const RANGE_PLACE = { '1y': 'the year', '30d': '30 days' } as const;

const percent = (value: number) => `${String(Math.round(value))}%`;

// The wide System page: one card stacking CPU and memory, the agent Sessions,
// the Harness processes, load, and the Conditions and changes on one time
// axis, with the pinned sample across them and each chart's reading at it;
// the sample's inspector, the open Conditions, Services, and jobs in a rail
// beside them; and the disks, the installed Harnesses, and the maintenance
// line under them. CPU and memory start overlaid on one percent scale and the
// Harnesses in a lane each; `layouts` holds each group's choice and
// `onLayout` changes one. Over 30 d and 1 y the charts draw wider buckets
// with their low–high bands, the Sessions as cost bars, and the Conditions
// folded to one row per kind, and the inspector shows the pinned bucket.
export function SystemOverview({
  at,
  attention,
  bucket,
  detail,
  failed,
  layouts,
  loading,
  onLayout,
  onSelect,
  recorded,
  sample,
}: {
  // The pinned time the route holds, which `sample` is the stored one nearest.
  at: number | undefined;
  attention: readonly Attention[];
  // The pinned bucket over 30 d and 1 y, in place of `sample`.
  bucket: BucketInspection | null;
  detail: SystemDetail;
  failed: boolean;
  layouts: Record<ChartGroup, ChartLayout>;
  loading: boolean;
  onLayout: (group: ChartGroup, layout: ChartLayout) => void;
  onSelect: (t: number) => void;
  recorded: Recorded;
  sample: SampleInspection | null;
}) {
  const timeZone = useTimeZone();
  const track = systemTrack(detail, timeZone);
  const { window } = track;
  const { bucketMs, edges, latest, long, range } = detail;
  const longRange = isLongRange(range) ? range : undefined;
  const banded = longRange === undefined ? [] : ['average, low–high band'];
  const bucketNote =
    longRange === undefined ? undefined : `${bucketWords(bucketMs)}, from 5-minute rollups`;
  // The pinned bucket's middle, or the pinned sample.
  const selected = bucket === null ? sample?.t : binMiddle(bucket, window);
  const total = latest === undefined ? undefined : formatGiB(latest.memoryTotalBytes);
  return (
    <>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 gap-4">
          <section
            aria-label="Vitals, Sessions, and Conditions"
            className="card-surface rounded-xl border px-4 py-3.5"
            style={
              longRange === undefined ? undefined : { ['--chart-gutter' as string]: LONG_GUTTER }
            }
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <p className="text-xs text-muted-foreground">
                {longRange === undefined ? '5-minute averages' : bucketWords(bucketMs)} · CPU
                low–high band
              </p>
              <BreakKey breaks={track.breaks} />
            </div>
            <DetailAxis
              at={at}
              bucketMs={bucketMs}
              edges={edges}
              onSelect={onSelect}
              selected={selected}
              window={window}
            >
              <div className="pb-3">
                <CpuMemoryGroup
                  colors={resourceColors(resourceLevels(attention))}
                  detail={detail}
                  frame="card"
                  heights={{ overlay: 180, separate: [120, 96] }}
                  layout={layouts.cpuMemory}
                  note={bucketNote}
                  onLayout={(layout) => {
                    onLayout('cpuMemory', layout);
                  }}
                  track={track}
                />
              </div>
              {long === undefined || longRange === undefined ? (
                <Chart
                  aside={
                    <span className="flex flex-wrap items-center gap-x-4">
                      <HarnessLegend sessions={detail.sessions} />
                      <SessionsReading bucketMs={bucketMs} sessions={detail.sessions} />
                    </span>
                  }
                  title="Agent Sessions"
                >
                  <SessionLanes sessions={detail.sessions} system={detail.name} window={window} />
                </Chart>
              ) : (
                <Chart
                  aside={<HarnessLegend sessions={long.costs} />}
                  note={`list-price cost per day · ${long.sessions.toLocaleString('en-GB')} ${long.sessions === 1 ? 'Session' : 'Sessions'} in ${RANGE_PLACE[longRange]}`}
                  title="Agent Sessions"
                >
                  <CostBars scaleBeside costs={long.costs} edges={long.dayEdges} window={window} />
                </Chart>
              )}
              <div className="border-t py-3">
                <HarnessGroup
                  detail={detail}
                  frame="card"
                  layout={layouts.harnesses}
                  note={bucketNote}
                  onLayout={(layout) => {
                    onLayout('harnesses', layout);
                  }}
                  track={track}
                />
              </div>
              <Chart
                note={[
                  ...(detail.cpuCores === undefined ? [] : [coreCountNote(detail.cpuCores)]),
                  ...banded,
                ].join(' · ')}
                title="Load (1 min)"
              >
                <DetailTrack>
                  <AxisBreaks breaks={track.breaks} timeZone={timeZone} window={window} />
                  <LoadPlot
                    scaleBeside
                    band={longRange !== undefined}
                    bucketMs={bucketMs}
                    cores={detail.cpuCores}
                    edges={edges}
                    buckets={detail.load}
                    height={80}
                    window={window}
                  />
                </DetailTrack>
              </Chart>
              {longRange === undefined ? (
                <Chart aside={<ChangesLegend />} title="Conditions and changes">
                  <ChangesLane detail={detail} window={window} />
                </Chart>
              ) : (
                <Chart
                  aside={<ChangesLegend reboots />}
                  note={`one row per kind · changes per ${longRange === '1y' ? 'week' : 'day'}`}
                  title="Conditions and changes"
                >
                  <FoldedChangesLane detail={detail} window={window} />
                </Chart>
              )}
              <div className={GUTTER}>
                <SampleSlider>
                  <TimeAxis bare ticks={track.ticks} window={window}>
                    <SystemPinLabel range={detail.range} />
                  </TimeAxis>
                </SampleSlider>
              </div>
            </DetailAxis>
            <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
              Press or drag across a chart to pin a time; on the time axis, the arrow keys step a
              bucket. Lines that move together share a time, not necessarily a cause.
            </p>
            {latest !== undefined && (
              <p className="sr-only">
                Last sample: CPU busy {percent(latest.cpuBusyPercent)}, memory{' '}
                {formatGiB(latest.memoryUsedBytes)} of {total} GiB.
              </p>
            )}
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            <SystemDisks detail={detail} />
            <SystemHarnesses harnesses={detail.harnesses} />
          </div>
          <SystemMaintenanceLine items={attention} now={detail.now} system={detail.name} />
        </div>
        <div className="grid min-w-0 gap-4">
          {longRange === undefined ? (
            <SampleInspector failed={failed} loading={loading} sample={sample} />
          ) : (
            <BucketInspector bucket={bucket} failed={failed} loading={loading} />
          )}
          <RailConditions items={attention} now={detail.now} />
          <RailServices now={detail.now} recorded={recorded} system={detail.name} />
          <RailJobs now={detail.now} recorded={recorded} />
        </div>
      </div>
    </>
  );
}
