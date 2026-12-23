import { RetentionChangedSchema } from '@heimdall/schema';
import type { HubSettingsRead, RetentionField, RetentionPreview } from '@heimdall/schema';
import { Link, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { focusShown } from '../lib/focus-shown.ts';
import { capitalized, setterName } from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import type { Sent } from '../lib/operator.ts';
import {
  activeDays,
  DAY_MS,
  daysText,
  growthOf,
  judgedBy,
  minutesSpan,
  nextPruneAt,
  rangeText,
  reachView,
  retentionAnchor,
  retentionDraftingOf,
  retentionTask,
  storedDays,
  storedWindow,
  updateRetention,
  useRetentionTask,
  WINDOW_WORDS,
  windowRefusal,
} from '../lib/retention-draft.ts';
import type { RetentionRead, RetentionTask } from '../lib/retention-draft.ts';
import { FOUND, refusalOf } from '../lib/setting-refusal.ts';
import { sizeText } from '../lib/size.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useRetentionPreview } from '../lib/use-retention-preview.ts';
import type { Previewed } from '../lib/use-retention-preview.ts';
import type { RetentionReach } from '../server/retention.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft, TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, FactLists, useConfirmation } from './patterns/confirmation.tsx';
import {
  AskBar,
  EditBar,
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
} from './patterns/list-inspector.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import {
  activeOutcome,
  DraftNotice,
  pendingOutcome,
  refusedOutcome,
} from './patterns/setting-outcome.tsx';
import { DraftLabel, notApplied, SourceLabel } from './patterns/source-label.tsx';
import { TextField } from './patterns/text-field.tsx';
import { RetentionChart } from './retention-chart.tsx';

export const CHANGE_RETENTION = 'change_retention';

// How soon after the question a press cannot be an answer to it.
const DOUBLE_PRESS_MS = 400;

const number = (n: number) => n.toLocaleString('en-US');
const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

// "16 Dec 22:33", or "16 Dec 2025 22:33" in another year than `now`.
const Moment = ({ at, now }: { at: number; now: number }) => (
  <>
    <DateTime at={at} format="date" now={now} /> <DateTime at={at} format="clock" />
  </>
);

// Where the window in use came from. Who stored one is said only of the one in use.
export function WindowOrigin({ field, read }: { field: RetentionField; read: RetentionRead }) {
  const stored = storedWindow(read, field);
  const { source, value } = read[field];
  if (stored?.manager != null) {
    return <SourceLabel manager={stored.manager} source="set" />;
  }
  if (stored === undefined || stored.value === null || (value !== null && stored.value !== value)) {
    return <SourceLabel source={source === 'unknown' ? 'builtin' : source} />;
  }
  return (
    <SourceLabel
      at={Date.parse(stored.setAt)}
      by={setterName(stored.setBy)}
      source={stored.origin}
    />
  );
}

// The same as words after a length: "built-in", or "set by desk browser, 2 Dec".
function OriginWords({ field, read }: { field: RetentionField; read: RetentionRead }) {
  const stored = storedWindow(read, field);
  if (stored === undefined || stored.value === null) {
    return 'built-in';
  }
  return (
    <>
      {stored.origin === 'initial' ? 'initial value from' : 'set by'}{' '}
      {setterName(stored.setBy) ?? 'the import'},{' '}
      <DateTime at={Date.parse(stored.setAt)} format="date" />
    </>
  );
}

// What somebody else made of the window under a draft of it.
function Moved({
  field,
  now,
  read,
  was,
}: {
  field: RetentionField;
  now: number;
  read: RetentionRead;
  was: number;
}) {
  const stored = storedWindow(read, field);
  return (
    <>
      {capitalized(setterName(stored?.setBy ?? null) ?? 'somebody else')} changed this from{' '}
      {number(was)} to {daysText(storedDays(read, field))}
      {stored !== undefined && (
        <>
          {' '}
          at <DateTime at={Date.parse(stored.setAt)} format="when" now={now} />
        </>
      )}
      , after you read it.
    </>
  );
}

