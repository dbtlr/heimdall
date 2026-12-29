import { SystemPurgeStartedSchema } from '@heimdall/schema';
import type { PurgeScope, SystemPurgePreview, SystemPurgeStarted } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Selection } from '../lib/collectors.ts';
import { agoText } from '../lib/hub-passes.ts';
import { controlState } from '../lib/operator.ts';
import type { Sent } from '../lib/operator.ts';
import {
  byText,
  filesText,
  historyTexts,
  isPurging,
  purgeOf,
  sessionsText,
  vitalsRows,
  countOf,
} from '../lib/purging.ts';
import { isLoadRunning } from '../lib/refresh.ts';
import { offsetText, sizeText } from '../lib/size.ts';
import { formatSpanShort } from '../lib/time.ts';
import { usePurgePreview } from '../lib/use-purge-preview.ts';
import { cn } from '../lib/utils.ts';
import type { ChangedBy, CollectorsRead } from '../server/collectors-types.ts';
import { browser } from './auto-refresh.tsx';
import { BackToCollectors, Fact, OpenSystem } from './collector-parts.tsx';
import { DateTime } from './date-time.tsx';
import { useOperator } from './operator.tsx';
import { PairingCodeSection, withdrawAnchor } from './pairing-codes.tsx';
import type { PairingCodes } from './pairing-codes.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { Inspector, InspectorPart, RestBar } from './patterns/list-inspector.tsx';
import { notify } from './patterns/notice.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';
import { Checkbox } from './ui/checkbox.tsx';
import { Field, FieldDescription, FieldLabel } from './ui/field.tsx';

const PURGE_SYSTEM = 'purge_system';

// How soon after the question a press cannot be an answer to it.
const DOUBLE_PRESS_MS = 400;

// How often the page is read again while a purge runs.
const PURGING_EVERY_MS = 2000;

// Whether the page shows `shown` as a System that sends nothing any more: unpaired with
// its history, or purged. One that only waits for its first code is new.
export const isRetired = (read: CollectorsRead, { name, purged, row }: Selection): boolean =>
  row === undefined
    ? purged !== undefined || purgeOf(read, name) !== undefined
    : row.pairedAt === undefined;

// "14 Nov 13:40 by desk browser"
function Made({ made }: { made: { at: number; by: ChangedBy } | undefined }) {
  return made === undefined ? (
    'Not recorded'
  ) : (
    <>
      <DateTime at={made.at} format="date" /> <DateTime at={made.at} format="clock" />{' '}
      {byText(made.by)}
    </>
  );
}

const Span = ({ from, now, to }: { from: number; now: number; to: number }) => (
  <>
    <DateTime at={from} format="date" now={now} /> to <DateTime at={to} format="date" now={now} />
  </>
);

const notPurged = (detail: ReactNode): Outcome => ({
  detail: <span className="text-foreground">{detail}</span>,
  kind: 'failed',
  text: <span className="font-semibold">Not purged.</span>,
});

// What a System holds that never sent more than its name and state.
const LITTLE = 'What its Collector last reported';

type Row = { isDeleted: boolean; what: ReactNode };

const fate =
  (isDeleted: boolean) =>
  (what: ReactNode): Row => ({ isDeleted, what });

const monitoringOf = (monitoring: SystemPurgePreview['monitoring'], now: number): ReactNode[] =>
  monitoring === null
    ? []
    : [
        ...(vitalsRows(monitoring) === 0
          ? []
          : [
              <>
                {countOf(vitalsRows(monitoring), 'Vitals reading')} and averages
                {monitoring.from !== null && monitoring.to !== null && (
                  <>
                    ,{' '}
                    <Span
                      from={Date.parse(monitoring.from)}
                      now={now}
                      to={Date.parse(monitoring.to)}
                    />
                  </>
                )}
              </>,
            ]),
        ...historyTexts(monitoring),
      ];

const transcriptsOf = (transcripts: SystemPurgePreview['transcripts']): string[] =>
  transcripts === null
    ? []
    : [filesText(transcripts), ...(transcripts.sessions === 0 ? [] : [sessionsText(transcripts)])];

// Everything the purge concerns and what becomes of it. The choice changes what becomes
// of the transcripts, never the rows. Later, the transcripts are all there is.
const rowsOf = (
  { monitoring, transcripts }: SystemPurgePreview,
  { isLater, now, withTranscripts }: { isLater: boolean; now: number; withTranscripts: boolean },
): Row[] => {
  const kept = transcriptsOf(transcripts);
  const goes = isLater ? kept : monitoringOf(monitoring, now);
  return [
    ...(goes.length === 0 ? [LITTLE] : goes).map(fate(true)),
    ...(isLater ? [] : kept.map(fate(withTranscripts))),
    ...['Hub capacity history', 'The record of this change'].map(fate(false)),
  ];
};

