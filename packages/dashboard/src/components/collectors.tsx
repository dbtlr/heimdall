import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  collectorGroups,
  collectorState,
  collectorsSummary,
  firstReportText,
  leadReason,
  rowDetail,
  rowStatus,
  systemNamed,
} from '../lib/collectors.ts';
import type { CollectorGroup, Selection } from '../lib/collectors.ts';
import { agoText } from '../lib/hub-passes.ts';
import type { Phrase } from '../lib/phrase.ts';
import { countOf } from '../lib/purging.ts';
import { offsetText, sizeText } from '../lib/size.ts';
import { formatSpanShort } from '../lib/time.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorUsage } from '../server/collector-usage-types.ts';
import type {
  CollectorRow,
  CollectorsRead,
  NewSystemCode,
  PurgedSystem,
} from '../server/collectors-types.ts';
import { BackToCollectors, collectorAnchor, Fact, OpenSystem } from './collector-parts.tsx';
import { CollectorUsageSection } from './collector-usage.tsx';
import { PhraseText } from './date-time.tsx';
import { EmptyFleetScene } from './fleet-scenes.tsx';
import { PairingCodeSection, useNewSystem, usePairingCodes } from './pairing-codes.tsx';
import type { PairingCodes } from './pairing-codes.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { isRetired, RetiredInspector } from './retired-inspector.tsx';
import { UnpairedLine, UnpairSystem, useUnpairing } from './unpair-system.tsx';

const GROUP_HEADING = 'px-4 pt-3 pb-1 text-[13px] font-semibold text-muted-foreground';
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto_16px] items-baseline gap-x-2 gap-y-0.5 px-4 py-2.5';

const expiresIn = (expiresAt: number, now: number) =>
  `expires in ${formatSpanShort(Math.max(0, expiresAt - now))}`;

// One System in the list: a link that selects it, with its name, what `children` say of
// it, and a chevron in a column of its own, since the row opens an inspector.
function ListRow({
  children,
  name,
  selected,
}: {
  children: ReactNode;
  name: string;
  selected: boolean;
}) {
  const wide = useDesktopWide();
  return (
    <li className="border-t">
      <Link
        // The router marks the row the address selects as the page; the
        // default selection, which the address does not name, is marked here.
        aria-current={selected ? 'true' : undefined}
        className={cn(
          ROW,
          'min-h-11 border-l-2 border-l-transparent hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          selected && 'lg:border-l-select lg:bg-select/15',
        )}
        id={collectorAnchor(name)}
        // A phone opens the Collector as its own view, from the top; desktop
        // keeps the list where it was beside the inspector.
        resetScroll={wide !== true}
        // The process chart's range and the viewer's zone stay as they were.
        search={(previous) => ({ ...previous, system: name })}
        to="/collectors"
      >
        <span
          className={cn('text-sm wrap-anywhere text-foreground', selected && 'lg:font-semibold')}
        >
          {name}
        </span>
        {children}
        <ChevronRight
          aria-hidden="true"
          className="col-start-3 row-start-1 size-4 self-center text-muted-foreground"
        />
      </Link>
    </li>
  );
}

// A Collector's row: its evidence on the left, its status and version on the right.
function CollectorListRow({
  now,
  row,
  selected,
}: {
  now: number;
  row: CollectorRow;
  selected: boolean;
}) {
  const { mark, words } = rowStatus(row, now);
  return (
    <ListRow name={row.name} selected={selected}>
      <span className="text-right text-[13px]">
        <StatusLabel mark={mark}>
          <PhraseText phrase={words} />
        </StatusLabel>
      </span>
      <span className="text-xs text-muted-foreground">
        <PhraseText phrase={rowDetail(row, now)} />
      </span>
      <span className="text-right font-mono text-xs text-muted-foreground">
        {row.version ?? (row.pairedAt === undefined ? '' : 'version unknown')}
      </span>
    </ListRow>
  );
}

// A row for a System that waits on its code, with what the Hub already holds of it.
function CodeListRow({
  code,
  held,
  now,
  selected,
}: {
  code: NewSystemCode;
  held: Selection;
  now: number;
  selected: boolean;
}) {
  let what = 'New System';
  if (held.row !== undefined) {
    what = 'Unpaired, history kept';
  } else if (held.purged !== undefined) {
    what = 'Purged, transcripts kept';
  }
  return (
    <ListRow name={code.system} selected={selected}>
      <span className="text-right text-[13px]">{expiresIn(code.expiresAt, now)}</span>
      <span className="text-xs text-muted-foreground">{what}</span>
    </ListRow>
  );
}