const Kept = ({ days }: { days: number | undefined }) =>
  days === undefined ? null : ` Your ${daysText(days)} is still here.`;

const standingOf = ({ isDraft, isWaiting }: { isDraft: boolean; isWaiting: boolean }) => {
  if (isDraft) {
    return 'draft';
  }
  return isWaiting ? 'applied' : 'rest';
};

// What the lists of a shorter window say goes.
const goesOf = (field: RetentionField, { rawVitals, rollups, sessions }: RetentionPreview) => [
  ...(field === 'rawVitalsDays'
    ? [
        `${count(rawVitals.samples, 'Vitals reading')} from ${count(rawVitals.systems, 'System')}`,
        ...(rawVitals.processReadings === 0
          ? []
          : [count(rawVitals.processReadings, 'Harness process reading')]),
      ]
    : [
        `${count(rollups.vitals, 'Vitals average')} from ${count(rollups.systems, 'System')}`,
        count(rollups.disk, 'disk average'),
        ...(rollups.processes === 0 ? [] : [count(rollups.processes, 'Harness process average')]),
      ]),
  ...(sessions === 0
    ? []
    : [
        `The link from ${count(sessions, 'Session')} to the process that ran ${sessions === 1 ? 'it' : 'them'}`,
      ]),
];

const staysOf = (
  field: RetentionField,
  { cutoff, now }: { cutoff: number; now: number },
): ReactNode[] => [
  field === 'rawVitalsDays' ? (
    <>
      Five-minute rollups, so charts before <Moment at={cutoff} now={now} /> keep their averages
    </>
  ) : (
    'Raw Vitals'
  ),
  'Conditions, Sessions and transcripts',
];

// What is lost with the rows, in the operator's terms.
const Loses = ({ cutoff, field, now }: { cutoff: number; field: RetentionField; now: number }) => (
  <p className="text-muted-foreground">
    Before <Moment at={cutoff} now={now} />
    {field === 'rawVitalsDays'
      ? ' you can no longer open one sample, its top processes or its memory holders.'
      : ', charts are empty and past Conditions lose their graph.'}{' '}
    <span className="text-foreground">A longer window later does not bring them back.</span>
  </p>
);

const ByWhen = ({ at }: { at: number | undefined }) =>
  at === undefined ? null : (
    <>
      {' '}
      by <DateTime at={at} format="clock" />
    </>
  );

const cutoffOf = (field: RetentionField, { rawVitals, rollups }: RetentionPreview) =>
  Date.parse((field === 'rawVitalsDays' ? rawVitals : rollups).cutoff);
const dueOf = ({ nextPruneBy }: RetentionPreview) =>
  nextPruneBy === null ? undefined : Date.parse(nextPruneBy);

// What a draft would do, from the Hub's preview for a shorter window.
function Consequence({
  days,
  field,
  isShorter,
  now,
  previewed,
  reach,
  read,
}: {
  days: number;
  field: RetentionField;
  isShorter: boolean;
  now: number;
  previewed: Previewed;
  reach: RetentionReach | undefined;
  read: RetentionRead;
}) {
  if (isShorter) {
    if (previewed.kind !== 'ready') {
      return (
        <p className="text-muted-foreground">
          {previewed.kind === 'failed'
            ? 'The Hub could not say what this would delete, so it cannot be applied yet.'
            : 'Working out what this would delete…'}
        </p>
      );
    }
    const { preview } = previewed;
    const cutoff = cutoffOf(field, preview);
    return (
      <>
        <FactLists
          changes={goesOf(field, preview)}
          changesTitle={
            <>
              Would be deleted
              <ByWhen at={dueOf(preview)} />
            </>
          }
          heading="h3"
          isNarrow
          stays={staysOf(field, { cutoff, now })}
        />
        <Loses cutoff={cutoff} field={field} now={now} />
      </>
    );
  }
  const held = reach?.[field === 'rawVitalsDays' ? 'raw' : 'rollups'];
  const growth = held && growthOf(held, { active: activeDays(read, field), days, now });
  return (
    <>
      <p>
        Nothing is deleted.
        {growth !== undefined && growth.fullAt > now && (
          <>
            {' '}
            The window is full on <DateTime at={growth.fullAt} format="date" now={now} />, and takes
            about {sizeText(growth.bytes)} more by then.
          </>
        )}
      </p>
      {growth?.wasPruned === true && held?.oldestAt != null && (
        <p className="text-muted-foreground">
          What was pruned before <DateTime at={Date.parse(held.oldestAt)} format="date" now={now} />{' '}
          does not come back.
        </p>
      )}
    </>
  );
}

