import type { ConditionLevel } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { BellOff, Moon } from 'lucide-react';

import { laneSummary } from '../lib/attention.ts';
import { LEVEL_STROKE } from '../lib/conditions.ts';
import { cpuTraceLevel, diskReading, resourceLevels, tileStatus } from '../lib/fleet-tile.ts';
import type { SystemTile } from '../lib/fleet-tile.ts';
import { runningChip } from '../lib/home-agents.ts';
import { ownHarnessColor } from '../lib/lane.ts';
import { sparklineAreaPath, sparklinePath } from '../lib/sparkline.ts';
import { formatSpanShort, silenceLeft } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { QUIET_AFTER_MS } from '../server/fleet-overview-types.ts';
import type { CpuBucket, Gap, SystemGlance } from '../server/fleet-overview-types.ts';
import { TILE_HISTORY_MS } from '../server/home-types.ts';
import type { TileGlance } from '../server/home-types.ts';
import type { SessionKey } from '../server/session-view-types.ts';
import {
  AttentionStatus,
  MARK_COLOR,
  namedItem,
  STATUS_COLOR,
  UnconfirmedPill,
} from './attention-status.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';
import { PLOT_COLOR, PlotGradient, usePlotGradientId } from './plot-scale.tsx';

// A meter's bar fill: the glyph color of the level, else a neutral blue-grey.
const FILL_COLOR: Record<ConditionLevel, string> = {
  alert: 'bg-status-critical',
  note: 'bg-status-warning',
  warning: 'bg-status-serious',
};

const METER_LAYOUT =
  'grid grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-1.5 text-xs text-muted-foreground tabular-nums';

// A table's meter, its label in the column heading: the bar and a wider percent.
const BARE_METER_LAYOUT =
  'grid grid-cols-[minmax(0,1fr)_2.25rem] items-center gap-2 text-sm text-muted-foreground tabular-nums';

// One resource on a tile: its label, a thin bar filled to the percent, and the
// rounded percent. A level from an open Condition on the resource colors both
// and is also said in words. An unknown percent reads as a dash with an empty
// bar and is labelled unknown rather than given a meter role. `mount` names the
// disk the percent is of. `bare` leaves the label to a column heading, for
// screen readers only.
export function Meter({
  bare = false,
  label,
  level,
  mount,
  percent,
}: {
  bare?: boolean;
  label: string;
  level: ConditionLevel | undefined;
  mount?: string | undefined;
  percent: number | undefined;
}) {
  const rounded = percent === undefined ? undefined : Math.round(percent);
  const parts = (
    <>
      <span className={cn(bare && 'sr-only')} title={mount}>
        {label}
        {mount !== undefined && <span className="sr-only"> {mount}</span>}
      </span>
      <span aria-hidden="true" className="h-1.5 rounded-full bg-border">
        <span
          className={cn(
            'block h-full rounded-full',
            level === undefined ? 'bg-plot' : FILL_COLOR[level],
          )}
          style={{ width: `${String(Math.min(100, Math.max(0, percent ?? 0)))}%` }}
        />
      </span>
      <span
        className={cn('text-right', level === undefined ? 'text-foreground/80' : MARK_COLOR[level])}
      >
        {rounded === undefined ? '—' : `${String(rounded)}%`}
      </span>
    </>
  );
  if (rounded === undefined) {
    return (
      <div
        aria-label={`${label} unknown`}
        className={bare ? BARE_METER_LAYOUT : METER_LAYOUT}
        role="img"
      >
        {parts}
      </div>
    );
  }
  const reading = `${mount === undefined ? label : `${label} ${mount}`} ${String(rounded)}%`;
  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={rounded}
      aria-valuetext={level === undefined ? reading : `${reading}, ${level}`}
      className={bare ? BARE_METER_LAYOUT : METER_LAYOUT}
      title={bare ? mount : undefined}
      role="meter"
    >
      {parts}
    </div>
  );
}

// The Mem and Disk meters from the newest Vitals sample, or a short line when
// none has arrived. A sample older than QUIET_AFTER_MS is muted and dated for
// screen readers, so its values do not read as current.
function TileMeters({ now, tile }: { now: number; tile: SystemTile }) {
  const { latest } = tile.lane;
  if (latest === undefined) {
    return <p className="text-xs text-muted-foreground">No Vitals yet</p>;
  }
  const levels = resourceLevels(tile.items);
  const disk = diskReading(latest.disks, tile.items);
  const stale = now - latest.t > QUIET_AFTER_MS;
  return (
    <div className={cn('flex flex-col gap-1', stale && 'opacity-50')}>
      {stale && <span className="sr-only">Vitals as of {formatSpanShort(now - latest.t)} ago</span>}
      <Meter label="Mem" level={levels.memory} percent={latest.memoryUsedPercent} />
      <Meter label="Disk" level={levels.disk} mount={disk?.mount} percent={disk?.percent} />
    </div>
  );
}

