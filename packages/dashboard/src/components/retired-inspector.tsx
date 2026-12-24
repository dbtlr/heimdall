import { SystemPurgeStartedSchema } from '@heimdall/schema';
import type { PurgeScope, SystemPurgePreview, SystemPurgeStarted } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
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
import { useHubChange } from '../lib/use-hub-change.ts';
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
import { AskBar, Inspector, InspectorPart, RestBar } from './patterns/list-inspector.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { Checkbox } from './ui/checkbox.tsx';
import { Field, FieldDescription, FieldLabel } from './ui/field.tsx';
import { UnpairedLine } from './unpair-system.tsx';
import type { useUnpairing } from './unpair-system.tsx';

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

const ALWAYS_STAYS = ['Hub capacity history', 'The record of this change'];

// What a System holds that never sent more than its name and state.
const LITTLE = 'What its Collector last reported';

const goesOf = (
  { monitoring, transcripts }: SystemPurgePreview,
  { isLater, now, withTranscripts }: { isLater: boolean; now: number; withTranscripts: boolean },
): ReactNode[] => [
  ...(monitoring === null || isLater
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
      ]),
  ...(transcripts === null || !withTranscripts
    ? []
    : [
        filesText(transcripts),
        ...(transcripts.sessions === 0
          ? []
          : [`${sessionsText(transcripts)}${isLater ? ', on Agents and in project totals' : ''}`]),
      ]),
];

const staysOf = (
  { transcripts }: SystemPurgePreview,
  withTranscripts: boolean,
): readonly string[] => [
  ...(transcripts === null || withTranscripts
    ? []
    : [filesText(transcripts), ...(transcripts.sessions === 0 ? [] : [sessionsText(transcripts)])]),
  ...ALWAYS_STAYS,
];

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
    <Field
      className={cn(
        'relative min-h-11 flex-row gap-2.5 rounded-lg border p-3',
        isChosen && 'bg-secondary',
      )}
    >
      <Checkbox
        checked={isChosen}
        className="relative z-10"
        onCheckedChange={(next) => onChange(next === true)}
      />
      <span className="min-w-0">
        <FieldLabel className="block pb-0 font-semibold text-foreground after:absolute after:inset-0">
          Delete its transcripts too
        </FieldLabel>
        <FieldDescription className="pt-0.5 text-[13px]">
          Deletes {filesText(transcripts)}
          {sessions > 0 &&
            `, and takes their ${countOf(sessions, 'Session')} and cost out of Agents and project totals`}
          .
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
          <button
            className="text-link underline underline-offset-2"
            onClick={onWithdraw}
            type="button"
          >
            Withdraw it
          </button>{' '}
          first, then purge.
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

