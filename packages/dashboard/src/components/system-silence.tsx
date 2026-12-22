import {
  DURATION_HELP,
  parseDuration,
  SilenceClearedSchema,
  SilenceSetSchema,
} from '@heimdall/schema';
import type { OperatorSilence } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { BellOff } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { controlState } from '../lib/operator.ts';
import type { Sent } from '../lib/operator.ts';
import {
  dayAndClock,
  durationWords,
  isSameSilence,
  noteOutcome,
  overtakenLine,
  SILENCE_PRESETS,
  setLine,
} from '../lib/silence.ts';
import type { SilenceNote } from '../lib/silence.ts';
import { formatAhead, silenceLeft } from '../lib/time.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import type { Silence } from '../server/silences-types.ts';
import type { SystemDetail } from '../server/system-detail-types.ts';
import { browser } from './auto-refresh.tsx';
import { DateTime, InZone } from './date-time.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// A System's silence on its page: who set it and until when, for every browser,
// and for an approved one the button in the header, the panel that sets or
// moves the end, and the question before clearing. It holds alert delivery only.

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

// What can take focus after a task, once it is on the page.
type Places = {
  banner: RefObject<HTMLDivElement | null>;
  change: RefObject<HTMLButtonElement | null>;
  header: RefObject<HTMLButtonElement | null>;
  note: RefObject<HTMLDivElement | null>;
};

type Task = {
  // The Hub's answer to a change, which stands until the page is read again.
  answered?: { detail: Detail; silence: Silence | undefined } | undefined;
  // The silence a confirmation asks about, and whether its change is out.
  asking?: { isOut: boolean; silence: Silence } | undefined;
  // Where focus goes next. `since` waits for a read other than that one, and
  // then goes to what it shows.
  focus?: keyof Places | { since: Detail | undefined } | undefined;
  note?: SilenceNote | undefined;
  // The open panel, with the silence that held when it opened.
  opened?: { silence: Silence | undefined } | undefined;
};

type SystemSilenceState = Task & {
  asked: ReturnType<typeof useConfirmation>;
  canSet: boolean;
  current: Silence | undefined;
  detail: Detail;
  now: number;
  panelId: string;
  places: Places;
  toggle: () => void;
  update: (change: Task) => void;
};

const SilenceContext = createContext<SystemSilenceState | undefined>(undefined);

const useSilence = (): SystemSilenceState => {
  const silence = useContext(SilenceContext);
  if (silence === undefined) {
    throw new Error('Render a SystemSilenceProvider above this.');
  }
  return silence;
};

// What the last render showed asks of the next: a task whose silence ended, was
// replaced, or was cleared says so, and one this browser may no longer finish
// closes. Undefined when nothing overtook it.
const overtaken = (
  { asking, note, opened }: Task,
  {
    canSet,
    current,
    now,
    was,
  }: {
    canSet: boolean;
    current: Silence | undefined;
    now: number;
    was: Silence | undefined;
  },
): Task | undefined => {
  if (!canSet && (opened !== undefined || asking?.isOut === false)) {
    return { asking: undefined, focus: 'note', opened: undefined };
  }
  if (note?.kind === 'unconfirmed' && current?.until === note.until) {
    // The silence whose answer was lost is there after all.
    return { focus: 'banner', note: undefined, opened: undefined };
  }
  if (asking?.isOut === true) {
    return undefined;
  }
  if (asking !== undefined && !isSameSilence(asking.silence, current)) {
    return {
      asking: undefined,
      focus: current === undefined ? 'header' : 'banner',
      note: { kind: 'overtaken', was: asking.silence },
    };
  }
  // An open panel says this itself.
  return opened === undefined && was !== undefined && current === undefined && was.until <= now
    ? { note: { kind: 'overtaken', was } }
    : undefined;
};

// Closes a confirmation without moving focus, which its next place takes.
const NOWHERE = { current: null };

