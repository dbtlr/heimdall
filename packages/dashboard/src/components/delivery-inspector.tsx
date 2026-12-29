import { DeliveryReleasedSchema, DeliverySettingsChangedSchema } from '@heimdall/schema';
import type { DeliverySecret } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  CHANGE_DELIVERY,
  deliveryTask,
  emptied,
  isFound,
  leftOf,
  secretsIn,
  storedOf,
  updateDelivery,
  useChannelDraft,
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
import { FOUND } from '../lib/setting-refusal.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useMadeNotice } from '../lib/use-made-notice.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { DateTime } from './date-time.tsx';
import { DeliveryFields, LockedFieldDraft } from './delivery-fields.tsx';
import { NextAlert } from './delivery-parts.tsx';
import { TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import {
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
  SettingEditor,
} from './patterns/list-inspector.tsx';
import { notify } from './patterns/notice.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import { DraftNotice, pendingOutcome, refusedOutcome } from './patterns/setting-outcome.tsx';
import { notApplied } from './patterns/source-label.tsx';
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

const MANAGED_DRAFT =
  'Take what is managed out of your draft, or close this and release the lock under Managed settings.';

const refusedDelivery = (
  { changes, task: { refusal } }: DeliveryDrafting,
  { now, read }: { now: number; read: DeliveryRead },
): Outcome | undefined => {
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      const uses =
        read.server === null ? 'Delivery is not set up.' : `Delivery still uses ${read.server}.`;
      return refusedOutcome(`${invalidHeadline(refusal.problems)} ${uses}`);
    }
    case 'locked': {
      return refusedOutcome(`${lockedDelivery(refusal.locked)} ${MANAGED_DRAFT}`);
    }
    case 'lost': {
      const secrets = secretsIn(refusal.sent);
      return {
        kind: 'unknown',
        ...(secrets.length === 0
          ? { text: refusal.error }
          : {
              detail: <SecretsNow now={now} read={read} secrets={secrets} />,
              text: 'The answer was lost, so the Hub may or may not have this change.',
            }),
      };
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

// Above the fields: what somebody else changed under the draft.
function MovedDelivery({ drafting, now }: { drafting: DeliveryDrafting; now: number }) {
  const { refusal } = drafting.task;
  // How a secret of a lost change is stored now is said already.
  const lost = refusal?.kind === 'lost' ? secretsIn(refusal.sent) : [];
  const changes = drafting.changes.filter(
    ({ field }) => !lost.some((each) => field === `channel.${each}`),
  );
  return (
    <DraftNotice className="text-muted-foreground">
      {changes.length > 0 && (
        <>
          <Moved changes={changes} now={now} />
          Your draft is kept. Check it against what is stored now, then apply it.
        </>
      )}
    </DraftNotice>
  );
}

// What to do after a change that the next alert goes by.
const TRY_IT =
  'Send a test message from the Delivery card to check that ntfy accepts it. Everyone who receives these alerts gets it.';

// Sends the draft, and keeps it with the reason when that fails.
const useApply = (
  drafting: DeliveryDrafting,
  read: DeliveryRead,
  onMade: ReturnType<typeof useMadeNotice>,
) => {
  const change = useSettingChange<DeliveryDraft | undefined>();
  const found = isFound(read, drafting.task);
  const { stored } = read;
  const { storedVersion } = read.version;
  useEffect(() => {
    if (found) {
      const { draft, refusal } = deliveryTask();
      const sent = refusal?.kind === 'lost' ? refusal.sent : undefined;
      updateDelivery({ ...afterSend(draft, sent, stored), refusal: undefined });
      onMade({ text: FOUND }, storedVersion ?? 0);
    }
  }, [found, onMade, stored, storedVersion]);
  return async () => {
    const { drafted, input, isSetup, problems } = drafting;
    if (problems.length > 0) {
      updateDelivery({ refusal: { kind: 'invalid', problems } });
      return;
    }
    const sent = deliveryTask().draft;
    const text = appliedDelivery(drafting, read);
    const canTurnOn = storedOf(read, 'on')?.manager == null;
    const isOn = isSetup ? canTurnOn : read.on === true;
    const isTried = isOn && drafted.some((field) => field !== 'dashboard');
    updateDelivery({ isPending: true, refusal: undefined });
    const result = await change(sent, {
      ...PATH,
      answers: DeliverySettingsChangedSchema,
      body: { ...input, ...(isSetup && canTurnOn && { on: true }), version: versionOf(read) },
    });
    if (result.kind === 'refused') {
      updateDelivery({ isPending: false, refusal: result.refusal });
      return;
    }
    updateDelivery({ ...afterSend(deliveryTask().draft, sent, stored), isPending: false });
    onMade({ text, ...(isTried && { detail: TRY_IT }) }, result.answer.delivery.version);
  };
};

// What the editor holds once the Hub has `sent`: whatever was typed after it went
// out, in the editor it is being typed in, and an empty field for each secret it took.
const afterSend = (
  draft: DeliveryDraft | undefined,
  sent: DeliveryDraft | undefined,
  stored: DeliveryRead['stored'],
): Pick<DeliveryTask, 'draft' | 'isEditing' | 'rounds'> => {
  const left = leftOf(draft, sent, stored);
  return {
    draft: left,
    isEditing: left !== undefined && deliveryTask().isEditing,
    rounds: emptied(
      deliveryTask().rounds,
      secretsIn(sent).filter((secret) => left?.secrets[secret] === undefined),
    ),
  };
};

// Turns delivery on or off, apart from any draft of the channel.
const useSwitch = (read: DeliveryRead, onMade: ReturnType<typeof useMadeNotice>) => {
  const change = useHubChange();
  const router = useRouter();
  return async (on: boolean) => {
    const sent = await change({
      ...PATH,
      answers: DeliverySettingsChangedSchema,
      body: { on, version: versionOf(read) },
    });
    if (sent.kind === 'done') {
      onMade(
        on
          ? { detail: TRY_IT, text: `Alerts go to ${hostOf(read.server ?? '')}.` }
          : { text: 'Delivery is off, and the channel is kept.' },
        sent.answer.delivery.version,
      );
    } else if (sent.kind === 'refused') {
      void router.invalidate();
    }
    return sent;
  };
};

type SwitchProps = {
  heading: RefObject<HTMLHeadingElement | null>;
  onMade: ReturnType<typeof useMadeNotice>;
  read: DeliveryRead;
};

// The question stays while its button goes, with the state it changed or with this
// browser's approval.
function TurnOff({
  canTurnOff,
  heading,
  isDrafting,
  onMade,
  read,
}: SwitchProps & { canTurnOff: boolean; isDrafting: boolean }) {
  const asked = useConfirmation();
  const turn = useSwitch(read, onMade);
  return (
    <>
      {canTurnOff && (
        <OperatorControl operation={CHANGE_DELIVERY}>
          {(blocked) => (
            <InspectorPart className="py-1.5">
              <button
                {...asked.trigger}
                className={`${TEXT_BUTTON} -ml-2`}
                disabled={blocked !== undefined}
              >
                Turn delivery off
              </button>
            </InspectorPart>
          )}
        </OperatorControl>
      )}
      <Confirmation
        asked={asked}
        changes={[
          'The Hub pushes no alert or recovery message to ntfy.',
          'An alert that starts and clears while delivery is off is never pushed.',
        ]}
        confirm="Turn delivery off"
        onConfirm={() => turn(false)}
        operation={CHANGE_DELIVERY}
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
    </>
  );
}

// Delivery that is off keeps its channel, so one button brings it back.
function TurnOn({ heading, onMade, read }: SwitchProps) {
  const turn = useSwitch(read, onMade);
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
              const failed = outcomeOf(sent);
              if (failed === undefined) {
                // This button leaves with the state it changed.
                focusShown(heading);
              } else {
                notify(failed, { about: DELIVERY });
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

// What the notices about delivery are about, so the latest one stands alone.
const DELIVERY = 'delivery';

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
function DeliveryLocks({ heading, onMade, read }: SwitchProps) {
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
                onMade(
                  {
                    text: `${capitalized(name)} is no longer managed by ${manager}. It stays as it is.`,
                  },
                  sent.answer.delivery.version,
                );
                // A refusal for the lock that is gone.
                updateDelivery({ refusal: undefined });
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

// Why the draft cannot be sent yet, or undefined.
const missingIn = (
  { drafted, isSetup, locked, outdated, toEnter }: DeliveryDrafting,
  read: DeliveryRead,
): string | undefined => {
  const [firstLocked] = locked;
  if (firstLocked !== undefined) {
    return `Take what ${storedOf(read, firstLocked)?.manager ?? 'a manager'} manages out of the draft first.`;
  }
  if (isSetup) {
    const need = [
      ...(drafted.includes('channel.server') ? [] : ['ntfy server']),
      ...(toEnter.length > 0 ? ['topic'] : []),
      ...(drafted.includes('dashboard') || storedOf(read, 'dashboard') !== undefined
        ? []
        : ['dashboard address']),
    ];
    return drafted.length + outdated.length === 0 || need.length === 0
      ? undefined
      : `Give the ${listNames(need)} to turn delivery on.`;
  }
  if (toEnter.length > 0) {
    return `Enter the ${secretNames(toEnter)} again. The Hub never sends ${toEnter.length === 1 ? 'it' : 'them'} to a server that ${toEnter.length === 1 ? 'it was' : 'they were'} not entered for.`;
  }
  return outdated.length > 0
    ? `Enter the ${secretNames(outdated)} again, or discard the draft.`
    : undefined;
};

const close = (left: Partial<DeliveryTask> = {}) => updateDelivery({ isEditing: false, ...left });

// The ntfy channel: what the next alert looks like and where it goes, and for a
// browser that can change it, the button that opens the editor. `back` leads to the
// list on a phone, and `backAfter` beside what is still true of a change.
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
  const opener = useRef<HTMLElement>(null);
  const { access } = useOperator();
  const drafting = useDeliveryDraft(read);
  const { drafted, isSetup, locked, outdated, task } = drafting;
  const { problem, storedVersion } = read.version;
  const onMade = useMadeNotice(read.version, DELIVERY);
  const apply = useApply(drafting, read, onMade);

  const pending = pendingDelivery(read, now);
  const isChannelLocked = storedOf(read, 'channel.server')?.manager != null;
  const isAllLocked = isChannelLocked && storedOf(read, 'dashboard')?.manager != null;
  const isSwitchLocked = storedOf(read, 'on')?.manager != null;
  const state = controlState(access, CHANGE_DELIVERY);
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it. An open editor stays open.
  const isReady = storedVersion !== null && (pending === undefined || problem !== null);
  const canChange = isReady && !isAllLocked;

  useEffect(
    // Leaving the page closes the editor, and keeps its draft.
    () => () => {
      if (deliveryTask().isEditing) {
        updateDelivery({ isEditing: false });
      }
    },
    [],
  );

  const draft = useChannelDraft(read);
  const count = drafted.length + outdated.length;
  let words: string | undefined;
  if (count > 0) {
    words = isSetup ? 'Not applied' : notApplied(count);
  }
  let label = isChannelLocked ? 'Change dashboard address' : 'Change channel';
  if (isSetup) {
    label = 'Set up delivery';
  }
  const trigger = {
    label,
    onOpen: (button: HTMLButtonElement) => {
      opener.current = button;
      updateDelivery({ isEditing: true });
    },
  };
  return (
    <Inspector
      action={
        canChange && (
          <OperatorControl operation={CHANGE_DELIVERY}>
            {(blocked) => <InspectorTrigger blocked={blocked} trigger={trigger} />}
          </OperatorControl>
        )
      }
      back={back}
      bar={
        <RestBar
          back={backAfter}
          draft={draft}
          operation={CHANGE_DELIVERY}
          outcome={pending}
          trigger={canChange ? trigger : undefined}
        />
      }
      heading={heading}
      title="ntfy channel"
    >
      {isSetup && (
        <InspectorPart>
          The Hub can push alerts to one ntfy topic. Without it, alerts show only on this dashboard.
        </InspectorPart>
      )}
      {read.unreadable.length > 0 && (
        <InspectorPart>
          <StatusLabel mark="warning">
            The Hub’s System cannot read the stored {secretNames(read.unreadable)}, so no alert is
            sent. Enter {read.unreadable.length === 1 ? 'it' : 'them'} again.
          </StatusLabel>
        </InspectorPart>
      )}
      {read.on === false && !isSetup && isReady && !isSwitchLocked && (
        <TurnOn heading={heading} onMade={onMade} read={read} />
      )}
      {!isSetup && (
        <InspectorPart>
          <NextAlert drafting={drafting} isEditing={false} read={read} />
          {(state === 'usable' || state === 'blocked') &&
            locked.map((field) => (
              <LockedFieldDraft drafting={drafting} field={field} key={field} />
            ))}
        </InspectorPart>
      )}
      <TurnOff
        canTurnOff={read.on === true && !isSwitchLocked && isReady}
        heading={heading}
        isDrafting={count > 0}
        onMade={onMade}
        read={read}
      />
      <DeliveryLocks heading={heading} onMade={onMade} read={read} />
      <SettingEditor
        apply={applyDelivery(drafting, read)}
        blocked={state === 'blocked' ? HUB_UNREACHABLE : missingIn(drafting, read)}
        canApply={drafted.length > 0}
        draft={words}
        heading={heading}
        isOpen={task.isEditing}
        isPending={task.isPending}
        isRevoked={state === 'hidden'}
        onApply={() => {
          void apply();
        }}
        onClose={() => close()}
        onDiscard={() =>
          close({
            draft: undefined,
            refusal: undefined,
            rounds: emptied(task.rounds, ['topic', 'token']),
          })
        }
        opener={opener}
        outcome={refusedDelivery(drafting, { now, read }) ?? pending}
        title={isSetup ? 'Set up delivery' : 'ntfy channel'}
      >
        <MovedDelivery drafting={drafting} now={now} />
        <NextAlert drafting={drafting} isEditing read={read} />
        <DeliveryFields drafting={drafting} errors={errorsOf(drafting)} read={read} />
      </SettingEditor>
    </Inspector>
  );
}