const told = (detail: ReactNode): Outcome => ({
  ...refusedOutcome(null),
  detail: <span className="text-foreground">{detail}</span>,
});

// Why the last attempt was refused, or a draft would be: `problems` are the Hub's own of
// the preview.
const refusedWindow = (
  { base, refusal }: RetentionTask,
  {
    days,
    field,
    now,
    previewed,
    read,
  }: {
    days: number | undefined;
    field: RetentionField;
    now: number;
    previewed: Previewed;
    read: RetentionRead;
  },
): Outcome | undefined => {
  const previewedProblems = previewed.kind === 'ready' ? previewed.preview.problems : [];
  const problems = refusal?.kind === 'invalid' ? refusal.problems : previewedProblems;
  const short = windowRefusal(problems);
  if (short !== undefined && days !== undefined) {
    const { leastDays, limit, minutes, system } = short;
    return told(
      <>
        {daysText(days)} is too short: {system ?? 'the fleet default'} judges {judgedBy(limit)} over{' '}
        {minutesSpan(minutes)}, so raw Vitals must stay for {daysText(leastDays)} or more. Keep{' '}
        {daysText(leastDays)}, or shorten that window in{' '}
        <Link
          className="text-link underline underline-offset-2"
          params={{ section: 'limits' }}
          search={{ item: limit.split('.')[0] ?? '' }}
          to="/hub/settings/$section"
        >
          Condition limits
        </Link>
        .
      </>,
    );
  }
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      return told('The Hub does not take this length.');
    }
    case 'locked': {
      return told(`${refusal.locked[0]?.manager ?? 'A manager'} manages this window now.`);
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    case 'review': {
      return told(
        `The counts were more than 10 minutes old.${previewed.kind === 'ready' ? ' The ones above are new. Check them, then confirm again.' : ''}`,
      );
    }
    case 'stale': {
      const stored = storedDays(read, field);
      const isCounted = previewed.kind === 'ready' && days !== undefined && days < stored;
      return told(
        <>
          {base !== undefined && base !== stored ? (
            <Moved field={field} now={now} read={read} was={base} />
          ) : (
            'The retention windows changed after you read them. This one did not.'
          )}
          {isCounted && ' The counts above are new.'}
          {days !== stored && <Kept days={days} />}
        </>,
      );
    }
    default: {
      return told(refusal.error);
    }
  }
};

const waysBack = (field: RetentionField) => {
  const link = (className: string) => (
    <Link
      className={className}
      hash={retentionAnchor(field)}
      params={{ section: 'retention' }}
      search={{}}
      to="/hub/settings/$section"
    >
      ‹ Retention and storage
    </Link>
  );
  return {
    back: link('flex min-h-11 w-fit items-center text-sm text-link'),
    backAfter: link('inline-flex min-h-11 items-center text-sm text-link'),
  };
};