// Shares one System's silence, and the open task about it, between the header's
// button and what is under it. Another System starts with no task.
export function SystemSilenceProvider({
  children,
  detail,
}: {
  children: ReactNode;
  detail: Detail;
}) {
  const system = detail.name;
  const { access } = useOperator();
  const now = useServerNow(detail.now);
  const asked = useConfirmation();
  const panelId = useId();
  const places: Places = {
    banner: useRef<HTMLDivElement>(null),
    change: useRef<HTMLButtonElement>(null),
    header: useRef<HTMLButtonElement>(null),
    note: useRef<HTMLDivElement>(null),
  };
  const [held, setHeld] = useState<{ system: string; task: Task }>({ system, task: {} });
  if (held.system !== system) {
    setHeld({ system, task: {} });
  }
  const task = held.system === system ? held.task : {};
  // An answer for a System that is no longer on screen changes nothing here.
  const update = (change: Task) =>
    setHeld((last) =>
      last.system === system ? { system, task: { ...last.task, ...change } } : last,
    );

  const read = task.answered?.detail === detail ? task.answered.silence : detail.silence;
  const current = read !== undefined && read.until > now ? read : undefined;
  const canSet = detail.paired && controlState(access, 'set_silence') !== 'hidden';

  const last = useRef({ silence: current, system });
  useEffect(() => {
    const was = last.current;
    last.current = { silence: current, system };
    const change = overtaken(task, {
      canSet,
      current,
      now,
      was: was.system === system ? was.silence : undefined,
    });
    if (change !== undefined) {
      update(change);
    } else if (task.asking?.isOut === false && !asked.isOpen) {
      update({ asking: undefined });
    }
    if (asked.isOpen && task.asking === undefined) {
      asked.close(NOWHERE);
    }
    const { focus } = task;
    if (focus === undefined || (typeof focus === 'object' && focus.since === detail)) {
      return;
    }
    // A request is over with this render, whether or not its place is there:
    // one that waited for its place would move focus long after its task.
    let shown: keyof Places = canSet ? 'header' : 'note';
    if (current !== undefined) {
      shown = 'banner';
    }
    const place = typeof focus === 'object' ? null : places[focus].current;
    // A person who went elsewhere while the page was read stays there.
    const isFree =
      typeof focus === 'string' ||
      document.activeElement === document.body ||
      places.banner.current?.contains(document.activeElement) === true;
    if (isFree) {
      (place ?? places[shown].current ?? places.note.current)?.focus();
    }
    update({ focus: undefined });
  });

  const toggle = () =>
    update(
      task.opened === undefined
        ? { asking: undefined, note: undefined, opened: { silence: current } }
        : {
            focus: current === undefined ? 'header' : 'change',
            note: undefined,
            opened: undefined,
          },
    );
  return (
    <SilenceContext
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- it changes with every second it counts.
      value={{ ...task, asked, canSet, current, detail, now, panelId, places, toggle, update }}
    >
      {children}
    </SilenceContext>
  );
}

// A quiet button that shows whether what it opens is open.
const TRIGGER = cn(
  BUTTON_LOOKS.quiet,
  'aria-expanded:border-select aria-expanded:bg-[color-mix(in_srgb,var(--select)_13%,var(--card))]',
);

// In the System's header while no silence holds: opens the panel under it. On a
// phone it has a row of its own.
export function SilenceAlertsButton() {
  const { current, detail, opened, panelId, places, toggle } = useSilence();
  if (!detail.paired || current !== undefined) {
    return null;
  }
  return (
    <OperatorControl operation="set_silence">
      {(blocked) => (
        <div className="max-sm:basis-full max-sm:pb-2">
          <button
            aria-controls={opened === undefined ? undefined : panelId}
            aria-describedby={blocked === undefined ? undefined : `${panelId}-blocked`}
            aria-expanded={opened !== undefined}
            className={cn(TRIGGER, 'inline-flex items-center gap-2')}
            disabled={blocked !== undefined}
            onClick={toggle}
            ref={places.header}
            type="button"
          >
            <BellOff aria-hidden="true" className="size-4 flex-none" />
            Silence alerts
          </button>
        </div>
      )}
    </OperatorControl>
  );
}

// Why the controls of this page are disabled, while the Hub cannot be reached.
function Blocked() {
  const { panelId } = useSilence();
  return (
    <OperatorControl operation="set_silence">
      {(blocked) =>
        blocked !== undefined && (
          <p className="mb-2 text-[13px] text-muted-foreground" id={`${panelId}-blocked`}>
            {blocked}
          </p>
        )
      }
    </OperatorControl>
  );
}

