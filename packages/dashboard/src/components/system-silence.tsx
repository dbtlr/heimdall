import {
  DURATION_HELP,
  parseDuration,
  SilenceClearedSchema,
  SilenceSetSchema,
} from '@heimdall/schema';
import type { OperatorSilence } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import {
  dayAndClock,
  isSameSilence,
  overtakenLine,
  resumedText,
  setLine,
  setParts,
  SILENCE_PRESETS,
  unconfirmedOutcome,
} from '../lib/silence.ts';
import { formatAhead } from '../lib/time.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import type { Silence } from '../server/silences-types.ts';
import type { SystemDetail } from '../server/system-detail-types.ts';
import { browser } from './auto-refresh.tsx';
import { DateTime, InZone } from './date-time.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';
import { notify } from './patterns/notice.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { DraftNotice } from './patterns/setting-outcome.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// A System's silence on its page: a line for every browser that says who set it and
// until when, and for an approved one the button in the header with the dialog that
// sets, moves or clears it. It holds alert delivery only.

type Detail = Pick<SystemDetail, 'name' | 'now' | 'paired' | 'silence'>;

// The time by the dashboard's server, which read `readAt`, counted on from
// there. A device's own clock can be wrong, and the Hub would take the end it gave.
const useServerNow = (readAt: number): number => {
  const [now, setNow] = useState(readAt);
  const [given, setGiven] = useState(readAt);
  if (given !== readAt) {
    setGiven(readAt);
    setNow(readAt);
  }
  useEffect(() => {
    const start = performance.now();
    return browser.repeat(() => setNow(Math.round(readAt + performance.now() - start)), 1000);
  }, [readAt]);
  return now;
};

const fromAnswer = ({ id, setAt, setBy, until }: OperatorSilence): Silence => ({
  id,
  setAt: Date.parse(setAt),
  setBy,
  until: Date.parse(until),
});

type SystemSilenceState = {
  // The silence that holds now.
  current: Silence | undefined;
  detail: Detail;
  // The status line, which takes focus once the header's button is gone.
  line: RefObject<HTMLParagraphElement | null>;
  now: number;
  // Shows the Hub's answer to a change until the page is read again.
  onAnswer: (silence: Silence | undefined) => void;
  reasonId: string;
};

const SilenceContext = createContext<SystemSilenceState | undefined>(undefined);

const useSilence = (): SystemSilenceState => {
  const silence = useContext(SilenceContext);
  if (silence === undefined) {
    throw new Error('Render a SystemSilenceProvider above this.');
  }
  return silence;
};

// Shares one System's silence between the header's button and the line under it.
export function SystemSilenceProvider({
  children,
  detail,
}: {
  children: ReactNode;
  detail: Detail;
}) {
  const now = useServerNow(detail.now);
  const line = useRef<HTMLParagraphElement>(null);
  const reasonId = useId();
  const [answered, setAnswered] = useState<{ detail: Detail; silence: Silence | undefined }>();
  const read = answered?.detail === detail ? answered.silence : detail.silence;
  return (
    <SilenceContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- it changes with every second it counts.
      value={{
        current: read !== undefined && read.until > now ? read : undefined,
        detail,
        line,
        now,
        onAnswer: (silence) => setAnswered({ detail, silence }),
        reasonId,
      }}
    >
      {children}
    </SilenceContext>
  );
}

// In the System's header: one button in one place, as wide for either label. On a
// phone it has a row of its own.
export function SilenceAlertsButton() {
  // Another System starts with no open dialog.
  return <SilenceTask key={useSilence().detail.name} />;
}

function SilenceTask() {
  const { current, detail, line, reasonId } = useSilence();
  const trigger = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  // Each opening starts afresh.
  const [opening, setOpening] = useState(0);
  return (
    <>
      {detail.paired && (
        <OperatorControl operation="set_silence">
          {(blocked) => (
            <div className="max-sm:basis-full max-sm:pb-2">
              <button
                aria-describedby={blocked === undefined ? undefined : reasonId}
                aria-disabled={blocked !== undefined}
                aria-haspopup="dialog"
                className={cn(BUTTON_LOOKS.quiet, 'min-w-[9.125rem]')}
                onClick={() => {
                  if (blocked === undefined) {
                    setOpening(opening + 1);
                    setOpen(true);
                  }
                }}
                ref={trigger}
                type="button"
              >
                {current === undefined ? 'Silence alerts' : 'Change silence'}
              </button>
            </div>
          )}
        </OperatorControl>
      )}
      <SilenceDialog
        isOpen={isOpen}
        key={opening}
        onClose={() => setOpen(false)}
        returnTo={[trigger, line]}
      />
    </>
  );
}

