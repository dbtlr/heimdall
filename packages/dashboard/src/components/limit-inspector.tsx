import { ConditionLimitsChangedSchema } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  draftEdits,
  limitKey,
  managerOf,
  ownValue,
  scopeOfKey,
  systemsSetting,
  valueIn,
  withEdits,
} from '../lib/limit-config.ts';
import type { LimitConfig, LimitsView, Scope } from '../lib/limit-config.ts';
import { limitText } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { ladderLane } from '../lib/limit-ladder.ts';
import { draftAfter, limitTasks, NO_TASK, refusalOf, updateTask } from '../lib/limit-task.ts';
import type { LimitTask } from '../lib/limit-task.ts';
import {
  appliedText,
  applyLabel,
  inheritorsText,
  ownNames,
  reachText,
  setterName,
} from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { listNames } from '../lib/phrase.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { CHANGE_LIMITS, useLimitDraft } from '../lib/use-limit-draft.ts';
import type { Drafting } from '../lib/use-limit-draft.ts';
import {
  AddSystem,
  CollapsedSystems,
  FleetFields,
  openSystems,
  SystemFields,
  TEXT_BUTTON,
} from './limit-fields.tsx';
import { LimitLadder } from './limit-ladder.tsx';
import { LimitLines } from './limit-lines.tsx';
import { LimitLocks } from './limit-locks.tsx';
import { ClockMeaning, LimitMeaning } from './limit-meaning.tsx';
import {
  pendingKeys,
  pendingLimits,
  refusedFields,
  refusedLimits,
  RefusalText,
} from './limit-outcomes.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import {
  EditBar,
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
} from './patterns/list-inspector.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { activeOutcome } from './patterns/setting-outcome.tsx';
import { DraftLabel, notApplied } from './patterns/source-label.tsx';

// Moves focus to whichever of `places` this width shows, once the page has it.
const focusShown = (...places: readonly RefObject<HTMLElement | null>[]) => {
  requestAnimationFrame(() => {
    const shown =
      places.find(({ current }) => (current?.getClientRects().length ?? 0) > 0) ??
      places.find(({ current }) => current !== null);
    shown?.current?.focus({ preventScroll: true });
  });
};

// Which levels get a lane, a sentence or fields, and which Systems a line only.
// `system` is the one the page is narrowed to.
type Levels = { collapsed: string[]; levels: Scope[]; system: string | undefined };

// How many Systems a conflict opens. The line of any other one says that it is in
// conflict.
const MOST_OPENED = 3;

const levelsOf = (
  { conflicts, drafted, kind, next, task, view }: Drafting,
  { isEditing, system }: { isEditing: boolean; system: string | undefined },
): Levels => {
  const refused = task.refusal?.kind === 'invalid' ? task.refusal.problems : [];
  const inConflict = new Set([...refused, ...conflicts].map((each) => each.system));
  const named = isEditing
    ? [
        ...[...drafted].map((key) => scopeOfKey(key).system),
        ...[...inConflict].slice(0, MOST_OPENED),
      ].filter((each) => each !== null)
    : [];
  if (system !== undefined) {
    return { collapsed: [], levels: [null, ...new Set([system, ...named])], system };
  }
  const { collapsed, open } = openSystems(kind, {
    configs: [view.active, view.stored, ...(isEditing ? [next] : [])],
    named: [...named, ...task.opened],
  });
  return { collapsed, levels: [null, ...open], system };
};

// What a lane says beside its name.
const laneNote = (
  drafting: Drafting,
  scope: Scope,
  {
    config,
    isEditing,
    system,
  }: {
    config: LimitConfig;
    isEditing: boolean;
    system: string | undefined;
  },
): string => {
  const { edits, isFleetDrafted, kind, view } = drafting;
  if (scope !== null) {
    const inherits =
      isEditing && ownNames(kind, view.stored, scope) !== undefined
        ? 'will inherit all'
        : 'inherits all';
    const own = ownNames(kind, config, scope) ?? inherits;
    return view.paired.includes(scope) ? own : `${own}, not paired`;
  }
  if (isEditing && isFleetDrafted) {
    return reachText(kind.key, { config, edits, paired: view.paired });
  }
  return system === undefined ? inheritorsText(kind.key, config, view.paired) : 'for comparison';
};