// Across the top of a silenced System's page, on every tab: until when, by
// whom, and what goes on. "until <when>" and the second line wait for the
// viewer's zone.
function Banner({ silence }: { silence: Silence }) {
  const { asked, detail, now, opened, panelId, places, toggle, update } = useSilence();
  const { id } = silence;
  return (
    <div
      aria-labelledby={`${panelId}-banner`}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-2 card-surface rounded-xl border border-dashed border-dim px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
      ref={places.banner}
      role="group"
      tabIndex={-1}
    >
      <div className="min-w-0">
        <p id={`${panelId}-banner`}>
          Alerts silenced
          <InZone>
            {() => (
              <>
                {' '}
                until <DateTime at={silence.until} format="ahead" now={now} />
              </>
            )}
          </InZone>{' '}
          · {silenceLeft(now, silence.until)} left. Conditions still show and count toward health.
        </p>
        <p className="mt-1 min-h-4 text-xs wrap-anywhere text-muted-foreground">
          <InZone>{(timeZone) => setLine(silence, now, timeZone)}</InZone>
        </p>
        <Blocked />
      </div>
      <div className="flex flex-wrap gap-2 empty:hidden">
        <OperatorControl operation="set_silence">
          {(blocked) => (
            <button
              aria-controls={opened === undefined ? undefined : panelId}
              aria-describedby={blocked === undefined ? undefined : `${panelId}-blocked`}
              aria-expanded={opened !== undefined}
              className={TRIGGER}
              disabled={blocked !== undefined}
              onClick={toggle}
              ref={places.change}
              type="button"
            >
              Change end
            </button>
          )}
        </OperatorControl>
        {id !== undefined && detail.paired && (
          <OperatorControl operation="clear_silence">
            {(blocked) => (
              <button
                {...asked.trigger}
                aria-describedby={blocked === undefined ? undefined : `${panelId}-blocked`}
                className={TRIGGER}
                disabled={blocked !== undefined}
                onClick={() => {
                  update({
                    asking: asked.isOpen ? undefined : { isOut: false, silence },
                    note: undefined,
                    opened: undefined,
                  });
                  asked.trigger.onClick();
                }}
              >
                Clear silence
              </button>
            )}
          </OperatorControl>
        )}
      </div>
    </div>
  );
}

const CARD = 'card-surface mb-4 rounded-xl border p-4 lg:w-[calc(50%-0.5rem)]';
// Keeps a heading that takes focus clear of the System's header where it sticks.
const HEADING =
  'scroll-mt-4 rounded-sm text-base font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 tall:scroll-mt-60 tall:sm:scroll-mt-48';

