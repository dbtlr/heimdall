import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import {
  collectorGroups,
  collectorState,
  collectorsSummary,
  firstReportText,
  leadReason,
  rowDetail,
  rowStatus,
  selectedCollector,
} from '../lib/collectors.ts';
import type { CollectorGroup } from '../lib/collectors.ts';
import { agoText } from '../lib/hub-passes.ts';
import type { Phrase } from '../lib/phrase.ts';
import { offsetText, sizeText } from '../lib/size.ts';
import { formatSpanShort } from '../lib/time.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorUsage } from '../server/collector-usage-types.ts';
import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { CollectorUsageSection } from './collector-usage.tsx';
import { PhraseText } from './date-time.tsx';
import { EmptyFleetScene } from './fleet-scenes.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

// The anchor of a Collector's row, which the phone's way back names, so
// returning from a Collector puts focus back on its row.
export const collectorAnchor = (name: string) => `collector-${name}`;

const GROUP_HEADING = 'px-4 pt-3 pb-1 text-[13px] font-semibold text-muted-foreground';
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5';

const expiresIn = (expiresAt: number, now: number) =>
  `expires in ${formatSpanShort(Math.max(0, expiresAt - now))}`;

// One Collector in the list: a link that selects it, with its name and
// evidence on the left and its status and version on the right.
function CollectorListRow({
  now,
  row,
  selected,
}: {
  now: number;
  row: CollectorRow;
  selected: boolean;
}) {
  const wide = useDesktopWide();
  const { mark, words } = rowStatus(row, now);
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
        id={collectorAnchor(row.name)}
        // A phone opens the Collector as its own view, from the top; desktop
        // keeps the list where it was beside the inspector.
        resetScroll={wide !== true}
        // The process chart's range and the viewer's zone stay as they were.
        search={(previous) => ({ ...previous, system: row.name })}
        to="/collectors"
      >
        <span
          className={cn('text-sm wrap-anywhere text-foreground', selected && 'lg:font-semibold')}
        >
          {row.name}
        </span>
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
      </Link>
    </li>
  );
}

function Group({
  group,
  now,
  selected,
}: {
  group: CollectorGroup;
  now: number;
  selected: string | undefined;
}) {
  const id = `collectors-${group.key}`;
  return (
    <section aria-labelledby={id}>
      <h2 className={GROUP_HEADING} id={id}>
        {group.title}
      </h2>
      <ul>
        {group.key === 'codes'
          ? group.codes.map((code) => (
              <li className={cn(ROW, 'min-h-11 border-t')} key={code.system}>
                <span className="text-sm wrap-anywhere">{code.system}</span>
                <span className="text-right text-[13px]">{expiresIn(code.expiresAt, now)}</span>
              </li>
            ))
          : group.rows.map((row) => (
              <CollectorListRow
                key={row.name}
                now={now}
                row={row}
                selected={row.name === selected}
              />
            ))}
      </ul>
    </section>
  );
}

type Step = { label: string; value: Phrase; done: boolean };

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

function Fact({
  children,
  label,
  mono = false,
}: {
  children: ReactNode;
  label: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 text-sm', mono && 'font-mono')}>{children}</dd>
    </div>
  );
}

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

function OpenSystem({ name }: { name: string }) {
  return (
    <Link
      className="flex min-h-11 items-center text-sm text-link hover:underline"
      params={{ name }}
      to="/systems/$name"
    >
      Open System
    </Link>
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
  'rounded-xl border card-surface lg:rounded-none lg:border-0 lg:border-t lg:bg-transparent';

// The selected Collector. From 1024 px it is a card beside the list; below,
// it is the page, with a way back to the list. Later sections, such as the
// Collector's own process, follow the facts as `children`, a card of their
// own on a phone.
export function CollectorInspector({
  children,
  now,
  row,
}: {
  children?: ReactNode;
  now: number;
  row: CollectorRow;
}) {
  const { mark, words } = rowStatus(row, now);
  const headingId = `collector-heading-${row.name}`;
  return (
    <section aria-labelledby={headingId}>
      <div className="lg:hidden">
        <Link
          className="flex min-h-11 items-center text-sm text-link"
          hash={collectorAnchor(row.name)}
          to="/collectors"
        >
          ‹ Collectors
        </Link>
      </div>
      <div className="lg:rounded-xl lg:border lg:card-surface">
        <header className="flex flex-wrap items-center justify-between gap-x-4 lg:px-5 lg:pt-2">
          <h2 className="text-2xl font-semibold wrap-anywhere lg:text-base" id={headingId}>
            {row.name}
          </h2>
          <OpenSystem name={row.name} />
        </header>
        <div className="space-y-1 pb-3 lg:px-5">
          <p className="text-sm lg:hidden">
            <StatusLabel mark={mark}>
              <PhraseText phrase={words} />
            </StatusLabel>
          </p>
          <Reason now={now} row={row} />
          {collectorState(row, now) === 'awaiting' && row.lastSeenAt !== undefined && (
            <p className="text-[13px] text-muted-foreground">
              Last seen moves with any request under the token, but no Report has been accepted
              since pairing.
            </p>
          )}
        </div>
        <div className={PART}>
          <div className="pt-2">
            <Timeline steps={stepsOf(row, now)} />
          </div>
          <Facts now={now} row={row} />
        </div>
        {children !== undefined && children !== false && (
          <div className={cn(PART, 'mt-3 lg:mt-0')}>{children}</div>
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
  const row = selectedCollector(groups, selected);
  // On a phone, the list shows until a Collector is chosen.
  const detail = row !== undefined && row.name === selected;
  if (read.collectors.length === 0 && read.newSystemCodes.length === 0) {
    return (
      <>
        <BackToMore />
        <h1 className="pt-1 pb-4 text-2xl font-semibold lg:pt-6">Collectors</h1>
        <EmptyFleetScene empty={{ kind: 'setup' }} heading="h2" />
      </>
    );
  }
  return (
    <>
      {!detail && <BackToMore />}
      <div className={cn(detail && 'max-lg:sr-only')}>
        <h1 className="pt-1 pb-2 text-2xl font-semibold lg:pt-6">Collectors</h1>
        <p className="mb-5 max-w-[80ch] text-sm text-muted-foreground">{collectorsSummary(read)}</p>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div
          className={cn(
            'overflow-hidden rounded-xl border card-surface [&_section:first-child>ul>li:first-child]:border-t',
            detail && 'max-lg:hidden',
          )}
        >
          {groups.map((group) => (
            <Group group={group} key={group.key} now={read.now} selected={row?.name} />
          ))}
        </div>
        {row === undefined ? (
          <p className="hidden text-sm text-muted-foreground lg:block">
            No System is paired yet. A System appears here once its Collector redeems its code.
          </p>
        ) : (
          <div className={cn(!detail && 'max-lg:hidden')}>
            <CollectorInspector now={read.now} row={row}>
              {read.usage?.name === row.name && (
                <CollectorUsageSection row={row} usage={read.usage} />
              )}
            </CollectorInspector>
          </div>
        )}
      </div>
    </>
  );
}