const ladderKey = ({ key }: LimitKindSpec) => (key === 'disk' || key === 'clock' ? key : undefined);

// The ladder, or the sentences of a kind that has none. `config` is what it draws
// against the limits in force: those themselves, a draft, or a stored change.
function Evidence({
  config,
  drafting,
  isEditing,
  levels: { levels, system },
}: {
  config: LimitConfig;
  drafting: Drafting;
  isEditing: boolean;
  levels: Levels;
}) {
  const { conflicts, drafted, isFleetDrafted, kind, view } = drafting;
  const key = ladderKey(kind);
  const drawn = isEditing ? conflicts : [];
  if (key === undefined) {
    const isFleetShown = system === undefined || (isEditing && isFleetDrafted);
    return (
      <LimitMeaning
        config={config}
        conflicts={drawn}
        drafted={isEditing ? drafted : new Set(pendingKeys(kind, view))}
        kind={kind}
        systems={levels.filter((level) => level !== null || isFleetShown)}
      />
    );
  }
  const isReplaced =
    !isEditing &&
    view.hasBuiltin &&
    system === undefined &&
    kind.fields.some(({ field }) => ownValue(view.active, null, field) !== undefined);
  const builtin = { builtin: view.active.builtin, own: new Map<string, number>() };
  const margins = new Set(levels.map((scope) => valueIn(config, scope, `${key}.hysteresis`)));
  return (
    <LimitLadder
      draftWord={isEditing ? 'Draft' : 'Requested'}
      kind={key}
      margin={margins.size === 1 ? [...margins][0] : undefined}
      rows={[
        ...(isReplaced
          ? [
              {
                lane: ladderLane(key, null, { active: builtin, conflicts: [], next: builtin }),
                name: 'Built-in',
                note: 'replaced',
              },
            ]
          : []),
        ...levels.map((scope) => ({
          lane: ladderLane(key, scope, { active: view.active, conflicts: drawn, next: config }),
          name: scope ?? 'Fleet default',
          note: laneNote(drafting, scope, { config, isEditing, system }),
        })),
      ]}
    />
  );
}

// What becomes of an initial value once somebody changes it.
function InitialNote({ drafting: { edits, kind, view } }: { drafting: Drafting }) {
  const { access } = useOperator();
  const who = access.kind === 'approved' ? access.device.name : 'this device';
  return kind.fields.map(({ field }) => {
    const stored = view.storedOf.get(limitKey(null, field));
    const isEdited = edits.some((edit) => edit.system === null && edit.field === field);
    return stored?.origin === 'initial' && isEdited ? (
      <p className="text-muted-foreground" key={field}>
        {setterName(stored.setBy)} supplied {limitText(field, stored.value)} once. After you change
        it, the source reads Set by {who}.
      </p>
    ) : null;
  });
}

// How far a change on a page narrowed to one System reaches. A draft from before it
// was narrowed can reach further.
function Narrowed({ drafting: { drafted }, system }: { drafting: Drafting; system: string }) {
  const scopes = new Set([...drafted].map((key) => scopeOfKey(key).system));
  const reached = [
    ...[...scopes].filter((scope) => scope !== null),
    ...(scopes.has(null) ? ['every System that inherits the fleet default'] : []),
  ];
  return (
    <p className="text-muted-foreground">
      {reached.every((each) => each === system)
        ? `A change here reaches ${system} only. To change the fleet default, show limits for All Systems.`
        : `Your draft reaches ${listNames(reached)}.`}
    </p>
  );
}

