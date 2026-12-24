import type { ConditionLevel, LimitKind } from '@heimdall/schema';
import { useMemo } from 'react';
import type { ReactNode } from 'react';

import { limitText } from '../lib/limit-kinds.ts';
import { labelPlaces, ladderScale } from '../lib/limit-ladder.ts';
import type { LadderLane, LadderMark } from '../lib/limit-ladder.ts';
import { capitalized } from '../lib/limit-words.ts';
import { cn } from '../lib/utils.ts';
import { ConditionGlyph } from './condition-glyph.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { TimeAxis } from './time-axis.tsx';

const INK: Record<ConditionLevel, string> = {
  alert: 'text-status-critical',
  note: 'text-status-warning',
  warning: 'text-status-serious',
};

const LEVEL_WORDS = [
  { label: 'Note', level: 'note' },
  { label: 'Warning', level: 'warning' },
  { label: 'Alert', level: 'alert' },
] as const;

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

type Drawn = LadderMark & { at: number };

const isDrawn = (value: number, to: number) => Number.isFinite(value) && value >= 0 && value <= to;

// Text under the track, held inside it: centred on a mark in the middle, and drawn
// in as the mark nears an end.
function Under({
  at,
  children,
  className,
  top,
}: {
  at: number;
  children: ReactNode;
  className: string;
  top: number;
}) {
  return (
    <span
      className={cn('absolute whitespace-nowrap', className)}
      style={{ left: `${String(at)}%`, top, transform: `translateX(-${String(at)}%)` }}
    >
      {children}
    </span>
  );
}

// The figures over the marks, spread so that none covers the next, each tied to
// its mark by a fine line where it had to move. `width` is the narrowest track
// this copy is shown on.
function Figures({
  className,
  marks,
  width,
}: {
  className: string;
  marks: readonly Drawn[];
  width: number;
}) {
  const places = labelPlaces(
    marks.map(({ at, value }) => ({ at, text: NUMBER.format(value) })),
    width,
  );
  return (
    <div className={cn('absolute inset-x-0 top-0 h-7', className)}>
      <svg
        className="absolute inset-0 size-full overflow-visible stroke-muted-foreground"
        preserveAspectRatio="none"
        viewBox="0 0 100 28"
      >
        {marks.map(({ at, level }, i) =>
          Math.abs(places[i]! - at) > 1.5 ? (
            <line
              key={level}
              vectorEffect="non-scaling-stroke"
              x1={places[i]}
              x2={at}
              y1="18"
              y2="28"
            />
          ) : null,
        )}
      </svg>
      {marks.map(({ isConflicting, isDraft, level, value }, i) => (
        <span
          className={cn(
            'absolute top-0 inline-flex -translate-x-1/2 items-center gap-1 text-xs leading-4 font-semibold tabular-nums',
            isConflicting ? 'text-status-serious-text' : 'text-foreground',
          )}
          key={level}
          style={{ left: `${String(places[i]!)}%` }}
        >
          <ConditionGlyph isDraft={isDraft} kind={level} />
          {NUMBER.format(value)}
        </span>
      ))}
    </div>
  );
}

// What one lane says to a screen reader.
const laneText = (
  kind: LimitKind,
  { conflict, marks }: LadderLane,
  { draftWord }: { draftWord: string },
): string => {
  const said = marks.map(({ active, isDraft, level, value }) => {
    const field = `${kind}.${level}`;
    const shown = `${level} ${limitText(field, value)}`;
    return isDraft && active !== undefined
      ? `${shown} ${draftWord}, active ${limitText(field, active)}`
      : shown;
  });
  return `${said.join('; ')}.${conflict === undefined ? '' : ` ${conflict.text}.`}`;
};

function Track({ lane: { conflict, marks }, to }: { lane: LadderLane; to: number }) {
  const at = (value: number) => (Math.min(to, Math.max(0, value)) / to) * 100;
  const drawn = marks.flatMap((mark): Drawn[] =>
    isDrawn(mark.value, to) ? [{ ...mark, at: at(mark.value) }] : [],
  );
  const active = marks.flatMap(({ active: value, level }) =>
    value === undefined || !isDrawn(value, to) ? [] : [{ at: at(value), level, value }],
  );
  // The line at an active value ends above the words of a conflict, and its label
  // stands clear of both and of the brackets.
  const lineEnd = conflict === undefined ? 58 : 60;
  const labelTop = conflict === undefined ? 61 : 83;
  return (
    <div
      aria-hidden="true"
      className="@container relative mx-2"
      style={{ height: 52 + (conflict === undefined ? 0 : 28) + (active.length === 0 ? 0 : 25) }}
    >
      <Figures className="@min-[30rem]:hidden" marks={drawn} width={250} />
      <Figures className="@max-[30rem]:hidden" marks={drawn} width={480} />
      {drawn.map(({ at: x, isDraft, level, recovery }) => {
        const from = at(recovery);
        return (
          <div
            className={cn('absolute top-[29px] h-[25px]', INK[level])}
            key={level}
            style={{ left: `${String(from)}%`, width: `${String(x - from)}%` }}
          >
            <div className="h-[17px] bg-current opacity-25" />
            <div
              className={cn(
                'absolute inset-x-0 bottom-0 h-2 border-2 border-t-0 border-current',
                isDraft && 'border-dashed',
              )}
            />
          </div>
        );
      })}
      <div className="absolute inset-x-0 top-[37px] h-0.5 -translate-y-1/2 bg-plot" />
      {active.map(({ at: x, level }) => (
        <div
          className="absolute top-[27px] w-0.5 -translate-x-1/2 bg-foreground"
          key={level}
          style={{ height: lineEnd - 27, left: `${String(x)}%` }}
        />
      ))}
      {drawn.map(({ at: x, isDraft, level }) => (
        <span
          className="absolute top-[37px] -translate-1/2"
          data-ladder-mark={isDraft ? 'draft' : 'active'}
          key={level}
          style={{ left: `${String(x)}%` }}
        >
          <ConditionGlyph
            className={cn(
              'block size-3 overflow-visible',
              // The card's own color parts a solid mark from the track behind it.
              !isDraft && 'stroke-card stroke-[3] [paint-order:stroke]',
            )}
            isDraft={isDraft}
            kind={level}
          />
        </span>
      ))}
      {conflict !== undefined && (
        <>
          <div
            className="absolute top-[56px] h-1.5 border-[1.5px] border-t-0 border-foreground"
            style={{
              left: `${String(at(conflict.from))}%`,
              width: `${String(at(conflict.to) - at(conflict.from))}%`,
            }}
          />
          <Under
            at={(at(conflict.from) + at(conflict.to)) / 2}
            className="bg-card text-xs leading-4 font-semibold text-status-serious-text"
            top={63}
          >
            {conflict.text}
          </Under>
        </>
      )}
      {active.length > 0 && (
        <Under
          at={active.reduce((sum, each) => sum + each.at, 0) / active.length}
          className="text-xs leading-4 text-muted-foreground"
          top={labelTop}
        >
          active {active.map(({ level, value }) => `${level} ${NUMBER.format(value)}`).join(', ')}
        </Under>
      )}
    </div>
  );
}