// Under the System's header, for every browser: whether a silence holds, until when
// and by whom. Its room stays the same, so nothing below it moves as one starts or
// ends. The setter's name gives way before a line would wrap.
export function SystemSilence() {
  const { current, detail, line, now, reasonId } = useSilence();
  if (!detail.paired) {
    return null;
  }
  return (
    <>
      <p
        className="-mt-2.5 mb-3 flex min-h-10 gap-x-1 rounded-sm text-[13px] leading-5 text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 max-lg:flex-col lg:min-h-5"
        data-silence
        ref={line}
        tabIndex={-1}
      >
        {current === undefined ? (
          'Alerts are not silenced.'
        ) : (
          <InZone>
            {(timeZone) => {
              const { at, by } = setParts(current, now, timeZone);
              return (
                <>
                  <span className="flex-none">
                    <b className="font-semibold text-foreground">
                      Silenced until <DateTime at={current.until} format="ahead" now={now} />.
                    </b>{' '}
                    Conditions still count.
                  </span>{' '}
                  <span className="flex min-w-0 gap-x-1">
                    <span className="truncate">{by}</span> <span className="flex-none">{at}</span>
                  </span>
                </>
              );
            }}
          </InZone>
        )}
      </p>
      <OperatorControl operation="set_silence">
        {(blocked) =>
          blocked !== undefined && (
            <p className="mb-3 text-[13px] text-muted-foreground" id={reasonId}>
              {blocked}
            </p>
          )
        }
      </OperatorControl>
    </>
  );
}

type Preset = (typeof SILENCE_PRESETS)[number]['value'];