// A row for a System whose transcripts a purge kept.
function PurgedListRow({ selected, system }: { selected: boolean; system: PurgedSystem }) {
  const { bytes, files, name, sessions } = system;
  return (
    <ListRow name={name} selected={selected}>
      <span className="text-right text-[13px] text-muted-foreground tabular-nums">
        {sizeText(bytes)}
      </span>
      <span className="text-xs text-muted-foreground">
        {sessions === 0
          ? `${countOf(files, 'transcript')} kept`
          : `${countOf(sessions, 'Session')} still ${sessions === 1 ? 'counts' : 'count'} on Agents`}
      </span>
    </ListRow>
  );
}

function GroupRows({
  group,
  read,
  selected,
}: {
  group: CollectorGroup;
  read: CollectorsRead;
  selected: string | undefined;
}) {
  const { now } = read;
  switch (group.key) {
    case 'codes': {
      return group.codes.map((code) => (
        <CodeListRow
          code={code}
          held={systemNamed(read, code.system)}
          key={code.system}
          now={now}
          selected={code.system === selected}
        />
      ));
    }
    case 'purged': {
      return group.systems.map((system) => (
        <PurgedListRow key={system.name} selected={system.name === selected} system={system} />
      ));
    }
    default: {
      return group.rows.map((row) => (
        <CollectorListRow key={row.name} now={now} row={row} selected={row.name === selected} />
      ));
    }
  }
}

function Group({
  group,
  read,
  selected,
}: {
  group: CollectorGroup;
  read: CollectorsRead;
  selected: string | undefined;
}) {
  const id = `collectors-${group.key}`;
  return (
    <section aria-labelledby={id}>
      <h2 className={GROUP_HEADING} id={id}>
        {group.title}
      </h2>
      <ul>
        <GroupRows group={group} read={read} selected={selected} />
      </ul>
    </section>
  );
}

type Step = { label: string; value: Phrase; done: boolean };

// The step of a code that waits for a System without a token. `isHere` is
// whether the page still shows the code itself.
const codeStep = (
  { expiresAt }: NewSystemCode,
  { isHere, now }: { isHere: boolean; now: number },
): Step => ({
  done: false,
  label: 'Pairing code',
  value: [
    `Waiting, ${expiresIn(expiresAt, now)}, at `,
    { at: expiresAt, format: 'clock' },
    isHere ? '.' : '. The code was shown once.',
  ],
});

// The current pairing's steps, oldest first, with a waiting replacement last.
const stepsOf = (row: CollectorRow, now: number): Step[] => {
  const steps: Step[] = [];
  if (row.pairedAt !== undefined) {
    steps.push({
      done: true,
      label: 'Paired',
      value: [{ at: row.pairedAt, format: 'dated', now }],
    });
  }
  if (row.firstReport !== undefined) {
    steps.push({
      done: row.firstReport.kind === 'at',
      label: 'First accepted Report',
      value: firstReportText(row.firstReport, now),
    });
  }
  if (row.firstReport?.kind !== 'pending') {
    steps.push({
      done: row.lastReportAt !== undefined,
      label: 'Last accepted Report',
      value: row.lastReportAt === undefined ? ['None recorded'] : [agoText(row.lastReportAt, now)],
    });
  }
  if (row.replacementExpiresAt !== undefined) {
    steps.push({
      done: false,
      label: 'Replacement code',
      value: [
        `Waiting, ${expiresIn(row.replacementExpiresAt, now)}. The current token works until the code is redeemed.`,
      ],
    });
  }
  return steps;
};

// The pairing's steps joined by a fine rule: a filled dot for a step that
// happened, a hollow ring for one waiting or unknown.
function Timeline({ steps }: { steps: Step[] }) {
  return (
    <ol className="px-4 pt-1 pb-3 sm:px-5">
      {steps.map((step, i) => (
        <li
          className="relative grid grid-cols-[14px_minmax(0,9.5rem)_minmax(0,1fr)] gap-x-3 py-1.5 text-sm"
          key={step.label}
        >
          {i < steps.length - 1 && (
            <span
              aria-hidden="true"
              className="absolute top-[18px] bottom-[-6px] left-[5px] w-px bg-muted-foreground/50"
            />
          )}
          <span
            aria-hidden="true"
            className={cn(
              'relative mt-[5px] size-[11px] rounded-full',
              step.done ? 'bg-muted-foreground' : 'border-[1.6px] border-muted-foreground bg-card',
            )}
          />
          <span className="text-muted-foreground">{step.label}</span>
          <span className={cn(!step.done && 'text-foreground')}>
            <PhraseText phrase={step.value} />
          </span>
        </li>
      ))}
    </ol>
  );
}

const spoolText = (row: CollectorRow, now: number) => {
  if (row.spool === undefined) {
    return 'Not reported';
  }
  if (row.spool.bytes === 0) {
    return 'None';
  }
  const oldest =
    row.spool.oldestAt === undefined ? '' : `, oldest ${agoText(row.spool.oldestAt, now)}`;
  return `${sizeText(row.spool.bytes)}${oldest}`;
};