// Sets when alert delivery starts again: a preset, or a duration as the CLI
// takes it, which stands in for the preset while there is one. The end it
// resolves to counts on while it is open.
function Panel({ opened }: { opened: { silence: Silence | undefined } }) {
  const { current, detail, note, now, panelId, toggle, update } = useSilence();
  const { access, send } = useOperator();
  const router = useRouter();
  const timeZone = useTimeZone() ?? 'UTC';
  const [preset, setPreset] = useState<(typeof SILENCE_PRESETS)[number]['value']>('2h');
  const [other, setOther] = useState('');
  const [isChecked, setChecked] = useState(false);
  const [isPending, setPending] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const system = detail.name;
  const typed = other.trim();
  const ms = parseDuration(typed === '' ? preset : typed);
  const until = ms === undefined ? undefined : now + ms;
  const isBlocked = access.kind === 'unreachable';
  const shown = { current, now, paired: detail.paired, system, timeZone };

  const submit = async () => {
    if (isPending || isBlocked) {
      return;
    }
    if (until === undefined) {
      setChecked(true);
      otherRef.current?.focus();
      return;
    }
    setPending(true);
    update({ note: undefined });
    const sent = await send({
      answers: SilenceSetSchema,
      body: { until: new Date(until).toISOString() },
      method: 'PUT',
      path: `/systems/${system}/silence`,
    });
    setPending(false);
    if (sent.kind === 'done') {
      update({
        answered: { detail, silence: fromAnswer(sent.answer.silence) },
        focus: 'banner',
        opened: undefined,
      });
    } else if (sent.kind === 'unknown') {
      update({ note: { kind: 'unconfirmed', until } });
    } else {
      update({ note: { error: sent.error, kind: 'refused' } });
      // The Hub knows something of this System that the page does not.
      void router.invalidate();
    }
  };

  let action = 'Silence alerts';
  if (until !== undefined) {
    action =
      current === undefined
        ? `Silence for ${typed === '' ? (SILENCE_PRESETS.find(({ value }) => value === preset)?.label ?? '') : typed}`
        : `Silence until ${formatAhead(until, now, timeZone)}`;
  }
  return (
    <form
      aria-labelledby={`${panelId}-title`}
      className={CARD}
      id={panelId}
      onKeyDown={({ key }) => {
        if (key === 'Escape' && !isPending) {
          toggle();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className={HEADING} id={`${panelId}-title`} ref={headingRef} tabIndex={-1}>
        {current === undefined
          ? `Silence alert delivery for ${system}`
          : 'Change when the silence ends'}
      </h2>
      {!isSameSilence(opened.silence, current) && (
        <p className="mt-1 text-[13px]" role="status">
          {overtakenLine(opened.silence, shown)}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-3.5">
        <div className="flex flex-wrap items-center gap-x-2 max-sm:flex-col max-sm:items-start max-sm:pt-1">
          <span aria-hidden="true" className="text-[13px] text-muted-foreground">
            For
          </span>
          <ExclusiveChoice<(typeof SILENCE_PRESETS)[number]['value'] | 'other'>
            className="max-sm:-ml-2.5"
            label="For"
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
        </div>
        <TextField
          autoCapitalize="none"
          autoComplete="off"
          className="flex-row flex-wrap items-center gap-x-2 *:data-[slot=field-description]:pt-0 *:data-[slot=field-label]:pb-0"
          error={isChecked && ms === undefined ? DURATION_HELP : undefined}
          hint="45m, 3d, up to 365d"
          inputClassName="w-24"
          label="Other"
          onBlur={() => setChecked(true)}
          onChange={(next) => {
            setOther(next);
            setChecked(false);
          }}
          ref={otherRef}
          spellCheck={false}
          value={other}
        />
      </div>
      <p className="mt-1.5 min-h-5 text-sm">
        {until === undefined ? (
          <span className="text-muted-foreground">Give a duration to see when it ends.</span>
        ) : (
          <>
            {current === undefined ? 'Ends ' : 'New end: '}
            <b className="font-semibold">{dayAndClock(until, now, timeZone)}</b>
            {current === undefined
              ? `, in ${durationWords(until - now)}.`
              : `, ${durationWords(until - now)} from now. It replaces ${formatAhead(current.until, now, timeZone)}.`}
          </>
        )}
      </p>
      {current === undefined && (
        <p className="mt-0.5 text-[13px] wrap-anywhere text-muted-foreground">
          Holds alert delivery for {system} only. Its Conditions still show and still count toward
          its health.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2 max-sm:flex-col">
        <button
          aria-disabled={isPending || isBlocked}
          className={cn(BUTTON_LOOKS.primary, 'wrap-anywhere')}
          type="submit"
        >
          {action}
        </button>
        <button
          aria-disabled={isPending}
          className={BUTTON_LOOKS.quiet}
          onClick={() => {
            if (!isPending) {
              toggle();
            }
          }}
          type="button"
        >
          Cancel
        </button>
      </div>
      <OutcomeLine
        className="not-empty:pt-2"
        outcome={
          isPending
            ? {
                detail: 'Alert messages that are already being sent finish first.',
                kind: 'working',
                text: 'Waiting for the Hub…',
              }
            : note && noteOutcome(note, shown)
        }
      />
    </form>
  );
}

// Under the System's header: the banner while a silence holds, then the open
// task about it, or what came of the last one.
export function SystemSilence() {
  const silence = useSilence();
  const { asked, asking, canSet, current, detail, note, now, opened, places, update } = silence;
  const { send } = useOperator();
  const timeZone = useTimeZone();
  const isOpen = opened !== undefined && canSet;
  const clear = async (): Promise<Sent<{ change: unknown }>> => {
    if (asking === undefined) {
      return { error: 'That silence no longer holds.', kind: 'unknown' };
    }
    update({ asking: { ...asking, isOut: true } });
    const sent = await send({
      answers: SilenceClearedSchema,
      method: 'DELETE',
      path: `/silences/${asking.silence.id ?? ''}`,
    });
    if (sent.kind !== 'done') {
      update({
        asking: { ...asking, isOut: false },
        ...(sent.kind === 'refused' && { note: { error: sent.error, kind: 'refused' } }),
      });
    }
    return sent;
  };
  return (
    <div>
      {current !== undefined && <Banner silence={current} />}
      {current === undefined && detail.paired && <Blocked />}
      <div className="rounded-sm" ref={places.note} tabIndex={-1}>
        <OutcomeLine
          className="not-empty:mb-3"
          outcome={
            note === undefined ||
            isOpen ||
            asked.isOpen ||
            timeZone === undefined ||
            (note.kind === 'cleared' && current !== undefined)
              ? undefined
              : noteOutcome(note, {
                  current,
                  now,
                  paired: detail.paired,
                  system: detail.name,
                  timeZone,
                })
          }
        />
      </div>
      {isOpen && <Panel opened={opened} />}
      {asking !== undefined && (
        <Confirmation
          asked={asked}
          className={cn(asked.isOpen && CARD)}
          confirm="Clear silence"
          onConfirm={clear}
          onDone={({ change }) =>
            update({
              answered: change === null ? undefined : { detail, silence: undefined },
              asking: undefined,
              // With nothing to clear, only the next read says what holds.
              focus: { since: change === null ? detail : undefined },
              note:
                change === null ? { kind: 'overtaken', was: asking.silence } : { kind: 'cleared' },
            })
          }
          title={`Clear the silence on ${detail.name}?`}
        >
          {timeZone !== undefined &&
            `It would end ${dayAndClock(asking.silence.until, now, timeZone)}. `}
          Once it is cleared, alert delivery resumes within a minute. A Condition at alert that was
          not pushed before the silence is pushed then.
        </Confirmation>
      )}
    </div>
  );
}