function Editor({
  drafting,
  levels: { collapsed, levels, system },
  onOpen,
  systems,
}: {
  drafting: Drafting;
  levels: Levels;
  onOpen: (system: string) => void;
  systems: readonly string[];
}) {
  const { conflicts, edits, isFleetDrafted, kind, next, view } = drafting;
  const own = systemsSetting(kind.key, next);
  let reach: string | undefined;
  if (ladderKey(kind) === undefined) {
    reach =
      own.length === 0 && !isFleetDrafted
        ? 'No System sets its own.'
        : `${reachText(kind.key, { config: next, edits, paired: view.paired })}.`;
  }
  // Of the Systems that are one line each, the paired ones a single fleet edit
  // reaches.
  const [only, ...others] = edits.filter((edit) => edit.system === null);
  const reached =
    only === undefined || others.length > 0
      ? 0
      : collapsed.filter(
          (each) => view.paired.includes(each) && ownValue(next, each, only.field) === undefined,
        ).length;
  const marks = refusedFields(
    drafting,
    (scope) => scope !== null || system === undefined || isFleetDrafted,
  );
  return (
    <>
      <RefusalText drafting={drafting} />
      {(system === undefined || isFleetDrafted) && (
        <FleetFields drafting={drafting} marks={marks} note={reach} />
      )}
      <InitialNote drafting={drafting} />
      {levels.map((scope) =>
        scope === null ? null : (
          <SystemFields drafting={drafting} key={scope} marks={marks} system={scope} />
        ),
      )}
      <CollapsedSystems
        config={view.stored}
        conflicts={conflicts}
        kind={kind}
        note={
          only === undefined || reached === 0
            ? undefined
            : `${String(reached)} of them would inherit ${kind.fields.find(({ field }) => field === only.field)?.name ?? ''} ${limitText(only.field, valueIn(next, null, only.field))}.`
        }
        onOpen={onOpen}
        systems={collapsed}
      />
      {system === undefined ? (
        <AddSystem
          hasOwn={own.length > 0}
          onOpen={onOpen}
          systems={systems.filter((each) => !levels.includes(each) && !collapsed.includes(each))}
        />
      ) : (
        <Narrowed drafting={drafting} system={system} />
      )}
    </>
  );
}

// At rest: each value with where it came from, and who inherits it.
function Resting({
  canChange,
  drafting,
  levels: { collapsed, levels, system },
  onOpen,
}: {
  canChange: boolean;
  drafting: Drafting;
  levels: Levels;
  onOpen: (system: string) => void;
}) {
  const { kind, view } = drafting;
  const own = systemsSetting(kind.key, view.active);
  const inheriting = view.paired.filter((each) => !own.includes(each));
  const noun = kind.noun.replace(/s$/u, '');
  return (
    <>
      <LimitLines
        inFull
        kind={kind}
        shown={levels.filter((level) => level !== null)}
        system={system}
        view={view}
      />
      {kind.key === 'clock' && <ClockMeaning config={view.active} system={system ?? null} />}
      <CollapsedSystems
        config={view.active}
        conflicts={[]}
        kind={kind}
        note={undefined}
        onOpen={onOpen}
        systems={collapsed}
      />
      {/* The first line counts them; a few are named. */}
      {system === undefined && own.length > 0 && inheriting.length > 0 && inheriting.length < 5 && (
        <p className="text-muted-foreground">
          {listNames(inheriting)} {inheriting.length === 1 ? 'inherits' : 'inherit'} every {noun}.
        </p>
      )}
      {system !== undefined && canChange && (
        <OperatorControl operation={CHANGE_LIMITS}>
          {() => <Narrowed drafting={drafting} system={system} />}
        </OperatorControl>
      )}
    </>
  );
}