// A System that sends nothing any more: what the Hub still holds of it, and for a browser
// that can purge it, what a purge would delete, and the question before it. A purge
// outlasts its request, so what the page says of it comes from the Hub's record, on every
// browser and after a reload.
export function RetiredInspector({
  children,
  codes,
  heading,
  read,
  shown: { code, name, purged, row },
  unpairing,
}: {
  // What else the page shows of its Collector.
  children?: ReactNode;
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  read: CollectorsRead;
  shown: Selection;
  unpairing: ReturnType<typeof useUnpairing>;
}) {
  const { now } = read;
  const router = useRouter();
  const { access } = useOperator();
  const change = useHubChange();
  const asked = useConfirmation();
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  const [isChecking, setChecking] = useState(false);
  const [withTranscripts, setWithTranscripts] = useState(false);
  // What came of the last attempt, unless it started a purge.
  const [said, setSaid] = useState<'nothing' | 'stale' | 'unreadable' | Outcome>();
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
    setSaid(undefined);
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
  const isAsking = isOpen && !isNew && isApproved && preview !== undefined && !isRunning && !isGone;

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
      setSaid('unreadable');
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
    const sent = await change({
      answers: SystemPurgeStartedSchema,
      body: { review: preview?.review, scope, system: name },
      method: 'POST',
      path: '/system-purges',
    });
    if (sent.kind === 'done') {
      const { change: record } = sent.answer;
      setStartedId(record?.id);
      setFollowed(record?.id);
      setSaid(record === null ? 'nothing' : undefined);
      return sent;
    }
    setSaid(sent.kind === 'refused' && sent.code === 'review_required' ? 'stale' : outcomeOf(sent));
    if (sent.kind === 'refused') {
      await again();
      void router.invalidate();
    }
    return sent;
  };

  const withdraw = () => {
    asked.close(heading);
    setSaid(undefined);
    requestAnimationFrame(() => document.getElementById(withdrawAnchor(name))?.focus());
  };
  const whyNot =
    preview === undefined || !isAsking
      ? undefined
      : refusalText(preview, { now, onWithdraw: withdraw });
  let outcome: Outcome | undefined;
  if (whyNot !== undefined) {
    outcome = notPurged(whyNot);
  } else if (said === 'stale') {
    outcome = notPurged(
      `${name} holds something that was not there when you reviewed it. What stands above is new. Check it, then purge.`,
    );
  } else if (said === 'unreadable') {
    outcome = {
      kind: 'failed',
      text: 'The Hub could not say what a purge would delete. Try again in a moment.',
    };
  } else if (said === 'nothing') {
    outcome = { kind: 'done', text: `The Hub held nothing more of ${name} to delete.` };
  } else {
    outcome = said?.kind === 'failed' ? notPurged(said.text) : said;
  }

  const ended = (): Outcome | undefined => {
    if (purge === undefined || purge.outcome === 'running') {
      return undefined;
    }
    if (purge.outcome === 'failed') {
      return notPurged(purge.reason ?? 'The purge failed, so nothing was deleted.');
    }
    if (isGone) {
      return {
        detail: 'The Hub holds no monitoring history or transcripts of it.',
        kind: 'done',
        text: <b className="font-semibold">{name} is purged.</b>,
      };
    }
    if (purge.id !== followed || purged === undefined) {
      return undefined;
    }
    const { sessions } = purged;
    return {
      ...(sessions > 0 && {
        detail: `Its ${countOf(sessions, 'Session')} ${sessions === 1 ? 'stays' : 'stay'} on Agents.`,
      }),
      kind: 'done',
      text: <b className="font-semibold">{name} is purged.</b>,
    };
  };

  const label = isLater ? 'Delete its transcripts…' : `Purge ${name}…`;
  const back = <BackToCollectors name={name} />;
  let bar: ReactNode;
  if (isRunning) {
    bar = (
      <RestBar
        operation={PURGE_SYSTEM}
        outcome={{
          detail:
            'This can take a few minutes, and goes on if you leave. Nothing is deleted unless all of it is.',
          kind: 'working',
          text: `Purging ${name}…`,
        }}
      />
    );
  } else if (isAsking) {
    bar = <AskBar ref={setFoot} />;
  } else {
    bar = (
      <RestBar
        back={back}
        isNews={said !== undefined || (purge !== undefined && purge.id === followed)}
        isWide
        operation={PURGE_SYSTEM}
        outcome={
          isChecking
            ? { kind: 'working', text: 'Working out what this would delete…' }
            : (outcome ?? ended())
        }
        trigger={
          isGone
            ? undefined
            : {
                label,
                onOpen: () => {
                  void ask();
                },
                // So a question that closes gives it focus once it is back.
                ref: asked.trigger.ref,
              }
        }
      />
    );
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

  const goes =
    preview === undefined
      ? []
      : goesOf(preview, { isLater, now, withTranscripts: isLater || withTranscripts });
  return (
    <Inspector
      back={back}
      bar={bar}
      heading={heading}
      isPlain
      link={row !== undefined && <OpenSystem name={name} />}
      title={name}
    >
      <InspectorPart>
        <UnpairedLine last={unpairing.last} read={read} />
        <dl className="grid grid-cols-2 gap-x-5 gap-y-3">
          {facts}
          {row !== undefined && !isAsking && (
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
          {code !== undefined && !isAsking && (
            <Fact label="Pairing code">
              Waiting, expires in {formatSpanShort(Math.max(0, code.expiresAt - now))}
            </Fact>
          )}
        </dl>
      </InspectorPart>
      {isAsking && preview !== undefined && (
        <InspectorPart>
          <Confirmation
            asked={asked}
            changes={goes.length === 0 ? [LITTLE] : goes}
            changesTitle="What is deleted"
            confirm={
              isLater
                ? `Delete ${name}’s transcripts`
                : `Purge ${name}${withTranscripts ? ' and transcripts' : ''}`
            }
            foot={foot}
            lead={
              <>
                <p className="-mt-2 font-semibold">This cannot be undone.</p>
                {!isLater && preview.transcripts !== null && (
                  <TranscriptsChoice
                    isChosen={withTranscripts}
                    onChange={setWithTranscripts}
                    transcripts={preview.transcripts}
                  />
                )}
              </>
            }
            onConfirm={confirm}
            outcome={outcome}
            returnTo={heading}
            settlesMs={DOUBLE_PRESS_MS}
            stays={staysOf(preview, isLater || withTranscripts)}
            title={
              isLater
                ? `Delete ${name}’s transcripts?`
                : `Purge ${name}${withTranscripts ? ' and its transcripts' : ''}?`
            }
          >
            {!isLater && !withTranscripts && preview.transcripts !== null
              ? `If you pair a System named ${name} again, these Sessions belong to it.`
              : undefined}
          </Confirmation>
        </InspectorPart>
      )}
      {!isAsking && !isRunning && (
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
    </Inspector>
  );
}