// The one list of the question. The last word of a row keeps its width, so nothing
// moves when it changes.
function Fates({ rows }: { rows: readonly Row[] }) {
  return (
    <ul className="divide-y">
      {rows.map(({ isDeleted, what }, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the rows never change places.
        <li className="flex justify-between gap-3.5 py-2" key={index}>
          <span className="min-w-0 wrap-anywhere">{what}</span>
          <span
            className={cn(
              'w-14 flex-none text-right',
              isDeleted ? 'font-semibold' : 'text-muted-foreground',
            )}
          >
            {isDeleted ? 'Deleted' : 'Kept'}
          </span>
        </li>
      ))}
    </ul>
  );
}

// The separate choice to delete the transcripts too. The whole box is the target.
function TranscriptsChoice({
  isChosen,
  onChange,
  transcripts,
}: {
  isChosen: boolean;
  onChange: (isChosen: boolean) => void;
  transcripts: NonNullable<SystemPurgePreview['transcripts']>;
}) {
  const { sessions } = transcripts;
  return (
    <Field className="relative min-h-11 flex-row gap-2.5 rounded-lg border p-3">
      <Checkbox
        checked={isChosen}
        className="relative z-10"
        onCheckedChange={(next) => onChange(next === true)}
      />
      <span className="min-w-0">
        <FieldLabel className="block pb-0 text-sm font-semibold text-foreground after:absolute after:inset-0">
          Delete its transcripts too
        </FieldLabel>
        <FieldDescription className="pt-0.5 text-[13px]">
          {sessions === 0
            ? 'No Session on Agents comes from them.'
            : `Takes ${countOf(sessions, 'Session')} and ${sessions === 1 ? 'its' : 'their'} cost out of Agents and project totals.`}
        </FieldDescription>
      </span>
    </Field>
  );
}

// Why the Hub would not purge `system` now, or would not have, by the preview it gave.
const refusalText = (
  { refusal, system }: SystemPurgePreview,
  { now, onWithdraw }: { now: number; onWithdraw: () => void },
): ReactNode => {
  switch (refusal?.kind) {
    case 'code_waiting': {
      const { issued } = refusal;
      return (
        <>
          {issued === null ? (
            `A Pairing code waits for ${system}.`
          ) : (
            <>
              {issued.by.name ?? 'The local CLI'} issued a Pairing code for {system} at{' '}
              <DateTime at={Date.parse(issued.at)} format="clock" />.
            </>
          )}{' '}
          Withdraw it first, then purge.
          <button
            className={cn(BUTTON_LOOKS.text, '-ml-2 flex underline')}
            onClick={onWithdraw}
            type="button"
          >
            Withdraw it
          </button>
        </>
      );
    }
    case 'paired': {
      return `${system} is paired again. Unpair it first, then purge.`;
    }
    case 'purge_running': {
      return (
        <>
          The Hub is purging {refusal.system}, since{' '}
          <DateTime at={Date.parse(refusal.startedAt)} format="when" now={now} />. It runs one purge
          at a time, so try again when that one has finished.
        </>
      );
    }
    default: {
      return undefined;
    }
  }
};

// The words of the red button, over the hidden ones of the other choice, so it keeps the
// size of the longer.
function PurgeWords({ name, withTranscripts }: { name: string; withTranscripts: boolean }) {
  const words = [`Purge ${name}`, 'Purge with transcripts'];
  return (
    <span
      className="grid after:invisible after:[grid-area:1/1] after:content-[attr(data-other)]"
      data-other={words[withTranscripts ? 0 : 1]}
    >
      <span className="[grid-area:1/1]">{words[withTranscripts ? 1 : 0]}</span>
    </span>
  );
}