// Whether any limit of `kind` shown here can be edited, and what its buttons call
// what they change: only the times are left when the percent is locked.
const editable = (kind: LimitKindSpec, view: LimitsView, system: string | undefined) => {
  const isOpen = (field: string, scope: Scope) => managerOf(view, scope, field) === null;
  const scopes = system === undefined ? [null, ...view.paired] : [system];
  const [shared] = kind.fields;
  const isTimesOnly = shared !== undefined && !isOpen(shared.field, system ?? null);
  return {
    isAny: scopes.some((scope) => kind.fields.some(({ field }) => isOpen(field, scope))),
    noun: isTimesOnly ? (kind.timesNoun ?? kind.noun) : kind.noun,
  };
};

// Sends the draft of one kind, and keeps it with the reason when that fails.
const useApply = (drafting: Drafting, onDone: (left: Partial<LimitTask>) => void) => {
  const { edits, kind, task, typed, unreadable, view } = drafting;
  const change = useHubChange();
  const router = useRouter();
  // The page shows a change whose answer was lost, so it was made.
  const lost = task.refusal?.kind === 'lost' ? task.refusal.sent : undefined;
  useEffect(() => {
    if (lost !== undefined && draftEdits(view, lost).edits.length === 0) {
      const draft = draftAfter(kind.key, lost, view);
      updateTask(kind.key, {
        ...(draft === undefined && NO_TASK),
        draft,
        made: { text: 'The answer was lost, but the Hub has the change.', version: view.version },
        refusal: undefined,
      });
    }
  }, [kind, lost, view]);
  return async () => {
    if (unreadable.length > 0) {
      updateTask(kind.key, { refusal: { kind: 'unreadable' } });
      return;
    }
    const text = appliedText(kind, view, edits);
    // The page has said what changed under the draft, so the draft goes out on what
    // the page shows.
    updateTask(kind.key, {
      draft: { base: view.stored.own, typed },
      isPending: true,
      made: undefined,
      refusal: undefined,
    });
    const sent = await change({
      answers: ConditionLimitsChangedSchema,
      body: { edits, version: view.version },
      method: 'PUT',
      path: '/condition-limits',
    });
    if (sent.kind === 'done') {
      const draft = draftAfter(kind.key, typed, { stored: withEdits(view.stored, edits) });
      const made = { text, version: sent.answer.conditionLimits.version };
      if (draft === undefined) {
        onDone({ draft, isPending: false, made, opened: [] });
      } else {
        // Somebody is still typing here.
        updateTask(kind.key, { draft, isPending: false, made });
      }
      return;
    }
    if (sent.kind === 'refused') {
      // The Hub knows something that the page does not.
      await router.invalidate();
    }
    updateTask(kind.key, { isPending: false, refusal: refusalOf(sent, typed) });
  };
};

