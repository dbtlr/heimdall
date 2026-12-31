import { RetentionChangedSchema } from '@heimdall/schema';
import type { HubSettingsRead, RetentionField, RetentionPreview } from '@heimdall/schema';
import { Link, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { capitalized, setterName } from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import type { Sent } from '../lib/operator.ts';
import { rereadPage } from '../lib/reread-page.ts';
import {
  activeDays,
  DAY_MS,
  daysText,
  draftAfter,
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
import { useHeld } from '../lib/use-held.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useMadeNotice } from '../lib/use-made-notice.ts';
import { useRetentionPreview } from '../lib/use-retention-preview.ts';
import type { Previewed } from '../lib/use-retention-preview.ts';
import type { RetentionReach } from '../server/retention.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, FactLists, useConfirmation } from './patterns/confirmation.tsx';
import {
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
  SettingEditor,
} from './patterns/list-inspector.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import { DraftNotice, pendingOutcome, refusedOutcome } from './patterns/setting-outcome.tsx';
import { notApplied, SourceLabel } from './patterns/source-label.tsx';
import { TextField } from './patterns/text-field.tsx';
import { RetentionChart } from './retention-chart.tsx';

const CHANGE_RETENTION = 'change_retention';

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
    return refusedOutcome(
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
      return refusedOutcome('The Hub does not take this length.');
    }
    case 'locked': {
      return refusedOutcome(
        `${refusal.locked[0]?.manager ?? 'A manager'} manages this window now.`,
      );
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    case 'review': {
      return refusedOutcome(
        `The counts were more than 10 minutes old.${previewed.kind === 'ready' ? ' The ones above are new. Check them, then confirm again.' : ''}`,
      );
    }
    case 'stale': {
      const stored = storedDays(read, field);
      const isCounted = previewed.kind === 'ready' && days !== undefined && days < stored;
      return refusedOutcome(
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
      return refusedOutcome(refusal.error);
    }
  }
};

// What the page says of a draft of a window that this browser can apply, or undefined.
// While the editor is open it says what it did before.
export const useWindowDraft = (field: RetentionField, read: RetentionRead): string | undefined => {
  const { access } = useOperator();
  const task = useRetentionTask(field);
  const { isDrafted } = retentionDraftingOf(read, field, task);
  const canChange = controlState(access, CHANGE_RETENTION) !== 'hidden';
  return useHeld(isDrafted && canChange ? notApplied(1) : undefined, task.isEditing);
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
  onMade,
  read,
}: {
  field: RetentionField;
  heading: RefObject<HTMLHeadingElement | null>;
  manager: string;
  onMade: ReturnType<typeof useMadeNotice>;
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
              onMade(
                {
                  text: `${title} ${field === 'rawVitalsDays' ? 'are' : 'is'} no longer managed by ${manager}. The window stays ${daysText(days)}.`,
                },
                sent.answer.retention.version,
              );
              updateRetention(field, { refusal: undefined });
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

type Made = { retention: { version: number } };

// The question before a shorter window, over the editor, which says why a refused answer
// was refused.
function DeleteQuestion({
  asked,
  days,
  field,
  now,
  onConfirm,
  onDone,
  preview,
}: {
  asked: ReturnType<typeof useConfirmation>;
  days: number;
  field: RetentionField;
  now: number;
  onConfirm: () => Promise<Sent<Made>>;
  onDone: (made: Made) => void;
  preview: RetentionPreview;
}) {
  const cutoff = cutoffOf(field, preview);
  return (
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
      onConfirm={onConfirm}
      onDone={onDone}
      onRefused={() => {}}
      operation={CHANGE_RETENTION}
      settlesMs={DOUBLE_PRESS_MS}
      stays={staysOf(field, { cutoff, now })}
      title={
        <>
          Delete {WINDOW_WORDS[field].name} before <Moment at={cutoff} now={now} />?
        </>
      }
    >
      <Loses cutoff={cutoff} field={field} now={now} />
    </Confirmation>
  );
}

// What a prune is about to delete, and until when.
const PruneText = ({ days, due }: { days: number; due: number | undefined }) => (
  <>
    The {due === undefined ? 'next prune' : 'prune'}
    <ByWhen at={due} /> deletes what is older than {daysText(days)}.
  </>
);

// One retention window: how much history it holds, and for a browser that can change it,
// the button that opens its editor, which says what a new length would do and asks before
// one that deletes.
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
  const opener = useRef<HTMLElement>(null);
  // Whether the counts are being read afresh for the question.
  const [isChecking, setChecking] = useState(false);
  const asked = useConfirmation();
  // What the question was asked of. It keeps these counts while its answer is out.
  const [question, setQuestion] = useState<{
    days: number;
    preview: RetentionPreview;
    version: number | null;
  }>();
  const change = useHubChange();
  const { access } = useOperator();
  const router = useRouter();
  const task = useRetentionTask(field);
  const now = Date.parse(page.now);
  const read = page.retention;
  const { problem, state: standing, storedVersion } = read.version;
  const onMade = useMadeNotice(read.version, field);
  const drafting = retentionDraftingOf(read, field, task);
  const { days, isDrafted, isShorter, text } = drafting;
  const isAwaited = task.awaits !== undefined && (storedVersion ?? 0) < task.awaits;
  // What somebody else changed is said as it was known when the draft went out, since the
  // page can show what the draft stored before the editor closes.
  const isMoved = useHeld(drafting.isMoved && !isAwaited, task.isPending);
  const readBefore = useHeld(read, task.isPending);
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
  const canChange =
    storedVersion !== null && manager === null && (pending === undefined || problem !== null);
  // A question rests on the version it was asked of, so a newer one ends it. The change
  // that answers it stores one too.
  const isOvertaken = asked.isOpen && !task.isPending && question?.version !== storedVersion;

  const { again, previewed } = useRetentionPreview(field, {
    days: task.isEditing && isDrafted ? days : undefined,
    version: storedVersion,
  });

  useEffect(() => {
    if (isOvertaken) {
      updateRetention(field, {
        refusal: task.refusal ?? { kind: 'stale', version: storedVersion ?? 0 },
      });
      asked.close();
    }
  });

  useEffect(
    // Leaving the page closes the editor, and keeps its draft.
    () => () => {
      if (retentionTask(field).isEditing) {
        updateRetention(field, { isEditing: false });
      }
    },
    [field],
  );

  // A lost answer whose change the page now shows was made.
  const lost = task.refusal?.kind === 'lost' ? task.refusal.sent : undefined;
  const isFound = lost !== undefined && storedDays(read, field) === lost;
  useEffect(() => {
    if (isFound && lost !== undefined) {
      updateRetention(field, { ...draftAfter(field, lost), refusal: undefined });
      onMade({ text: FOUND }, storedVersion ?? 0);
    }
  }, [field, isFound, lost, onMade, storedVersion]);

  const due = nextPruneAt(page);
  const close = (left: Partial<RetentionTask> = {}) =>
    updateRetention(field, { isEditing: false, ...left });
  const discard = () => close({ base: undefined, refusal: undefined, text: undefined });
  // Closes the editor on a change that was made, unless a length was typed since. A
  // question over it closes before that, so that the focus goes back to the page.
  const settle = (to: number, version: number) => {
    const was = storedDays(read, field);
    const goes =
      held !== undefined && reachView(held, { active: was, days: to, now }).cut !== undefined;
    updateRetention(field, { ...draftAfter(field, to), awaits: version, isPending: false });
    onMade(
      {
        text: `${words.title} ${field === 'rawVitalsDays' ? 'are' : 'is'} now kept for ${daysText(to)}.`,
        // Once the prune has run, no longer window brings the rest back.
        ...(goes && {
          detail: (
            <>
              <PruneText days={to} due={due} /> Until then, setting {daysText(was)} again keeps it.
            </>
          ),
        }),
      },
      version,
    );
  };
  const send = async (to: number, reviewedAt?: string): Promise<Sent<Made>> => {
    updateRetention(field, { isPending: true, refusal: undefined });
    const sent = await change({
      answers: RetentionChangedSchema,
      body: { edits: [{ field, value: to }], reviewedAt, version: storedVersion ?? 0 },
      method: 'PUT',
      path: '/retention',
    });
    if (sent.kind === 'done') {
      return sent;
    }
    if (sent.kind === 'refused') {
      await rereadPage(router);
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
      const sent = await send(days);
      if (sent.kind === 'done') {
        settle(days, sent.answer.retention.version);
      }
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
      setQuestion({ days, preview: fresh, version: storedVersion });
      asked.open();
    }
  };

  const isTooShort =
    windowRefusal([
      ...(task.refusal?.kind === 'invalid' ? task.refusal.problems : []),
      ...(previewed.kind === 'ready' ? previewed.preview.problems : []),
    ]) ?? undefined;
  let error: string | undefined;
  if (task.text !== undefined && drafting.problem?.kind === 'value') {
    error = drafting.problem.message;
  } else if (isTooShort !== undefined) {
    error = `Too short for ${isTooShort.system === null ? 'the fleet' : `${isTooShort.system}’s`} ${judgedBy(isTooShort.limit).replace(/^a /u, '')} limit. Keep ${daysText(isTooShort.leastDays)} or more.`;
  }

  const isWaiting =
    held !== undefined && reachView(held, { active, days: active, now }).cut !== undefined;
  const isUnsaved = isDrafted || days === undefined;
  const trigger = {
    label: 'Change',
    onOpen: (button: HTMLButtonElement) => {
      opener.current = button;
      updateRetention(field, { isEditing: true });
    },
  };
  let blocked: string | undefined;
  if (state === 'blocked') {
    blocked = HUB_UNREACHABLE;
  } else if (manager !== null) {
    blocked = `${manager} manages this window now.`;
  } else if (isDrafted && previewed.kind === 'failed' && isShorter) {
    blocked = 'The Hub gave no preview. Change the length, or try again in a moment.';
  }
  const isHeldBack =
    isAwaited ||
    days === undefined ||
    !isDrafted ||
    isTooShort !== undefined ||
    (isShorter && previewed.kind !== 'ready');

  const preview = previewed.kind === 'ready' ? previewed.preview : undefined;
  const cutoff = preview === undefined ? now - (days ?? active) * DAY_MS : cutoffOf(field, preview);
  // The history that is held, against a window of `length`.
  const chart = (
    length: number,
    { ends, standing: of }: { ends: number; standing: 'applied' | 'draft' | 'rest' },
  ) =>
    held?.oldestAt == null ? (
      <p className="text-muted-foreground">
        The Hub holds no {field === 'rawVitalsDays' ? 'readings' : 'averages'} yet.
      </p>
    ) : (
      <RetentionChart
        cutoff={ends}
        field={field}
        now={now}
        standing={of}
        view={reachView(held, { active, days: length, now })}
      />
    );
  const inForce = held && reachView(held, { active, days: active, now });
  const ways = waysBack(field);
  const lockedDraft = manager !== null && isApproved && isDrafted && (
    <LockedDraft onTakeOut={discard}>{text}</LockedDraft>
  );
  const keptFor = (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        Kept for <b className="font-semibold">{daysText(active)}</b>
      </span>
      <WindowOrigin field={field} read={read} />
    </p>
  );

  return (
    <Inspector
      action={
        canChange && (
          <OperatorControl operation={CHANGE_RETENTION}>
            {(why) => <InspectorTrigger blocked={why} trigger={trigger} />}
          </OperatorControl>
        )
      }
      back={ways.back}
      bar={
        <RestBar
          back={ways.backAfter}
          draft={useWindowDraft(field, read)}
          operation={CHANGE_RETENTION}
          outcome={pending}
          trigger={canChange ? trigger : undefined}
        />
      }
      heading={heading}
      title={words.title}
    >
      {held !== undefined && (
        <InspectorPart>
          {chart(active, {
            ends: now - active * DAY_MS,
            standing: isWaiting ? 'applied' : 'rest',
          })}
        </InspectorPart>
      )}
      <InspectorPart className="space-y-2">
        {keptFor}
        {lockedDraft}
        {held?.oldestAt != null && inForce !== undefined && (
          <p className="text-muted-foreground">
            {count(inForce.rows, field === 'rawVitalsDays' ? 'reading' : 'average')}, back to{' '}
            <Moment at={Date.parse(held.oldestAt)} now={now} />.
            {inForce.parts[0]?.kind === 'empty' ? (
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
            {isWaiting && (
              <>
                {' '}
                <PruneText days={active} due={due} /> Until then, a longer window keeps it.
              </>
            )}
          </p>
        )}
      </InspectorPart>
      {manager !== null && (
        <WindowLock field={field} heading={heading} manager={manager} onMade={onMade} read={read} />
      )}
      <SettingEditor
        apply={`Keep ${days === undefined ? 'it' : daysText(days)}${isShorter ? '…' : ''}`}
        applyRef={asked.trigger.ref}
        blocked={blocked}
        canApply={!isHeldBack}
        draft={isUnsaved ? notApplied(1) : undefined}
        heading={heading}
        isOpen={task.isEditing}
        isPending={task.isPending || isChecking}
        isRevoked={state === 'hidden'}
        onApply={() => {
          void apply();
        }}
        onClose={() => close()}
        onDiscard={discard}
        opener={opener}
        outcome={refusedWindow(task, { days, field, now, previewed, read }) ?? pending}
        title={words.title}
        {...(isChecking && { working: 'Counting what this would delete…' })}
      >
        <DraftNotice>
          {isMoved && task.refusal?.kind !== 'stale' && task.base !== undefined && (
            <>
              <Moved field={field} now={now} read={readBefore} was={task.base} />
              <Kept days={days} />
            </>
          )}
        </DraftNotice>
        {held !== undefined &&
          chart(days ?? active, { ends: cutoff, standing: isDrafted ? 'draft' : 'rest' })}
        {manager === null ? (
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
            isDraft={task.text !== undefined && isUnsaved}
            isInline
            label="Keep for"
            onChange={(typed) => {
              updateRetention(field, {
                base: retentionTask(field).base ?? storedDays(read, field),
                refusal: undefined,
                text: typed,
              });
            }}
            unit="days"
            value={text}
          />
        ) : (
          <div className="space-y-1">
            {keptFor}
            {lockedDraft}
          </div>
        )}
        {isDrafted && days !== undefined && manager === null && (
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
        {question !== undefined && (
          <DeleteQuestion
            {...question}
            asked={asked}
            field={field}
            now={now}
            onConfirm={() => send(question.days, question.preview.reviewedAt)}
            onDone={({ retention }) => settle(question.days, retention.version)}
          />
        )}
      </SettingEditor>
    </Inspector>
  );
}