// A System that sends nothing any more: what the Hub still holds of it, and for a browser
// that can purge it, the question that says what a purge would delete. A purge
// outlasts its request, so what the page says of it comes from the Hub's record, on every
// browser and after a reload.
export function RetiredInspector({
  children,
  codes,
  heading,
  read,
  shown: { code, name, purged, row },
}: {
  // What else the page shows of its Collector.
  children?: ReactNode;
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  read: CollectorsRead;
  shown: Selection;
}) {
  const { now } = read;
  const router = useRouter();
  const { access, send } = useOperator();
  const asked = useConfirmation();
  const [isChecking, setChecking] = useState(false);
  const [withTranscripts, setWithTranscripts] = useState(false);
  // Why the last attempt started no purge.
  const [said, setSaid] = useState<'stale' | Outcome>();
  // The purge that this page asked for or saw begin, whose end it tells.
  const [followed, setFollowed] = useState<string>();
  const [startedId, setStartedId] = useState<string>();
  const { again, preview } = usePurgePreview(name, {
    isShown: asked.isOpen,
    watched: code?.id,
  });

  const retired = read.retired.find((system) => system.name === name);
  const purge = purgeOf(read, name);
  // The latest when the question was asked, so a later one was asked for since, here with
  // an answer that was lost or by somebody else.
  const [asksAfter, setAsksAfter] = useState<string>();
  const { close, isOpen } = asked;
  const isNew = isOpen && purge !== undefined && purge.id !== asksAfter;
  if (purge !== undefined && followed !== purge.id && (purge.outcome === 'running' || isNew)) {
    setFollowed(purge.id);
  }
  useEffect(() => {
    if (isNew) {
      close(heading);
    }
  }, [close, heading, isNew]);
  const isRunning = isPurging(read, { startedId, system: name });
  // Only what a purge kept is left, so what remains to purge is the transcripts.
  const isLater = row === undefined;
  const isGone = isLater && purged === undefined;
  const isApproved = controlState(access, PURGE_SYSTEM) !== 'hidden';
  const tell = (outcome: Outcome) => notify(outcome, { about: name });

  const endedId = purge?.outcome === 'applied' && purge.id === followed ? purge.id : undefined;
  // A small purge can end, and be told, before the Hub's answer that it started.
  const toldEnd = useRef<string>(undefined);
  const tellEnd = useEffectEvent(() => {
    toldEnd.current = endedId;
    const sessions = purged?.sessions ?? 0;
    let left = '';
    if (isGone) {
      left = ' The Hub holds nothing more of it.';
    } else if (sessions > 0) {
      left = ` Its ${countOf(sessions, 'Session')} ${sessions === 1 ? 'stays' : 'stay'} on Agents.`;
    }
    tell({ kind: 'done', text: `${name} is purged.${left}` });
  });
  useEffect(() => {
    if (endedId !== undefined) {
      tellEnd();
    }
  }, [endedId]);

  useEffect(
    () =>
      isRunning
        ? browser.repeat(() => {
            if (!browser.isHidden() && !isLoadRunning(router.state)) {
              void router.invalidate();
            }
          }, PURGING_EVERY_MS)
        : undefined,
    [isRunning, router],
  );

  const ask = async () => {
    if (isChecking) {
      return;
    }
    setChecking(true);
    setSaid(undefined);
    setWithTranscripts(false);
    const fresh = await again();
    setChecking(false);
    if (fresh === undefined) {
      tell({
        kind: 'failed',
        text: `The Hub could not say what a purge of ${name} would delete. Try again in a moment.`,
      });
    } else {
      setAsksAfter(purge?.id);
      asked.open();
    }
  };
  // Without transcripts to keep there is nothing to choose, so what the Hub remembers of
  // deleted ones, their paths, goes with the rest.
  const hasNoTranscripts = preview !== undefined && preview.transcripts === null;
  const scope: PurgeScope[] = [
    ...(isLater ? [] : (['monitoring'] as const)),
    ...(isLater || withTranscripts || hasNoTranscripts ? (['transcripts'] as const) : []),
  ];
  const confirm = async (): Promise<Sent<SystemPurgeStarted>> => {
    setSaid(undefined);
    const sent = await send({
      answers: SystemPurgeStartedSchema,
      body: { review: preview?.review, scope, system: name },
      method: 'POST',
      path: '/system-purges',
    });
    if (sent.kind === 'done') {
      const { change: record } = sent.answer;
      setStartedId(record?.id);
      setFollowed(record?.id);
      if (record === null) {
        tell({ kind: 'done', text: `The Hub held nothing more of ${name} to delete.` });
      } else if (toldEnd.current !== record.id) {
        tell({ kind: 'done', text: `Purging ${name}. This goes on if you leave.` });
      }
      return sent;
    }
    setSaid(sent.kind === 'refused' && sent.code === 'review_required' ? 'stale' : outcomeOf(sent));
    if (sent.kind === 'refused') {
      await again();
      void router.invalidate();
    }
    return sent;
  };

  const whyNot =
    preview &&
    refusalText(preview, {
      now,
      onWithdraw: () => {
        close({
          get current() {
            return document.getElementById(withdrawAnchor(name));
          },
        });
      },
    });
  let outcome: Outcome | undefined;
  if (whyNot !== undefined) {
    outcome = notPurged(whyNot);
  } else if (said === 'stale') {
    outcome = notPurged(
      `${name} holds something that was not there when you reviewed it. What stands above is new. Check it, then purge.`,
    );
  } else {
    outcome = said?.kind === 'failed' ? notPurged(said.text) : said;
  }

  const label = isLater ? 'Delete its transcripts…' : `Purge ${name}…`;
  const back = <BackToCollectors name={name} />;
  let standing: Outcome | undefined;
  if (isRunning) {
    standing = {
      detail:
        'This can take a few minutes, and goes on if you leave. Nothing is deleted unless all of it is.',
      kind: 'working',
      text: `Purging ${name}…`,
    };
  } else if (purge?.outcome === 'failed') {
    standing = notPurged(purge.reason ?? 'The purge failed, so nothing was deleted.');
  }

  const facts = isLater ? (
    <>
      <Fact label="Purged">
        <Made made={purged?.purged ?? (purge?.outcome === 'applied' ? purge : undefined)} />
      </Fact>
      <Fact label="Still kept">
        {purged === undefined ? 'No history or transcripts' : filesText(purged)}
      </Fact>
    </>
  ) : (
    <>
      <Fact label="Unpaired">
        <Made made={retired?.unpaired} />
      </Fact>
      <Fact label="History">
        {retired?.history === undefined ? 'No Vitals' : <Span {...retired.history} now={now} />}
      </Fact>
    </>
  );

  return (
    <Inspector
      back={back}
      bar={
        <RestBar
          back={isRunning ? undefined : back}
          isNews={purge !== undefined && purge.id === followed}
          isWide
          operation={PURGE_SYSTEM}
          outcome={standing}
          trigger={
            isRunning || isGone
              ? undefined
              : {
                  isHeld: isChecking,
                  label,
                  onOpen: () => {
                    void ask();
                  },
                  ref: asked.trigger.ref,
                }
          }
        />
      }
      heading={heading}
      isPlain
      link={row !== undefined && <OpenSystem name={name} />}
      title={name}
    >
      <InspectorPart>
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3">
          {facts}
          {row !== undefined && (
            <>
              <Fact label="Collector" mono={row.version !== undefined}>
                {row.version ?? 'Version unknown'}
              </Fact>
              <Fact label="Last seen">
                {row.lastSeenAt === undefined ? 'Never' : agoText(row.lastSeenAt, now)}
              </Fact>
              {row.clockOffsetMs !== undefined && (
                <Fact label="Clock offset">{offsetText(row.clockOffsetMs)}</Fact>
              )}
              {row.spool !== undefined && (
                <Fact label="Transcripts waiting">
                  {row.spool.bytes === 0 ? 'None' : sizeText(row.spool.bytes)}
                </Fact>
              )}
            </>
          )}
          {code !== undefined && (
            <Fact label="Pairing code">
              Waiting, expires in {formatSpanShort(Math.max(0, code.expiresAt - now))}
            </Fact>
          )}
        </dl>
      </InspectorPart>
      {!isRunning && (
        // The edge that this inspector gives its own parts, for the parts it shares.
        <div
          className={cn(
            '[--inset:1rem]',
            (isApproved || (children !== undefined && children !== false)) && 'border-t',
          )}
        >
          <PairingCodeSection
            codes={codes}
            heading={heading}
            isFirst
            isLast={children === undefined || children === false}
            read={read}
            system={name}
          />
          {children}
        </div>
      )}
      {preview !== undefined && (
        <Confirmation
          asked={asked}
          confirm={
            isLater ? (
              `Delete ${name}’s transcripts`
            ) : (
              <PurgeWords name={name} withTranscripts={withTranscripts} />
            )
          }
          lead={<p>This cannot be undone.</p>}
          onConfirm={confirm}
          operation={PURGE_SYSTEM}
          outcome={outcome}
          returnTo={heading}
          settlesMs={DOUBLE_PRESS_MS}
          title={isLater ? `Delete ${name}’s transcripts?` : `Purge ${name}?`}
        >
          <div className="space-y-3">
            {!isLater && preview.transcripts !== null && (
              <TranscriptsChoice
                isChosen={withTranscripts}
                onChange={setWithTranscripts}
                transcripts={preview.transcripts}
              />
            )}
            <Fates rows={rowsOf(preview, { isLater, now, withTranscripts })} />
          </div>
        </Confirmation>
      )}
    </Inspector>
  );
}