// Says when alert delivery starts again: a preset, or a duration as the CLI takes it,
// which stands in for the preset while there is one. The end counts on while the
// dialog is open. It turns to what holds now if the silence ends or is replaced
// meanwhile, and keeps what was typed.
function SilenceDialog({
  isOpen,
  onClose,
  returnTo,
}: {
  isOpen: boolean;
  onClose: () => void;
  returnTo: readonly RefObject<HTMLElement | null>[];
}) {
  const { current, detail, now, onAnswer } = useSilence();
  const { access, send } = useOperator();
  const router = useRouter();
  const timeZone = useTimeZone() ?? 'UTC';
  const formId = useId();
  const [opened] = useState(current);
  const [preset, setPreset] = useState<Preset>('2h');
  const [other, setOther] = useState('');
  const [isChecked, setChecked] = useState(false);
  const [isPending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  // The end whose request got no usable answer.
  const [lost, setLost] = useState<number>();
  const field = useRef<HTMLInputElement>(null);
  const wayOut = useRef<HTMLButtonElement>(null);

  const { name: system, paired } = detail;
  const typed = other.trim();
  const ms = parseDuration(typed === '' ? preset : typed);
  const until = ms === undefined ? undefined : now + ms;
  const canSet = paired && controlState(access, 'set_silence') !== 'hidden';
  const isBlocked = access.kind === 'unreachable';
  const shown = { current, now, paired, system, timeZone };

  const finish = (end: number) => {
    onClose();
    notify({ kind: 'done', text: `${system} is silent until ${formatAhead(end, now, timeZone)}.` });
  };
  const hasTurnedUp = isOpen && lost !== undefined && current?.until === lost;
  useEffect(() => {
    if (hasTurnedUp) {
      finish(lost);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when the silence is there after all.
  }, [hasTurnedUp]);

  const submit = async () => {
    if (isPending || isBlocked || !canSet) {
      return;
    }
    if (until === undefined) {
      setChecked(true);
      field.current?.focus();
      return;
    }
    setPending(true);
    setRefusal(undefined);
    setLost(undefined);
    const sent = await send({
      answers: SilenceSetSchema,
      body: { until: new Date(until).toISOString() },
      method: 'PUT',
      path: `/systems/${system}/silence`,
    });
    setPending(false);
    if (sent.kind === 'done') {
      const silence = fromAnswer(sent.answer.silence);
      onAnswer(silence);
      finish(silence.until);
    } else if (sent.kind === 'unknown') {
      setLost(until);
    } else {
      setRefusal(sent.error);
      // The Hub knows something of this System that the page does not.
      void router.invalidate();
    }
  };

  let outcome: Outcome | undefined;
  if (isPending) {
    outcome = {
      detail: 'Alert messages that are already being sent finish first.',
      kind: 'working',
      text: 'Waiting for the Hub…',
    };
  } else if (!paired) {
    outcome = {
      kind: 'failed',
      text: `${system} is no longer paired, so there are no alerts to silence.`,
    };
  } else if (lost !== undefined) {
    outcome = unconfirmedOutcome(shown);
  } else if (refusal !== undefined || !canSet) {
    outcome = {
      kind: 'failed',
      text: refusal ?? 'This browser is no longer approved, so nothing changed.',
    };
  }
  let action = current === undefined ? 'Silence alerts' : 'Change silence';
  if (until !== undefined) {
    const length = SILENCE_PRESETS.find(({ value }) => value === preset)?.label ?? preset;
    action =
      current === undefined
        ? `Silence for ${typed === '' ? length : typed}`
        : `Silence until ${formatAhead(until, now, timeZone)}`;
  }
  return (
    <TaskDialog
      foot={
        <>
          <OutcomeLine className="not-empty:pb-3" outcome={outcome} />
          {isBlocked && (
            <p className="pb-3 text-[13px] text-muted-foreground" id={`${formId}-blocked`}>
              {HUB_UNREACHABLE}
            </p>
          )}
          <TaskButtons>
            <button
              aria-disabled={isPending}
              className={BUTTON_LOOKS.quiet}
              onClick={() => {
                if (!isPending) {
                  onClose();
                }
              }}
              ref={wayOut}
              type="button"
            >
              {canSet ? 'Cancel' : 'Close'}
            </button>
            {canSet && (
              <button
                aria-describedby={isBlocked ? `${formId}-blocked` : undefined}
                aria-disabled={isPending || isBlocked}
                className={BUTTON_LOOKS.primary}
                form={formId}
                type="submit"
              >
                {action}
              </button>
            )}
          </TaskButtons>
        </>
      }
      isHeld={isPending}
      isOpen={isOpen}
      onClose={onClose}
      returnTo={returnTo}
      title={
        current === undefined ? `Silence alerts for ${system}` : `Change the silence on ${system}`
      }
    >
      <DraftNotice className="text-[13px]">
        {!isPending && !isSameSilence(opened, current) && overtakenLine(opened, shown)}
      </DraftNotice>
      <ClearSilence onCleared={onClose} returnTo={wayOut} timeZone={timeZone} />
      <form
        className="space-y-3"
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ExclusiveChoice<Preset | 'other'>
          className="-my-1.5 flex w-full *:flex-1 [&_[data-selection]]:w-full [&_[data-selection]]:justify-center"
          label="How long"
          onChange={(next) => {
            if (next !== 'other') {
              setPreset(next);
              setOther('');
              setChecked(false);
            }
          }}
          options={SILENCE_PRESETS}
          value={typed === '' ? preset : 'other'}
        />
        <TextField
          autoCapitalize="none"
          autoComplete="off"
          error={isChecked && ms === undefined ? DURATION_HELP : undefined}
          label="Or another length"
          onBlur={() => setChecked(true)}
          onChange={(next) => {
            setOther(next);
            setChecked(false);
          }}
          placeholder="45m, 3d, up to 365d"
          ref={field}
          spellCheck={false}
          value={other}
        />
        <p>
          {until === undefined ? (
            'Give a length to see when it ends.'
          ) : (
            <>
              {current === undefined ? 'Ends ' : 'New end: '}
              <b className="font-semibold">{dayAndClock(until, now, timeZone)}</b>
              {current === undefined ? '.' : ', counted from now.'}
            </>
          )}{' '}
          {current === undefined && 'Conditions still show and count toward its health.'}
        </p>
      </form>
    </TaskDialog>
  );
}

// In the dialog of a silence that holds: who set it, when it ends, and the command
// that ends it now, which asks first. A question about a silence that is gone or
// replaced meanwhile closes, unless its answer is still out.
function ClearSilence({
  onCleared,
  returnTo,
  timeZone,
}: {
  onCleared: () => void;
  returnTo: RefObject<HTMLElement | null>;
  timeZone: string;
}) {
  const { current, detail, now, onAnswer } = useSilence();
  const { send } = useOperator();
  const asked = useConfirmation();
  const [asking, setAsking] = useState<Silence>();
  const [isOut, setOut] = useState(false);
  const isOvertaken = asked.isOpen && !isOut && !isSameSilence(asking, current);
  const { close } = asked;
  useEffect(() => {
    if (isOvertaken) {
      close();
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `close` is new with every render.
  }, [isOvertaken]);
  return (
    <>
      {current !== undefined && (
        <div>
          <p className="text-[13px] wrap-anywhere text-muted-foreground">
            {setLine(current, now, timeZone)} Ends {dayAndClock(current.until, now, timeZone)}.
          </p>
          {current.id !== undefined && detail.paired && (
            <OperatorControl operation="clear_silence">
              {(blocked) => (
                <button
                  {...asked.trigger}
                  className={cn(BUTTON_LOOKS.text, '-mx-2 underline')}
                  disabled={blocked !== undefined}
                  onClick={() => {
                    setAsking(current);
                    asked.open();
                  }}
                >
                  Clear silence now
                </button>
              )}
            </OperatorControl>
          )}
        </div>
      )}
      <Confirmation
        asked={asked}
        confirm="Clear silence"
        onConfirm={async () => {
          setOut(true);
          const sent = await send({
            answers: SilenceClearedSchema,
            method: 'DELETE',
            path: `/silences/${asking?.id ?? ''}`,
          });
          setOut(false);
          return sent;
        }}
        onDone={({ change }) => {
          onCleared();
          if (change === null) {
            notify({ kind: 'done', text: 'That silence no longer held, so nothing changed.' });
          } else {
            onAnswer(undefined);
            notify({ kind: 'done', text: `Silence cleared.${resumedText(detail)}` });
          }
        }}
        returnTo={returnTo}
        title={`Clear the silence on ${detail.name}?`}
      >
        {asking !== undefined && `It would end ${dayAndClock(asking.until, now, timeZone)}. `}
        Once it is cleared, alert delivery resumes within a minute. A Condition at alert that was
        not pushed before the silence is pushed then.
      </Confirmation>
    </>
  );
}
