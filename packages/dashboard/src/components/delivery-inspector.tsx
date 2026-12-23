import { DeliveryReleasedSchema, DeliverySettingsChangedSchema } from '@heimdall/schema';
import type { DeliverySecret } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  CHANNEL,
  deliveryTask,
  deliveryTasks,
  emptied,
  isFound,
  isTestBesideOutcome,
  leftOf,
  NO_DELIVERY_TASK,
  secretsIn,
  storedOf,
  updateDelivery,
  useDeliveryDraft,
} from '../lib/delivery-draft.ts';
import type {
  DeliveryDraft,
  DeliveryDrafting,
  DeliveryRead,
  DeliveryTask,
} from '../lib/delivery-draft.ts';
import {
  applyDelivery,
  appliedDelivery,
  capitalized,
  hostOf,
  invalidHeadline,
  lockedDelivery,
  movedText,
  SECRET_NAMES,
  secretNames,
} from '../lib/delivery-words.ts';
import { focusShown } from '../lib/focus-shown.ts';
import { setterName } from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { listNames } from '../lib/phrase.ts';
import { FOUND, refusalOf } from '../lib/setting-refusal.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { cn } from '../lib/utils.ts';
import { DateTime } from './date-time.tsx';
import { DeliveryFields, LockedFieldDraft } from './delivery-fields.tsx';
import { CHANGE_DELIVERY, NextAlert } from './delivery-parts.tsx';
import { DeliveryTest } from './delivery-test.tsx';
import { TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import {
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
import { DraftLabel, notApplied } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const PATH = { method: 'PUT', path: '/delivery-settings' } as const;

const versionOf = (read: DeliveryRead) => read.version.storedVersion ?? 0;

const pendingDelivery = (read: DeliveryRead, now: number): Outcome | undefined => {
  const { problem, state, storedVersion } = read.version;
  if (state !== 'pending') {
    return undefined;
  }
  const times = read.stored.map(({ setAt }) => Date.parse(setAt));
  return pendingOutcome({
    inUse: 'the Hub delivers by the active settings',
    now,
    problem: problem?.version === storedVersion ? problem?.reason : undefined,
    since: times.length === 0 ? undefined : Math.max(...times),
  });
};

const refusedDelivery = (
  { changes, task: { refusal } }: DeliveryDrafting,
  now: number,
): Outcome | undefined => {
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      return refusedOutcome(invalidHeadline(refusal.problems));
    }
    case 'locked': {
      return refusedOutcome(lockedDelivery(refusal.locked));
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    case 'stale': {
      const [first] = changes;
      return refusedOutcome(
        first === undefined ? (
          'The delivery settings changed after this page read them.'
        ) : (
          <>
            {capitalized(setterName(first.now.setBy) ?? 'somebody else')} changed the delivery
            settings at <DateTime at={Date.parse(first.now.setAt)} format="when" now={now} />, after
            this page read them.
          </>
        ),
      );
    }
    default: {
      return refusedOutcome(refusal.error);
    }
  }
};

// What somebody else changed under a draft: who, when, and from what.
function Moved({ changes, now }: { changes: DeliveryDrafting['changes']; now: number }) {
  // One change can hold several settings.
  const made = Map.groupBy(changes, ({ now: { setAt, setBy } }) =>
    JSON.stringify([setAt, setBy?.kind, setBy?.id]),
  );
  return [...made].map(([key, each]) => (
    <Fragment key={key}>
      {capitalized(setterName(each[0]?.now.setBy ?? null) ?? 'somebody else')} {movedText(each)} at{' '}
      <DateTime at={Date.parse(each[0]?.now.setAt ?? '')} format="when" now={now} />, after you
      began.{' '}
    </Fragment>
  ));
}

// How each secret of a change whose answer was lost is stored now.
function SecretsNow({
  now,
  read,
  secrets,
}: {
  now: number;
  read: DeliveryRead;
  secrets: readonly DeliverySecret[];
}) {
  return secrets.map((secret) => {
    const stored = storedOf(read, `channel.${secret}`);
    const name = SECRET_NAMES[secret];
    const by = setterName(stored?.setBy ?? null);
    const isSet = stored?.value === 'set';
    let did: string | undefined;
    if (isSet) {
      did = `The ${name} that is stored now was ${by === undefined ? 'imported' : `set by ${by}`}`;
    } else if (by !== undefined) {
      did = `No ${name} is stored now. ${capitalized(by)} removed it`;
    }
    return (
      <Fragment key={secret}>
        {stored === undefined || did === undefined ? (
          `No ${name} is stored now`
        ) : (
          <>
            {did} at <DateTime at={Date.parse(stored.setAt)} format="when" now={now} />
          </>
        )}
        .{' '}
      </Fragment>
    );
  });
}

// Above the fields: what stands while a draft is refused or its answer was lost, and
// what somebody else changed under it.
function DraftText({
  drafting,
  now,
  read,
}: {
  drafting: DeliveryDrafting;
  now: number;
  read: DeliveryRead;
}) {
  const { task } = drafting;
  const uses =
    read.server === null ? 'Delivery is still not set up.' : `Delivery still uses ${read.server}.`;
  const lost = task.refusal?.kind === 'lost' ? secretsIn(task.refusal.sent) : [];
  let text: ReactNode;
  if (task.refusal?.kind === 'invalid') {
    text = `${uses} Your draft is kept.`;
  } else if (task.refusal?.kind === 'locked') {
    text =
      'Nothing in this change took effect, and your draft is kept. Take what is managed out of it, or release the lock under Managed settings.';
  } else if (lost.length > 0) {
    text = (
      <>
        The answer was lost, so the Hub may or may not have this change.{' '}
        <SecretsNow now={now} read={read} secrets={lost} />
        Your draft is kept.
      </>
    );
  }
  // How a secret of a lost change is stored now is said already.
  const changes = drafting.changes.filter(
    ({ field }) => !lost.some((each) => field === `channel.${each}`),
  );
  return (
    <>
      {text !== undefined && <p className="text-muted-foreground">{text}</p>}
      <DraftNotice className="text-muted-foreground">
        {changes.length > 0 && (
          <>
            <Moved changes={changes} now={now} />
            Your draft is kept. Check it against what is stored now, then apply it.
          </>
        )}
      </DraftNotice>
    </>
  );
}

// Sends the draft, and keeps it with the reason when that fails.
const useApply = (
  drafting: DeliveryDrafting,
  read: DeliveryRead,
  onDone: (left: Partial<DeliveryTask>) => void,
) => {
  const change = useSettingChange<DeliveryDraft | undefined>();
  const found = isFound(read, drafting.task);
  const { stored } = read;
  const { storedVersion } = read.version;
  useEffect(() => {
    if (found) {
      const { draft, refusal } = deliveryTask();
      const sent = refusal?.kind === 'lost' ? refusal.sent : undefined;
      updateDelivery({
        ...afterSend(draft, sent, stored),
        made: { text: FOUND, version: storedVersion ?? 0 },
        refusal: undefined,
      });
    }
  }, [found, stored, storedVersion]);
  return async () => {
    const { input, isSetup, problems } = drafting;
    if (problems.length > 0) {
      updateDelivery({ refusal: { kind: 'invalid', problems } });
      return;
    }
    const sent = deliveryTask().draft;
    const text = appliedDelivery(drafting, read);
    const canTurnOn = storedOf(read, 'on')?.manager == null;
    updateDelivery({ isPending: true, made: undefined, refusal: undefined });
    const result = await change(sent, {
      ...PATH,
      answers: DeliverySettingsChangedSchema,
      body: { ...input, ...(isSetup && canTurnOn && { on: true }), version: versionOf(read) },
    });
    if (result.kind === 'refused') {
      updateDelivery({ isPending: false, refusal: result.refusal });
      return;
    }
    onDone({
      // What the page has read since the answer came.
      ...afterSend(deliveryTask().draft, sent, stored),
      isPending: false,
      made: { text, version: result.answer.delivery.version },
    });
  };
};

// What the editor holds once the Hub has `sent`: whatever was typed after it went
// out, with the editor open for it, and an empty field for each secret it took.
const afterSend = (
  draft: DeliveryDraft | undefined,
  sent: DeliveryDraft | undefined,
  stored: DeliveryRead['stored'],
): Pick<DeliveryTask, 'draft' | 'isEditing' | 'rounds'> => {
  const left = leftOf(draft, sent, stored);
  return {
    draft: left,
    isEditing: left !== undefined,
    rounds: emptied(
      deliveryTask().rounds,
      secretsIn(sent).filter((secret) => left?.secrets[secret] === undefined),
    ),
  };
};

// Turns delivery on or off, apart from any draft of the channel.
const useSwitch = (read: DeliveryRead) => {
  const change = useHubChange();
  const router = useRouter();
  return async (on: boolean) => {
    const sent = await change({
      ...PATH,
      answers: DeliverySettingsChangedSchema,
      body: { on, version: versionOf(read) },
    });
    if (sent.kind === 'done') {
      updateDelivery({
        made: {
          text: on
            ? `Alerts go to ${hostOf(read.server ?? '')}.`
            : 'Delivery is off, and the channel is kept.',
          version: sent.answer.delivery.version,
        },
        refusal: undefined,
      });
    } else if (sent.kind === 'refused') {
      void router.invalidate();
    }
    return sent;
  };
};

function TurnOff({
  asked,
  heading,
  isDrafting,
  read,
}: {
  asked: ReturnType<typeof useConfirmation>;
  heading: RefObject<HTMLHeadingElement | null>;
  isDrafting: boolean;
  read: DeliveryRead;
}) {
  const turn = useSwitch(read);
  return (
    <Confirmation
      asked={asked}
      changes={[
        'The Hub pushes no alert or recovery message to ntfy.',
        'An alert that starts and clears while delivery is off is never pushed.',
      ]}
      confirm="Turn delivery off"
      onConfirm={() => turn(false)}
      returnTo={heading}
      stays={[
        'Conditions, levels and silences. Alerts still show on this dashboard.',
        'The server, topic and token stay set, so turning delivery on again needs no retyping.',
      ]}
      title="Turn delivery off?"
    >
      {isDrafting
        ? 'Your draft is not part of this. It is kept, and is still not applied.'
        : undefined}
    </Confirmation>
  );
}

// Delivery that is off keeps its channel, so one button brings it back.
function TurnOn({
  heading,
  read,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  read: DeliveryRead;
}) {
  const turn = useSwitch(read);
  const [isPending, setPending] = useState(false);
  return (
    <InspectorPart className="space-y-2.5">
      <p>Delivery is off. The server, topic and token are kept, so nothing needs typing again.</p>
      <OperatorControl operation={CHANGE_DELIVERY}>
        {(blocked) => (
          <button
            aria-disabled={isPending}
            className={BUTTON_LOOKS.quiet}
            disabled={blocked !== undefined}
            onClick={async () => {
              if (isPending) {
                return;
              }
              setPending(true);
              const sent = await turn(true);
              setPending(false);
              if (sent.kind === 'done') {
                // This button leaves with the state it changed.
                focusShown(heading);
              } else {
                updateDelivery({ refusal: refusalOf(sent, undefined) });
              }
            }}
            type="button"
          >
            Turn delivery on
          </button>
        )}
      </OperatorControl>
    </InspectorPart>
  );
}

const LOCKS = [
  {
    field: 'channel.server',
    label: 'Delivery channel',
    name: 'the delivery channel',
    unit: 'channel',
  },
  {
    field: 'dashboard',
    label: 'Dashboard address',
    name: 'the dashboard address',
    unit: 'dashboard',
  },
  { field: 'on', label: 'Whether delivery is on', name: 'whether delivery is on', unit: 'on' },
] as const;

// Each lock a manager holds, with the way for an approved device to release it.
function DeliveryLocks({
  heading,
  read,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  read: DeliveryRead;
}) {
  const change = useHubChange();
  const router = useRouter();
  const held = LOCKS.flatMap((lock) => {
    const manager = storedOf(read, lock.field)?.manager ?? null;
    return manager === null ? [] : [{ ...lock, manager }];
  });
  if (held.length === 0) {
    return null;
  }
  return (
    <InspectorPart>
      <h3 className="text-sm font-semibold">Managed settings</h3>
      <ul className="divide-y">
        {held.map(({ label, manager, name, unit }) => (
          <SettingLock
            heading={heading}
            key={unit}
            label={label}
            manager={manager}
            name={name}
            onRelease={async () => {
              const sent = await change({
                answers: DeliveryReleasedSchema,
                body: { area: 'delivery', field: unit, system: null, version: versionOf(read) },
                method: 'POST',
                path: '/setting-releases',
              });
              if (sent.kind === 'done') {
                updateDelivery({
                  made: {
                    isRelease: true,
                    text: `${capitalized(name)} is no longer managed by ${manager}. It stays as it is.`,
                    version: sent.answer.delivery.version,
                  },
                  // A refusal for the lock that is gone.
                  refusal: undefined,
                });
              } else if (sent.kind === 'refused') {
                void router.invalidate();
              }
              return sent;
            }}
          >
            {unit === 'channel'
              ? 'The server, topic and token stay as they are, and anyone who can change delivery can then change them.'
              : 'It stays as it is, and anyone who can change delivery can then change it.'}{' '}
            The next configuration document from {manager} locks it again, unless the setting is
            removed there.
          </SettingLock>
        ))}
      </ul>
    </InspectorPart>
  );
}

const errorsOf = ({ task: { refusal } }: DeliveryDrafting): ReadonlyMap<string, string> => {
  if (refusal?.kind === 'invalid') {
    return new Map(
      refusal.problems.flatMap((each) =>
        each.kind === 'value' ? [[each.field, each.message] as const] : [],
      ),
    );
  }
  return refusal?.kind === 'locked'
    ? new Map(refusal.locked.map(({ field, manager }) => [field, `Managed by ${manager}`]))
    : new Map();
};

// The ntfy channel: what the next alert looks like and where it goes, and for a
// browser that can change it, the fields beside that. `back` leads to the list on a
// phone, and `backAfter` beside what a change came to.
export function DeliveryInspector({
  back,
  backAfter,
  now,
  read,
}: {
  back: ReactNode;
  backAfter: ReactNode;
  now: number;
  read: DeliveryRead;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const deskTrigger = useRef<HTMLButtonElement>(null);
  const phoneTrigger = useRef<HTMLButtonElement>(null);
  const asked = useConfirmation();
  const wide = useDesktopWide();
  const { access } = useOperator();
  const drafting = useDeliveryDraft(read);
  const { drafted, isSetup, locked, outdated, task, toEnter } = drafting;
  const { activeSince, activeVersion, problem, storedVersion } = read.version;

  const pending = pendingDelivery(read, now);
  const isChannelLocked = storedOf(read, 'channel.server')?.manager != null;
  const isAllLocked = isChannelLocked && storedOf(read, 'dashboard')?.manager != null;
  const isSwitchLocked = storedOf(read, 'on')?.manager != null;
  const state = controlState(access, CHANGE_DELIVERY);
  const canUse =
    storedVersion !== null && !isAllLocked && (state === 'usable' || state === 'blocked');
  const isEditing = task.isEditing && canUse;
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it. An open draft stays open.
  const isReady = pending === undefined || problem !== null;
  const canChange = storedVersion !== null && !isAllLocked && (isEditing || isReady);

  // What came of a change belongs to this visit.
  useEffect(
    () => () => {
      if ((deliveryTasks.get(CHANNEL) ?? NO_DELIVERY_TASK).made !== undefined) {
        updateDelivery({ made: undefined });
      }
    },
    [],
  );

  const close = (left: Partial<DeliveryTask>) => {
    updateDelivery({ isEditing: false, ...left });
    if (left.isEditing !== true) {
      focusShown(deskTrigger, phoneTrigger, heading);
    }
  };
  const apply = useApply(drafting, read, close);

  const count = drafted.length + outdated.length;
  let words: string | undefined;
  if (count > 0) {
    words = isSetup ? 'Not applied' : notApplied(count);
  }
  const refused = refusedDelivery(drafting, now);
  const isMade =
    pending === undefined && task.made !== undefined && activeVersion === task.made.version;
  const made = isMade
    ? activeOutcome({
        now,
        since: activeSince === null ? undefined : Date.parse(activeSince),
        text: task.made?.text,
      })
    : undefined;
  let outcome = pending ?? refused ?? made;
  // The outcome of a change leads into the test of it.
  const isNext = isTestBesideOutcome(read, task);
  if (isNext && made !== undefined) {
    outcome = {
      ...made,
      detail:
        'Send a test to check that ntfy accepts it. A test is one real, low-priority message to everyone who receives these alerts.',
    };
  } else if (outcome === undefined && words !== undefined && canUse) {
    outcome = { kind: 'done', text: <DraftLabel>{words}</DraftLabel> };
  }

  let missing: string | undefined;
  const [firstLocked] = locked;
  if (firstLocked !== undefined) {
    missing = `Take what ${storedOf(read, firstLocked)?.manager ?? 'a manager'} manages out of the draft first.`;
  } else if (isSetup) {
    const need = [
      ...(drafted.includes('channel.server') ? [] : ['ntfy server']),
      ...(toEnter.length > 0 ? ['topic'] : []),
      ...(drafted.includes('dashboard') || storedOf(read, 'dashboard') !== undefined
        ? []
        : ['dashboard address']),
    ];
    missing =
      count === 0 || need.length === 0
        ? undefined
        : `Give the ${listNames(need)} to turn delivery on.`;
  } else if (toEnter.length > 0) {
    missing = `Enter the ${secretNames(toEnter)} again. The Hub never sends ${toEnter.length === 1 ? 'it' : 'them'} to a server that ${toEnter.length === 1 ? 'it was' : 'they were'} not entered for.`;
  } else if (outdated.length > 0) {
    missing = `Enter the ${secretNames(outdated)} again, or discard the draft.`;
  }

  let label = isChannelLocked ? 'Change dashboard address' : 'Change channel';
  if (isSetup) {
    label = 'Set up delivery';
  }
  const trigger = {
    label,
    onOpen: () => {
      updateDelivery({ isEditing: true, made: undefined });
      focusShown(heading);
    },
  };
  // Below 1024 px the same button stands under the fields. Focus comes back to the
  // one this width shows.
  const canTurnOff = read.on === true && !isSwitchLocked && isReady && storedVersion !== null;
  const turnOff = (isDesk: boolean) =>
    canTurnOff && (
      <OperatorControl operation={CHANGE_DELIVERY}>
        {(blocked) => {
          const { ref, ...props } = asked.trigger;
          return (
            <button
              {...props}
              className={cn(TEXT_BUTTON, !isDesk && '-ml-2')}
              disabled={blocked !== undefined}
              onClick={() => {
                // The question takes the place of the last outcome and its test.
                updateDelivery({ made: undefined });
                props.onClick();
              }}
              ref={(wide === true) === isDesk ? ref : undefined}
            >
              Turn delivery off
            </button>
          );
        }}
      </OperatorControl>
    );
  const action = asked.isOpen ? undefined : (
    <>
      {turnOff(true)}
      {isEditing ? (
        <button
          aria-disabled={task.isPending}
          className={TEXT_BUTTON}
          onClick={() => {
            if (!task.isPending) {
              close({});
            }
          }}
          type="button"
        >
          Close
        </button>
      ) : (
        canChange && (
          <OperatorControl operation={CHANGE_DELIVERY}>
            {(blocked) => (
              <InspectorTrigger blocked={blocked} trigger={{ ...trigger, ref: deskTrigger }} />
            )}
          </OperatorControl>
        )
      )}
    </>
  );
  let bar: ReactNode;
  if (isEditing) {
    bar = (
      <EditBar
        apply={applyDelivery(drafting, read)}
        blocked={state === 'blocked' ? HUB_UNREACHABLE : missing}
        canApply={drafted.length > 0}
        draft={words}
        isPending={task.isPending}
        onApply={() => {
          void apply();
        }}
        onClose={() => close({})}
        onDiscard={() =>
          close({
            draft: undefined,
            refusal: undefined,
            rounds: emptied(task.rounds, ['topic', 'token']),
          })
        }
        outcome={refused ?? pending ?? made}
      />
    );
  } else {
    bar = (
      <RestBar
        back={backAfter}
        next={isNext ? <DeliveryTest delivery={read} isNext /> : undefined}
        operation={CHANGE_DELIVERY}
        outcome={outcome}
        trigger={canChange ? { ...trigger, ref: phoneTrigger } : undefined}
      />
    );
  }
  return (
    <Inspector
      action={action}
      back={back}
      bar={asked.isOpen ? undefined : bar}
      heading={heading}
      title="ntfy channel"
    >
      {asked.isOpen && (
        <InspectorPart>
          <TurnOff asked={asked} heading={heading} isDrafting={count > 0} read={read} />
        </InspectorPart>
      )}
      {!asked.isOpen && (
        <>
          {isSetup && (
            <InspectorPart>
              The Hub can push alerts to one ntfy topic. Without it, alerts show only on this
              dashboard.
            </InspectorPart>
          )}
          {read.unreadable.length > 0 && (
            <InspectorPart>
              <StatusLabel mark="warning">
                The Hub’s System cannot read the stored {secretNames(read.unreadable)}, so no alert
                is sent. Enter {read.unreadable.length === 1 ? 'it' : 'them'} again.
              </StatusLabel>
            </InspectorPart>
          )}
          {read.on === false && !isSetup && !isEditing && isReady && !isSwitchLocked && (
            <TurnOn heading={heading} read={read} />
          )}
          {(!isSetup || isEditing) && (
            <InspectorPart>
              <NextAlert drafting={drafting} isEditing={isEditing} read={read} />
              {!isEditing &&
                (state === 'usable' || state === 'blocked') &&
                locked.map((field) => (
                  <LockedFieldDraft drafting={drafting} field={field} key={field} />
                ))}
            </InspectorPart>
          )}
          {isEditing && (
            <InspectorPart className="space-y-4">
              <DraftText drafting={drafting} now={now} read={read} />
              <DeliveryFields drafting={drafting} errors={errorsOf(drafting)} read={read} />
            </InspectorPart>
          )}
          {!isEditing && isNext && canChange && (
            // The test has taken the trigger's place in the foot of a phone page.
            <OperatorControl operation={CHANGE_DELIVERY}>
              {(blocked) => (
                <InspectorPart className="lg:hidden">
                  <InspectorTrigger blocked={blocked} trigger={trigger} />
                </InspectorPart>
              )}
            </OperatorControl>
          )}
          {canTurnOff && state !== 'hidden' && (
            <InspectorPart className="py-1.5 lg:hidden">{turnOff(false)}</InspectorPart>
          )}
          <DeliveryLocks heading={heading} read={read} />
        </>
      )}
    </Inspector>
  );
}