function Facts({ now, row }: { now: number; row: CollectorRow }) {
  const platform = [row.platform, row.arch].filter((part) => part !== undefined).join(' ');
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 pt-2 pb-4 sm:px-5">
      <Fact label="Collector" mono={row.version !== undefined}>
        {row.version === undefined
          ? 'Version unknown'
          : [row.version, platform].filter(Boolean).join(' · ')}
      </Fact>
      <Fact label="Last seen">
        {row.lastSeenAt === undefined ? 'Never' : agoText(row.lastSeenAt, now)}
      </Fact>
      <Fact label="Clock offset">
        {row.clockOffsetMs === undefined || row.clockOffsetAt === undefined
          ? 'Unknown'
          : `${offsetText(row.clockOffsetMs)}, measured ${agoText(row.clockOffsetAt, now)}`}
      </Fact>
      <Fact label="Transcripts waiting">{spoolText(row, now)}</Fact>
    </dl>
  );
}

// Why the Collector needs a look, with a way to the Hub's intake when its
// Reports are rejected.
function Reason({ now, row }: { now: number; row: CollectorRow }) {
  const reason = leadReason(row, now);
  if (reason === undefined) {
    return null;
  }
  return (
    <p className="text-sm">
      <PhraseText phrase={reason} />
      {row.rejected !== undefined && (
        <>
          {' '}
          <Link className="text-link hover:underline" to="/hub">
            View intake
          </Link>
        </>
      )}
    </p>
  );
}

// Each part of the inspector: a card of its own on a phone, and from 1024 px
// a part of the one card, under a rule.
const PART =
  'rounded-xl border card-surface lg:rounded-none lg:border-0 lg:border-t lg:bg-transparent lg:bg-none lg:shadow-none';

// The status of the System on a phone, where its row is out of sight.
function InspectorStatus({ now, row }: { now: number; row: CollectorRow | undefined }) {
  const { mark, words } =
    row === undefined ? { mark: 'unknown' as const, words: ['Not paired'] } : rowStatus(row, now);
  return (
    <p className="text-sm lg:hidden">
      <StatusLabel mark={mark}>
        <PhraseText phrase={words} />
      </StatusLabel>
    </p>
  );
}

// The selected System: its Collector, the code it waits on, or both. From
// 1024 px it is a card beside the list; below, it is the page, with a way back
// to the list. Its Pairing code follows the timeline. Later sections, such as
// the Collector's own process, follow the facts as `children`, a card of their
// own on a phone.
function CollectorInspector({
  children,
  codes,
  heading,
  read,
  shown: { code, name, row },
  unpairing,
}: {
  children?: ReactNode;
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  read: CollectorsRead;
  shown: Selection;
  unpairing: ReturnType<typeof useUnpairing>;
}) {
  const { now } = read;
  const headingId = `collector-heading-${name}`;
  const steps = [
    ...(row === undefined ? [] : stepsOf(row, now)),
    ...(code === undefined
      ? []
      : [codeStep(code, { isHere: codes.notes.waiting?.shown !== undefined, now })]),
  ];
  return (
    <section aria-labelledby={headingId}>
      <div className="lg:hidden">
        <BackToCollectors name={name} />
      </div>
      <div className="lg:rounded-xl lg:border lg:card-surface">
        <header className="flex flex-wrap items-center justify-between gap-x-4 lg:px-5 lg:pt-2">
          <h2
            className={cn(
              'rounded-sm text-2xl font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 lg:text-base',
              row === undefined && 'lg:py-3',
            )}
            id={headingId}
            ref={heading}
            tabIndex={-1}
          >
            {name}
          </h2>
          {row !== undefined && <OpenSystem name={name} />}
        </header>
        <div className="pb-3 lg:px-5">
          <div className="space-y-1">
            <InspectorStatus now={now} row={row} />
            {row !== undefined && <Reason now={now} row={row} />}
            {row !== undefined &&
              collectorState(row, now) === 'awaiting' &&
              row.lastSeenAt !== undefined && (
                <p className="text-[13px] text-muted-foreground">
                  Last seen moves with any request under the token, but no Report has been accepted
                  since pairing.
                </p>
              )}
          </div>
          <UnpairedLine last={unpairing.last} read={read} />
        </div>
        <div className={PART}>
          {steps.length > 0 && (
            <div className="pt-2">
              <Timeline steps={steps} />
            </div>
          )}
          <PairingCodeSection
            codes={codes}
            heading={heading}
            isFirst={steps.length === 0}
            isLast={row === undefined}
            key={name}
            read={read}
            system={name}
          />
          {row !== undefined && <Facts now={now} row={row} />}
        </div>
        {children !== undefined && children !== false && (
          <div className={cn(PART, 'mt-3 lg:mt-0')}>{children}</div>
        )}
        {row !== undefined && (
          <UnpairSystem
            card={PART}
            heading={heading}
            key={name}
            now={now}
            onConfirm={async (pairingId) => {
              await codes.select(name, { isOpening: false });
              const sent = await unpairing.unpair(name, pairingId);
              // The question can leave with the pairing, and focus with it.
              if (sent.kind === 'done' && document.activeElement === document.body) {
                heading.current?.focus();
              }
              return sent;
            }}
            row={row}
          />
        )}
      </div>
    </section>
  );
}