// One kind of Condition limit: what it is now and where that came from, and for a
// browser that can change it, a draft beside its consequence. `back` leads to the
// list on a phone, and `backAfter` beside what a change came to.
export function LimitInspector({
  back,
  backAfter,
  kind,
  now,
  system,
  systems,
  view,
}: {
  back: ReactNode;
  backAfter: ReactNode;
  kind: LimitKindSpec;
  now: number;
  system: string | undefined;
  systems: readonly string[];
  view: LimitsView;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const deskTrigger = useRef<HTMLButtonElement>(null);
  const phoneTrigger = useRef<HTMLButtonElement>(null);
  const { access } = useOperator();
  const drafting = useLimitDraft(kind, view);
  const { drafted, edits, next, task } = drafting;

  const pending = pendingLimits(kind, view, now);
  const { activeSince, activeVersion, problem } = view.limits.version;
  const { isAny, noun } = editable(kind, view, system);
  const state = controlState(access, CHANGE_LIMITS);
  const canUse = view.canChange && isAny && (state === 'usable' || state === 'blocked');
  const isEditing = task.isEditing && canUse;
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it. An open draft stays open.
  const canChange =
    view.canChange && isAny && (isEditing || pending === undefined || problem !== null);
  const levels = levelsOf(drafting, { isEditing, system });

  // What came of a change belongs to this visit.
  useEffect(
    () => () => {
      if (limitTasks.get(kind.key)?.made !== undefined) {
        updateTask(kind.key, { made: undefined });
      }
    },
    [kind],
  );

  const close = (left: Partial<LimitTask>) => {
    updateTask(kind.key, { isEditing: false, ...left });
    focusShown(deskTrigger, phoneTrigger, heading);
  };
  const apply = useApply(drafting, close);
  const openSystem = (each: string) => {
    updateTask(kind.key, { opened: [...new Set([...task.opened, each])] });
    requestAnimationFrame(() => {
      const field = [...(body.current?.querySelectorAll<HTMLElement>('[data-limit]') ?? [])].find(
        ({ dataset }) => dataset.limit?.startsWith(`${each} `),
      );
      (field ?? heading.current)?.focus();
    });
  };

  const words = drafted.size === 0 ? undefined : notApplied(drafted.size);
  const refused = refusedLimits(drafting, now);
  const made =
    pending === undefined && task.made !== undefined && activeVersion === task.made.version
      ? activeOutcome({
          now,
          since: activeSince === null ? undefined : Date.parse(activeSince),
          text: task.made.text,
        })
      : undefined;
  let outcome: Outcome | undefined = made ?? pending ?? refused;
  if (words !== undefined && canUse) {
    const label = <DraftLabel>{words}</DraftLabel>;
    // What was typed after a change went out is left beside what came of it.
    outcome =
      made === undefined ? (outcome ?? { kind: 'done', text: label }) : { ...made, detail: label };
  }

  const trigger = {
    label: system === undefined ? `Change ${noun}` : `Change ${system}’s ${noun}`,
    onOpen: () => {
      updateTask(kind.key, { isEditing: true, made: undefined });
      focusShown(heading);
    },
  };
  const action = isEditing ? (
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
      <OperatorControl operation={CHANGE_LIMITS}>
        {(blocked) => (
          <InspectorTrigger blocked={blocked} trigger={{ ...trigger, ref: deskTrigger }} />
        )}
      </OperatorControl>
    )
  );
  return (
    <Inspector
      action={action}
      back={back}
      bar={
        isEditing ? (
          <EditBar
            apply={applyLabel(kind, { edits, noun, shown: system ?? null, view })}
            blocked={state === 'blocked' ? HUB_UNREACHABLE : undefined}
            canApply={words !== undefined}
            draft={words}
            isPending={task.isPending}
            onApply={() => {
              void apply();
            }}
            onClose={() => close({})}
            onDiscard={() => close({ draft: undefined, opened: [], refusal: undefined })}
            outcome={made ?? refused ?? pending}
          />
        ) : (
          <RestBar
            back={backAfter}
            operation={CHANGE_LIMITS}
            outcome={outcome}
            trigger={canChange ? { ...trigger, ref: phoneTrigger } : undefined}
          />
        )
      }
      heading={heading}
      title={system === undefined ? kind.label : `${kind.label} on ${system}`}
    >
      <div ref={body}>
        <InspectorPart>
          <Evidence
            config={isEditing ? next : view.stored}
            drafting={drafting}
            isEditing={isEditing}
            levels={levels}
          />
          {isEditing && kind.key === 'clock' && (
            <div className="space-y-2.5 pt-4">
              <ClockMeaning config={next} system={system ?? null} />
            </div>
          )}
        </InspectorPart>
        <InspectorPart className={isEditing ? 'space-y-4' : 'space-y-2.5'}>
          {isEditing ? (
            <Editor drafting={drafting} levels={levels} onOpen={openSystem} systems={systems} />
          ) : (
            <Resting
              canChange={canChange}
              drafting={drafting}
              levels={levels}
              onOpen={openSystem}
            />
          )}
        </InspectorPart>
        <LimitLocks heading={heading} kind={kind} system={system} view={view} />
      </div>
    </Inspector>
  );
}