function WindowLock({
  field,
  heading,
  manager,
  read,
}: {
  field: RetentionField;
  heading: RefObject<HTMLHeadingElement | null>;
  manager: string;
  read: RetentionRead;
}) {
  const release = useHubChange();
  const router = useRouter();
  const { name, title } = WINDOW_WORDS[field];
  const days = storedDays(read, field);
  return (
    <InspectorPart>
      <h3 className="text-sm font-semibold">Managed settings</h3>
      <ul>
        <SettingLock
          heading={heading}
          label={title}
          manager={manager}
          name={name}
          onRelease={async () => {
            const sent = await release({
              answers: RetentionChangedSchema,
              body: {
                area: 'retention',
                field,
                system: null,
                version: read.version.storedVersion ?? 0,
              },
              method: 'POST',
              path: '/setting-releases',
            });
            if (sent.kind === 'done') {
              updateRetention(field, {
                made: {
                  days,
                  text: `${title} ${field === 'rawVitalsDays' ? 'are' : 'is'} no longer managed by ${manager}. The window stays ${daysText(days)}.`,
                  version: sent.answer.retention.version,
                  was: days,
                },
                refusal: undefined,
              });
            } else if (sent.kind === 'refused') {
              void router.invalidate();
            }
            return sent;
          }}
          value={daysText(days)}
        >
          The window stays {daysText(days)}, and nothing is deleted. Anyone who can change retention
          can then change it. The next configuration document from {manager} locks it again, unless
          the setting is removed there.
        </SettingLock>
      </ul>
    </InspectorPart>
  );
}