const Swatch = ({ children, label }: { children: ReactNode; label: string }) => (
  <li className="inline-flex items-center gap-1.5">
    {children}
    {label}
  </li>
);

type DraftWord = 'Draft' | 'Requested';
type LadderKind = 'clock' | 'disk';

const useScale = (kind: LadderKind, lanes: readonly LadderLane[]) =>
  useMemo(
    () =>
      ladderScale(
        kind,
        lanes.flatMap(({ marks }) =>
          marks.flatMap(({ active, value }) => (active === undefined ? [value] : [active, value])),
        ),
      ),
    [kind, lanes],
  );

function Lane({
  draftWord,
  kind,
  lane,
  to,
}: {
  draftWord: DraftWord;
  kind: LadderKind;
  lane: LadderLane;
  to: number;
}) {
  return (
    <>
      <p className="sr-only">
        {laneText(kind, lane, {
          draftWord: draftWord === 'Draft' ? 'not applied' : 'requested',
        })}
      </p>
      <Track lane={lane} to={to} />
      {lane.marginConflict !== undefined && (
        <p className="pt-1 text-xs">
          <StatusLabel mark="warning">{capitalized(lane.marginConflict)}</StatusLabel>
        </p>
      )}
    </>
  );
}

const Axis = ({ ticks, to }: ReturnType<typeof ladderScale>) => (
  <div aria-hidden="true" className="mx-2 mt-1">
    <TimeAxis bare marked ticks={ticks} window={{ from: 0, to }} />
  </div>
);

// The drafted limits of the fleet default or of one System on their scale, beside the
// fields, whose labels name each mark.
export function DraftLadder({ kind, lane }: { kind: LadderKind; lane: LadderLane }) {
  const scale = useScale(
    kind,
    useMemo(() => [lane], [lane]),
  );
  return (
    <div>
      <Lane draftWord="Draft" kind={kind} lane={lane} to={scale.to} />
      <Axis {...scale} />
    </div>
  );
}

export type LadderRow = { lane: LadderLane; name: string; note: string | undefined };

// The limits of one kind on its own scale, one lane for the fleet default and one
// for each System shown: a mark where each level begins, a bracket back to where it
// recovers, a dashed mark for a requested value, and a line where the Hub judges until
// that is in use.
export function LimitLadder({
  kind,
  margin,
  rows,
}: {
  kind: LadderKind;
  // The recovery margin every lane shares, or undefined where they differ.
  margin: number | undefined;
  rows: readonly LadderRow[];
}) {
  const scale = useScale(
    kind,
    useMemo(() => rows.map(({ lane }) => lane), [rows]),
  );
  const isRequested = rows.some(({ lane }) => lane.marks.some(({ isDraft }) => isDraft));
  const unit = { clock: 'second', disk: 'point' }[kind];
  return (
    <div>
      <ul className="space-y-3">
        {rows.map(({ lane, name, note }) => (
          <li key={lane.system ?? name}>
            <p className="pb-1 text-xs wrap-anywhere text-muted-foreground">
              <b className="mr-1 font-semibold text-foreground">{name}</b> {note}
            </p>
            <Lane draftWord="Requested" kind={kind} lane={lane} to={scale.to} />
          </li>
        ))}
      </ul>
      <Axis {...scale} />
      <ul
        aria-hidden="true"
        className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
      >
        {LEVEL_WORDS.map(({ label, level }) => (
          <Swatch key={level} label={label}>
            <ConditionGlyph kind={level} />
          </Swatch>
        ))}
        <Swatch
          label={
            margin === undefined
              ? 'Recovery'
              : `Recovery, ${NUMBER.format(margin)} ${margin === 1 ? unit : `${unit}s`}`
          }
        >
          <span className="relative h-3 w-6">
            <span className="absolute inset-x-0 top-0 h-2 bg-plot opacity-25" />
            <span className="absolute inset-x-0 bottom-0 h-1.5 border-2 border-t-0 border-plot" />
          </span>
        </Swatch>
        {isRequested && (
          <>
            <Swatch label="Requested">
              <span className="size-[11px] rounded-[2px] border-[1.6px] border-dashed border-foreground" />
            </Swatch>
            <Swatch label="Active now">
              <span className="h-3 w-0.5 bg-foreground" />
            </Swatch>
          </>
        )}
      </ul>
    </div>
  );
}