// The phone's way back to More, which holds this page.
function BackToMore() {
  return (
    <Link className="mt-1 flex min-h-11 items-center text-sm text-link lg:hidden" to="/more">
      ‹ More
    </Link>
  );
}

// The Collectors page: one title and a summary, then the grouped list with
// the selected Collector's inspector beside it from 1024 px. Below 1024 px a
// selection in the URL opens that Collector in place of the list.
export function CollectorsContent({
  read,
  selected,
}: {
  read: CollectorsRead & { usage?: CollectorUsage | undefined };
  selected: string | undefined;
}) {
  const groups = collectorGroups(read);
  const unpairing = useUnpairing(selected);
  const codes = usePairingCodes(read, { selected, unpaired: unpairing.last?.system });
  const newSystem = useNewSystem(read, codes);
  const { system } = codes;
  // Of either inspector, since unpairing a System swaps one for the other.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = system === undefined ? undefined : systemNamed(read, system);
  // A System paired or unpaired elsewhere takes an open question with it, and the focus
  // that was there.
  const retiredNow = shown !== undefined && isRetired(read, shown);
  const before = useRef({ isRetired: retiredNow, system });
  useEffect(() => {
    const { current } = before;
    before.current = { isRetired: retiredNow, system };
    if (
      current.system === system &&
      current.isRetired !== retiredNow &&
      document.activeElement === document.body
    ) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [retiredNow, system]);
  const usage = shown?.row !== undefined && read.usage?.name === shown.name && (
    <CollectorUsageSection row={shown.row} usage={read.usage} />
  );
  // On a phone, the list shows until a System is chosen.
  const detail = system !== undefined && system === selected;
  if (system === undefined && read.collectors.length === 0 && read.newSystemCodes.length === 0) {
    return (
      <>
        <BackToMore />
        <div className="flex flex-col justify-between gap-x-4 lg:flex-row">
          <h1 className="pt-1 pb-4 text-2xl font-semibold lg:pt-6">Collectors</h1>
          {newSystem.trigger}
        </div>
        {newSystem.form !== undefined && <div className="max-w-xl pb-4">{newSystem.form}</div>}
        <EmptyFleetScene empty={{ kind: 'setup' }} heading="h2" />
      </>
    );
  }
  return (
    <>
      {!detail && <BackToMore />}
      <div className="flex flex-col justify-between gap-x-4 lg:flex-row lg:items-start">
        <div className={cn(detail && 'max-lg:sr-only')}>
          <h1 className="pt-1 pb-2 text-2xl font-semibold lg:pt-6">Collectors</h1>
          <p className="mb-5 max-w-[80ch] text-sm text-muted-foreground">
            {collectorsSummary(read)}
          </p>
        </div>
        <div className={cn('contents', detail && 'max-lg:hidden')}>{newSystem.trigger}</div>
      </div>
      {/* The form stands above the inspector, and on a phone above the list. */}
      <div className="grid items-start gap-4 lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
        {newSystem.form !== undefined && (
          <div className={cn('lg:col-start-2', detail && 'max-lg:hidden')}>{newSystem.form}</div>
        )}
        <div
          className={cn(
            'overflow-hidden rounded-xl border card-surface lg:col-start-1 lg:row-span-2 lg:row-start-1 [&_section:first-child>ul>li:first-child]:border-t',
            detail && 'max-lg:hidden',
          )}
        >
          {groups.map((group) => (
            <Group group={group} key={group.key} read={read} selected={system} />
          ))}
        </div>
        {shown !== undefined && (
          <div
            className={cn(
              'lg:col-start-2',
              newSystem.form === undefined && 'lg:row-span-2',
              !detail && 'max-lg:hidden',
            )}
          >
            {retiredNow ? (
              <RetiredInspector
                codes={codes}
                heading={heading}
                key={shown.name}
                read={read}
                shown={shown}
                unpairing={unpairing}
              >
                {usage}
              </RetiredInspector>
            ) : (
              <CollectorInspector
                codes={codes}
                heading={heading}
                read={read}
                shown={shown}
                unpairing={unpairing}
              >
                {usage}
              </CollectorInspector>
            )}
          </div>
        )}
      </div>
    </>
  );
}