// One retention window: how much history it holds, and for a browser that can change it,
// its length in place, what a new one would do, and the question before one that deletes.
export function RetentionInspector({
  field,
  reach,
  read: page,
}: {
  field: RetentionField;
  reach: RetentionReach | undefined;
  read: HubSettingsRead;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const deskTrigger = useRef<HTMLButtonElement>(null);
  const phoneTrigger = useRef<HTMLButtonElement>(null);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  // Whether the counts are being read afresh for the question.
  const [isChecking, setChecking] = useState(false);
  const asked = useConfirmation();
  // The stored version that the question was asked of.
  const [askedOf, setAskedOf] = useState<number | null>(null);
  const change = useHubChange();
  const { access } = useOperator();
  const router = useRouter();
  const task = useRetentionTask(field);
  const now = Date.parse(page.now);
  const read = page.retention;
  const { activeSince, activeVersion, problem, state: standing, storedVersion } = read.version;
  const drafting = retentionDraftingOf(read, field, task);
  const { days, isDrafted, isMoved, isShorter, text } = drafting;
  const words = WINDOW_WORDS[field];
  const active = activeDays(read, field);
  const stored = storedWindow(read, field);
  const manager = stored?.manager ?? null;
  const held = reach?.[field === 'rawVitalsDays' ? 'raw' : 'rollups'];

  const state = controlState(access, CHANGE_RETENTION);
  const isApproved = state === 'usable' || state === 'blocked';
  const isPendingHere = standing === 'pending' && storedDays(read, field) !== active;
  const pending = isPendingHere
    ? pendingOutcome({
        inUse: `the Hub prunes by the active ${daysText(active)}, not the stored ${String(storedDays(read, field))}`,
        now,
        problem: problem?.version === storedVersion ? problem?.reason : undefined,
        since: stored === undefined ? undefined : Date.parse(stored.setAt),
      })
    : undefined;
  const canUse = storedVersion !== null && manager === null && isApproved;
  const canChange = canUse && (pending === undefined || problem !== null);
  const isEditing = task.isEditing && canUse;
  // A question rests on the version it was asked of, so a newer one ends it. The change
  // that answers it stores one too.
  const isOvertaken = asked.isOpen && !task.isPending && askedOf !== storedVersion;
  const isAsking = asked.isOpen && isEditing && !isOvertaken;

  const { again, previewed } = useRetentionPreview(field, {
    days: isEditing && isDrafted ? days : undefined,
    version: storedVersion,
  });

  useEffect(() => {
    if (isOvertaken) {
      updateRetention(field, {
        refusal: task.refusal ?? { kind: 'stale', version: storedVersion ?? 0 },
      });
      asked.close(heading);
    }
  });

  // What a change came to is said until its page is left.
  useEffect(
    () => () => {
      if (retentionTask(field).made !== undefined) {
        updateRetention(field, { made: undefined });
      }
    },
    [field],
  );

  // A lost answer whose change the page now shows was made.
  const lost = task.refusal?.kind === 'lost' ? task.refusal.sent : undefined;
  const isFound = lost !== undefined && storedDays(read, field) === lost;
  useEffect(() => {
    if (isFound && lost !== undefined) {
      const { base = lost } = retentionTask(field);
      updateRetention(field, {
        base: undefined,
        isEditing: false,
        made: { days: lost, text: FOUND, version: storedVersion ?? 0, was: base },
        refusal: undefined,
        text: undefined,
      });
    }
  }, [field, isFound, lost, storedVersion]);

  const close = (left: Partial<RetentionTask> = {}) => {
    updateRetention(field, { isEditing: false, refusal: undefined, ...left });
    focusShown(deskTrigger, phoneTrigger, heading);
  };
  const send = async (
    to: number,
    reviewedAt?: string,
  ): Promise<Sent<{ change: unknown; retention: { version: number } }>> => {
    const was = storedDays(read, field);
    updateRetention(field, { isPending: true, made: undefined, refusal: undefined });
    const sent = await change({
      answers: RetentionChangedSchema,
      body: { edits: [{ field, value: to }], reviewedAt, version: storedVersion ?? 0 },
      method: 'PUT',
      path: '/retention',
    });
    if (sent.kind === 'done') {
      close({
        base: undefined,
        isPending: false,
        made: { days: to, version: sent.answer.retention.version, was },
        text: undefined,
      });
      return sent;
    }
    if (sent.kind === 'refused') {
      await router.invalidate();
    }
    const refusal = refusalOf(sent, to);
    if (refusal.kind === 'review') {
      await again();
    }
    updateRetention(field, { isPending: false, refusal });
    return sent;
  };
  const apply = async () => {
    if (days === undefined) {
      return;
    }
    if (!isShorter) {
      await send(days);
      return;
    }
    // So the question rests on counts that are good for the next 10 minutes.
    setChecking(true);
    const fresh = await again();
    setChecking(false);
    // The field stays open meanwhile, and a length typed since is not the one asked for.
    const { isEditing: isStillEditing, text: textNow } = retentionTask(field);
    if (!isStillEditing || textNow !== task.text) {
      return;
    }
    if (fresh !== undefined && fresh.problems.length === 0) {
      updateRetention(field, { refusal: undefined });
      setAskedOf(storedVersion);
      asked.open();
    }
  };

  const refused = refusedWindow(task, { days, field, now, previewed, read });
  const isTooShort =
    windowRefusal([
      ...(task.refusal?.kind === 'invalid' ? task.refusal.problems : []),
      ...(previewed.kind === 'ready' ? previewed.preview.problems : []),
    ]) ?? undefined;
  let error: string | undefined;
  if (isEditing && task.text !== undefined && drafting.problem?.kind === 'value') {
    error = drafting.problem.message;
  } else if (isEditing && isTooShort !== undefined) {
    error = `Too short for ${isTooShort.system === null ? 'the fleet' : `${isTooShort.system}’s`} ${judgedBy(isTooShort.limit).replace(/^a /u, '')} limit. Keep ${daysText(isTooShort.leastDays)} or more.`;
  }

  const due = nextPruneAt(page);
  const { made } = task;
  const isMade = made !== undefined && pending === undefined && activeVersion === made.version;
  const isWaiting =
    held !== undefined && reachView(held, { active, days: active, now }).cut !== undefined;
  const prune = (
    <>
      The {due === undefined ? 'next prune' : 'prune'}
      <ByWhen at={due} /> deletes what is older than {daysText(active)}.
    </>
  );
  const done: Outcome | undefined = isMade
    ? {
        ...activeOutcome({
          now,
          since: activeSince === null ? undefined : Date.parse(activeSince),
          text: made.text,
        }),
        // Once the prune has run, no longer window brings the rest back.
        ...(made.days < made.was &&
          isWaiting && {
            detail: (
              <>
                {prune}{' '}
                <span className="text-foreground">
                  Until then, setting {daysText(made.was)} again keeps it.
                </span>
              </>
            ),
          }),
      }
    : undefined;

  const draftWords = isDrafted || (isEditing && days === undefined) ? notApplied(1) : undefined;
  const trigger = {
    label: 'Change',
    onOpen: () => {
      updateRetention(field, { isEditing: true, made: undefined });
      focusShown(heading);
    },
  };
  let blocked: string | undefined;
  if (state === 'blocked') {
    blocked = HUB_UNREACHABLE;
  } else if (isEditing && isDrafted && previewed.kind === 'failed' && isShorter) {
    blocked = 'The Hub gave no preview. Change the length, or try again in a moment.';
  }
  const isHeldBack =
    days === undefined ||
    !isDrafted ||
    isTooShort !== undefined ||
    (isShorter && previewed.kind !== 'ready');

  const shownDays = isEditing && days !== undefined ? days : active;
  const view = held && reachView(held, { active, days: shownDays, now });
  const preview = previewed.kind === 'ready' ? previewed.preview : undefined;
  const cutoff =
    isEditing && preview !== undefined ? cutoffOf(field, preview) : now - shownDays * DAY_MS;
  const ways = waysBack(field);

  let bar: ReactNode;
  if (isAsking) {
    bar = <AskBar ref={setFoot} />;
  } else if (isEditing) {
    bar = (
      <EditBar
        applyRef={asked.trigger.ref}
        apply={`Keep ${days === undefined ? 'it' : daysText(days)}${isShorter ? '…' : ''}`}
        blocked={blocked}
        canApply={!isHeldBack}
        draft={draftWords}
        isPending={task.isPending || isChecking}
        onApply={() => {
          void apply();
        }}
        onClose={() => close({ base: undefined, text: undefined })}
        onDiscard={() => close({ base: undefined, text: undefined })}
        outcome={refused ?? pending ?? done}
        {...(isChecking && { working: 'Counting what this would delete…' })}
      />
    );
  } else {
    bar = (
      <RestBar
        back={ways.backAfter}
        operation={CHANGE_RETENTION}
        outcome={
          // A browser revoked while it edits has no form left to hear it from.
          (task.refusal === undefined ? undefined : refused) ??
          pending ??
          done ??
          (isDrafted && canUse
            ? { kind: 'done', text: <DraftLabel>{notApplied(1)}</DraftLabel> }
            : undefined)
        }
        trigger={canChange ? { ...trigger, ref: phoneTrigger } : undefined}
      />
    );
  }

  let middle: ReactNode;
  if (isAsking && days !== undefined && preview !== undefined) {
    middle = (
      <InspectorPart>
        <Confirmation
          asked={asked}
          changes={goesOf(field, preview)}
          changesTitle={
            <>
              Deleted at the next prune
              {preview.nextPruneBy !== null && ','}
              <ByWhen at={dueOf(preview)} />
            </>
          }
          confirm={`Delete and keep ${daysText(days)}`}
          foot={foot}
          isNarrow
          onConfirm={() => send(days, preview.reviewedAt)}
          // `send` says on the page what came of it.
          onRefused={() => focusShown(heading)}
          returnTo={heading}
          settlesMs={DOUBLE_PRESS_MS}
          stays={staysOf(field, { cutoff, now })}
          title={
            <>
              Delete {words.name} before <Moment at={cutoff} now={now} />?
            </>
          }
        >
          <Loses cutoff={cutoff} field={field} now={now} />
        </Confirmation>
      </InspectorPart>
    );
  } else if (isEditing) {
    middle = (
      <InspectorPart className="space-y-3">
        <DraftNotice>
          {isMoved && task.refusal?.kind !== 'stale' && task.base !== undefined && (
            <>
              <Moved field={field} now={now} read={read} was={task.base} />
              <Kept days={days} />
            </>
          )}
        </DraftNotice>
        <TextField
          autoComplete="off"
          data-retention={field}
          error={error}
          fact={
            <>
              {capitalized(standing === 'pending' ? 'stored' : 'active')}:{' '}
              {daysText(standing === 'pending' ? storedDays(read, field) : active)},{' '}
              <OriginWords field={field} read={read} />. {rangeText(field)}
            </>
          }
          inputClassName="w-29 text-right tabular-nums"
          inputMode="numeric"
          isDraft={task.text !== undefined && (isDrafted || days === undefined)}
          isInline
          label="Keep for"
          onChange={(typed) => {
            updateRetention(field, {
              base: retentionTask(field).base ?? storedDays(read, field),
              made: undefined,
              refusal: undefined,
              text: typed,
            });
          }}
          unit="days"
          value={text}
        />
        {isDrafted && days !== undefined && (
          <Consequence
            days={days}
            field={field}
            isShorter={isShorter}
            now={now}
            previewed={previewed}
            reach={reach}
            read={read}
          />
        )}
      </InspectorPart>
    );
  } else {
    middle = (
      <InspectorPart className="space-y-2">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            Kept for <b className="font-semibold">{daysText(active)}</b>
          </span>
          {manager === null && <WindowOrigin field={field} read={read} />}
        </p>
        {manager !== null && isApproved && isDrafted && (
          <LockedDraft
            onTakeOut={() =>
              updateRetention(field, {
                base: undefined,
                isEditing: false,
                refusal: undefined,
                text: undefined,
              })
            }
          >
            {text}
          </LockedDraft>
        )}
        {held?.oldestAt != null && view !== undefined && (
          <p className="text-muted-foreground">
            {count(view.rows, field === 'rawVitalsDays' ? 'reading' : 'average')}, back to{' '}
            <Moment at={Date.parse(held.oldestAt)} now={now} />.
            {view.parts[0]?.kind === 'empty' ? (
              <>
                {' '}
                The window is full on{' '}
                <DateTime
                  at={Date.parse(held.oldestAt) + active * DAY_MS}
                  format="date"
                  now={now}
                />
                .
              </>
            ) : (
              !isWaiting && ' The Hub prunes older ones about once an hour.'
            )}
            {isWaiting && !isMade && <> {prune}</>}
          </p>
        )}
      </InspectorPart>
    );
  }

  return (
    <Inspector
      action={
        isEditing
          ? !isAsking && (
              <button
                aria-disabled={task.isPending}
                className={TEXT_BUTTON}
                onClick={() => {
                  if (!task.isPending) {
                    close();
                  }
                }}
                type="button"
              >
                Close
              </button>
            )
          : canChange && (
              <OperatorControl operation={CHANGE_RETENTION}>
                {(why) => (
                  <InspectorTrigger blocked={why} trigger={{ ...trigger, ref: deskTrigger }} />
                )}
              </OperatorControl>
            )
      }
      back={ways.back}
      bar={bar}
      heading={heading}
      title={words.title}
    >
      {view !== undefined && (
        <InspectorPart>
          {held?.oldestAt == null ? (
            <p className="text-muted-foreground">
              The Hub holds no {field === 'rawVitalsDays' ? 'readings' : 'averages'} yet.
            </p>
          ) : (
            <RetentionChart
              cutoff={cutoff}
              field={field}
              now={now}
              standing={standingOf({ isDraft: isEditing && isDrafted, isWaiting })}
              view={view}
            />
          )}
        </InspectorPart>
      )}
      {middle}
      {manager !== null && (
        <WindowLock field={field} heading={heading} manager={manager} read={read} />
      )}
    </Inspector>
  );
}
