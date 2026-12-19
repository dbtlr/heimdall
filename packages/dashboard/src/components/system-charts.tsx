import { resourceLevels } from '../lib/fleet-tile.ts';
import { binMiddle } from '../lib/long-history.ts';
import type { ChartGroup, ChartLayout } from '../lib/system-search.ts';
import type { Window } from '../lib/time.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import type { Attention } from '../server/attention-types.ts';
import { isLongRange } from '../server/fleet-overview-types.ts';
import type { LongRange } from '../server/fleet-overview-types.ts';
import type {
  BucketInspection,
  LongHistory,
  SampleInspection,
  SystemDetail,
} from '../server/system-detail-types.ts';
import { AxisBreaks } from './axis-track.tsx';
import { ConditionSpans } from './condition-spans.tsx';
import { CostBars } from './cost-bars.tsx';
import { DetailAxis, DetailRow, SampleSlider, SystemPinLabel } from './detail-track.tsx';
import { FoldedChangesLane } from './folded-changes-lane.tsx';
import { LoadPlot } from './load-plot.tsx';
import { MoreItems } from './more-items.tsx';
import { SessionRows } from './session-rows.tsx';
import {
  BreakKey,
  CpuMemoryGroup,
  HarnessGroup,
  resourceColors,
  systemTrack,
} from './system-chart-groups.tsx';
import type { TrackFrame } from './system-chart-groups.tsx';
import { TimeAxis } from './time-axis.tsx';

// A long range's bucket width on the phone's Vitals and Sessions tabs.
const BUCKET_WORDS: Record<LongRange, string> = { '1y': '1 d', '30d': '3 h' };

type Rows = { detail: SystemDetail; window: Window };

// The agent cost per day over a long range.
function CostRow({ long, window }: { long: LongHistory; window: Window }) {
  return (
    <DetailRow label="Sessions" note="cost per day">
      <CostBars costs={long.costs} edges={long.dayEdges} height={48} window={window} />
    </DetailRow>
  );
}

// What a tab's rows share: the page's track frame, the trace colors, and the
// chart groups' layouts and how to change one.
type Groups = {
  colors: { cpu: string; memory: string };
  layouts: Record<ChartGroup, ChartLayout>;
  onLayout: (group: ChartGroup, layout: ChartLayout) => void;
  track: TrackFrame;
};

// The Vitals tab: CPU and memory, overlaid unless asked apart, then up to 7 d
// the Conditions as spans; over 30 d and 1 y in wider buckets with their
// bands, the agent cost per day, load, and the Conditions folded to one row
// per kind.
function Vitals({ colors, detail, layouts, onLayout, track, window }: Rows & Groups) {
  const { bucketMs, edges, long, range } = detail;
  const longRange = isLongRange(range) ? range : undefined;
  return (
    <>
      <div className="border-t py-2.5">
        <CpuMemoryGroup
          colors={colors}
          detail={detail}
          frame="rows"
          heights={{ overlay: 120, separate: [96, 64] }}
          layout={layouts.cpuMemory}
          note={longRange === undefined ? undefined : `avg, low–high · ${BUCKET_WORDS[longRange]}`}
          onLayout={(layout) => {
            onLayout('cpuMemory', layout);
          }}
          track={track}
        />
      </div>
      {longRange === undefined ? (
        <DetailRow label="Conditions">
          <ConditionSpans conditions={detail.conditions} now={detail.now} window={window} />
        </DetailRow>
      ) : (
        <>
          {long !== undefined && <CostRow long={long} window={window} />}
          <DetailRow label="Load (1 min)">
            <AxisBreaks breaks={track.breaks} timeZone={track.timeZone} window={window} />
            <LoadPlot
              band
              bucketMs={bucketMs}
              buckets={detail.load}
              cores={detail.cpuCores}
              edges={edges}
              height={56}
              window={window}
            />
          </DetailRow>
          <DetailRow label="Conditions">
            <FoldedChangesLane labelsInside detail={detail} window={window} />
          </DetailRow>
        </>
      )}
    </>
  );
}

// The Sessions under the Harness processes: a lane each up to 7 d, and over
// 30 d and 1 y the cost per day and how many there were.
function SessionList({ detail, window }: Rows) {
  const { long, sessions } = detail;
  if (long !== undefined) {
    return (
      <>
        <CostRow long={long} window={window} />
        <p className="py-3 text-[13px] text-muted-foreground">
          {long.sessions.toLocaleString('en-GB')} {long.sessions === 1 ? 'Session' : 'Sessions'} in
          this range. The 7 d range lists each one.
        </p>
      </>
    );
  }
  if (sessions.length === 0) {
    return <p className="py-4 text-muted-foreground">No Session in this range.</p>;
  }
  return (
    <>
      <SessionRows sessions={sessions.slice(0, 3)} system={detail.name} window={window} />
      {sessions.length > 3 && (
        <MoreItems label={`Show ${String(sessions.length - 3)} more Sessions`}>
          <SessionRows sessions={sessions.slice(3)} system={detail.name} window={window} />
        </MoreItems>
      )}
    </>
  );
}

// The Sessions tab: the Harness processes' CPU, a lane each unless overlaid,
// then the Sessions.
function SessionsTab({ detail, layouts, onLayout, track, window }: Rows & Groups) {
  return (
    <>
      <div className="border-t py-2.5">
        <HarnessGroup
          detail={detail}
          frame="rows"
          layout={layouts.harnesses}
          note={isLongRange(detail.range) ? `${BUCKET_WORDS[detail.range]} buckets` : undefined}
          onLayout={(layout) => {
            onLayout('harnesses', layout);
          }}
          track={track}
        />
      </div>
      <SessionList detail={detail} window={window} />
    </>
  );
}

// Each tab retains the common axis and sample selection of the wide page,
// with each chart's reading at the pinned time. Over 30 d and 1 y the Vitals
// tab draws wider buckets with their bands, the agent cost per day, load, and
// the Conditions folded to one row per kind, and the Sessions tab cost bars
// in place of a lane per Session; a pin selects a bucket there.
export function SystemCharts({
  at,
  attention,
  bucket,
  detail,
  layouts,
  onLayout,
  onSelect,
  sample,
  view,
}: {
  at: number | undefined;
  attention: readonly Attention[];
  bucket: BucketInspection | null;
  detail: SystemDetail;
  layouts: Record<ChartGroup, ChartLayout>;
  onLayout: (group: ChartGroup, layout: ChartLayout) => void;
  onSelect: (t: number) => void;
  sample: SampleInspection | null;
  view: 'vitals' | 'sessions';
}) {
  const timeZone = useTimeZone();
  const track = systemTrack(detail, timeZone);
  const { window } = track;
  const selected = bucket === null ? sample?.t : binMiddle(bucket, window);
  const groups: Groups = {
    colors: resourceColors(resourceLevels(attention)),
    layouts,
    onLayout,
    track,
  };
  return (
    <DetailAxis
      at={at}
      bucketMs={detail.bucketMs}
      edges={detail.edges}
      onSelect={onSelect}
      selected={selected}
      window={window}
    >
      <BreakKey breaks={track.breaks} />
      {view === 'sessions' ? (
        <SessionsTab detail={detail} window={window} {...groups} />
      ) : (
        <Vitals detail={detail} window={window} {...groups} />
      )}
      <SampleSlider>
        <TimeAxis ticks={track.ticks} window={window}>
          <SystemPinLabel range={detail.range} />
        </TimeAxis>
      </SampleSlider>
    </DetailAxis>
  );
}