const SPARK_WIDTH = 100;

// A System's CPU busy since `from`, one point per 5-minute bucket, its line
// and fill from the shared plot primitives, a gap in the Vitals breaking the
// line. Only a CPU Condition colors it, in that Condition's `level`, which the
// label also says; a failing job or other System trouble leaves it neutral.
// No scale at this size: the label says what it is, with the newest reading.
export function CpuSparkline({
  dimmed = false,
  from,
  gaps,
  height = 26,
  hours,
  latest,
  level,
  now,
  points: cpu,
}: {
  dimmed?: boolean;
  from: number;
  gaps: readonly Gap[];
  height?: number;
  hours: number;
  latest: number | undefined;
  level: ConditionLevel | undefined;
  now: number;
  points: readonly CpuBucket[];
}) {
  const fill = usePlotGradientId();
  const color = level === undefined ? PLOT_COLOR : LEVEL_STROKE[level];
  const points = cpu.map(({ average, t }) => ({ t, value: average }));
  const box = { ceiling: 100, from, height, to: now, width: SPARK_WIDTH };
  const reading = `CPU over the last ${String(hours)} h${latest === undefined ? '' : `, ${String(Math.round(latest))}% at the newest sample`}`;
  const label = level === undefined ? reading : `${reading}, ${level}`;
  return (
    <div
      aria-label={label}
      className={cn('relative w-full', dimmed && 'opacity-60')}
      data-cpu-level={level}
      role="img"
      style={{ height }}
    >
      <PlotGradient color={color} id={fill} />
      <svg
        aria-hidden="true"
        className="block size-full overflow-visible"
        preserveAspectRatio="none"
        viewBox={`0 0 ${String(SPARK_WIDTH)} ${String(height)}`}
      >
        <path d={sparklineAreaPath(points, gaps, box)} fill={`url(#${fill})`} />
        <path
          d={sparklinePath(points, gaps, box)}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.25}
          style={{ vectorEffect: 'non-scaling-stroke' }}
        />
      </svg>
    </div>
  );
}

// A tile's CPU over the last six hours, the Fleet rows' window, colored by its
// CPU Condition only.
function TileSparkline({
  from,
  now,
  tile,
}: {
  from: number;
  now: number;
  tile: SystemTile<TileGlance>;
}) {
  return (
    <div className="my-1">
      <CpuSparkline
        dimmed={tile.asleep}
        from={from}
        gaps={tile.lane.gaps}
        hours={TILE_HISTORY_MS / 3_600_000}
        latest={tile.lane.latest?.cpuBusyPercent}
        level={cpuTraceLevel(tile)}
        now={now}
        points={tile.lane.cpu}
      />
    </div>
  );
}

// What the System's state is in words: its worst alert or warning with its
// subject and the count of the others, else its tileStatus words ("Healthy",
// "Not reporting", "1 Service unknown", "Asleep 20 h", "No Report yet" or
// "Unpaired"), then the dashed pill for evidence that does not confirm a
// failure. An unpaired System's tile names none of its items.
function TileStatus({ now, tile }: { now: number; tile: SystemTile<TileGlance> }) {
  const { items, lane } = tile;
  if (namedItem(items, lane.status) !== undefined) {
    return (
      <p className="text-[13px] leading-tight wrap-anywhere">
        <AttentionStatus items={items} showSubject status={lane.status} />
      </p>
    );
  }
  const { unconfirmed } = laneSummary(items);
  const unpaired = lane.status === 'unpaired';
  return (
    <p className="text-[13px] leading-tight">
      <span
        className={cn(
          unpaired ? STATUS_COLOR.unpaired : 'text-muted-foreground',
          unpaired && 'text-xs',
        )}
      >
        {tileStatus(tile, now).words}
      </span>
      {unconfirmed > 0 && !unpaired && <UnconfirmedPill count={unconfirmed} plus={false} />}
    </p>
  );
}

// The status slot, labelled so a screen reader tells the states apart: the
// tileStatus mark, the worst alert or warning, else asleep as a moon, else the
// healthy circle, else an unknown ring labelled with the status words.
function StatusSlot({ now, tile }: { now: number; tile: SystemTile<TileGlance> }) {
  const { mark, words } = tileStatus(tile, now);
  if (mark === 'asleep') {
    return (
      <span aria-label="Asleep" className="flex-none text-muted-foreground" role="img">
        <Moon aria-hidden="true" className="size-3" />
      </span>
    );
  }
  if (mark === 'alert' || mark === 'warning') {
    return (
      <span aria-label={mark === 'alert' ? 'Alert' : 'Warning'} role="img">
        <ConditionGlyph kind={mark} />
      </span>
    );
  }
  return (
    <span aria-label={mark === 'up' ? 'Healthy' : words} role="img">
      <ConditionGlyph kind={mark === 'up' ? 'cleared' : 'unknown'} />
    </span>
  );
}

// The tile's top-right: the time left on a silence with a crossed-out bell, else
// the short time since Last seen, or "Never seen". Screen readers get the long form.
function TileCorner({ lane, now }: { lane: SystemGlance; now: number }) {
  const corner = 'flex-none text-xs whitespace-nowrap text-muted-foreground tabular-nums';
  if (lane.silencedUntil !== undefined) {
    const left = silenceLeft(now, lane.silencedUntil);
    return (
      <span
        aria-label={`Alerts silenced, ${left} left`}
        className={cn(corner, 'inline-flex items-center gap-1')}
        role="img"
      >
        <BellOff aria-hidden="true" className="size-3" />
        {left}
      </span>
    );
  }
  if (lane.lastSeenAt === undefined) {
    return <span className={corner}>Never seen</span>;
  }
  const age = formatSpanShort(now - lane.lastSeenAt);
  return (
    <span className={corner}>
      <span className="sr-only">{`Last seen ${age} ago`}</span>
      <span aria-hidden="true">{age}</span>
    </span>
  );
}

// The Systems as tiles, in the order given, two across on a phone and as many
// as fit from `sm`, seven at 1440 px: each links to its System and shows its
// health, its CPU since `from`, its Mem and Disk meters, its Services up, and
// how many of the `running` Sessions run on it.
export function FleetTiles({
  from,
  now,
  running = [],
  tiles,
}: {
  from: number;
  now: number;
  running?: readonly SessionKey[];
  tiles: readonly SystemTile<TileGlance>[];
}) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-3">
      {tiles.map((tile) => (
        <Link
          className={cn(
            'flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5 hover:border-muted-foreground',
            tile.level === 'alert' && 'border-status-critical/75',
            tile.level === 'warning' && 'border-status-serious/60',
            tile.asleep || tile.lane.status === 'unpaired' ? 'bg-muted/30' : 'card-surface',
          )}
          key={tile.lane.name}
          params={{ name: tile.lane.name }}
          to="/systems/$name"
        >
          <div className="flex items-center gap-1.5">
            <h3
              className={cn(
                'flex min-w-0 flex-1 items-center gap-1.5 text-[15px] font-semibold',
                tile.asleep && 'text-muted-foreground',
              )}
            >
              <StatusSlot now={now} tile={tile} />
              <span className="min-w-0 truncate" title={tile.lane.name}>
                {tile.lane.name}
              </span>
            </h3>
            <TileCorner lane={tile.lane} now={now} />
          </div>
          <TileStatus now={now} tile={tile} />
          {tile.lane.lastSeenAt !== undefined && (
            <TileSparkline from={from} now={now} tile={tile} />
          )}
          <TileMeters now={now} tile={tile} />
          <TileFooter running={runningChip(running, tile.lane.name)} tile={tile} />
        </Link>
      ))}
    </div>
  );
}

// The tile's last line: its Services up, and how many Sessions run on it, in
// their Harness's color when they share one that has a color and in the
// neutral chip color otherwise. Neither shows when there is none.
function TileFooter({
  running,
  tile,
}: {
  running: ReturnType<typeof runningChip>;
  tile: SystemTile<TileGlance>;
}) {
  const { services } = tile.lane;
  if (services.total === 0 && running === undefined) {
    return null;
  }
  const color = running?.harness === undefined ? undefined : ownHarnessColor(running.harness);
  return (
    <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      {services.total > 0 && (
        <p className="text-xs text-muted-foreground tabular-nums">
          Services {services.up}/{services.total}
        </p>
      )}
      {running !== undefined && (
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs whitespace-nowrap tabular-nums',
            color === undefined && 'bg-secondary text-muted-foreground',
          )}
          data-harness={running.harness}
          style={
            color === undefined
              ? undefined
              : { background: `color-mix(in srgb, ${color} 16%, transparent)`, color }
          }
        >
          {running.count} running
        </span>
      )}
    </div>
  );
}
