import { ConditionLimitsChangedSchema } from '@heimdall/schema';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { focusShown } from '../lib/focus-shown.ts';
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
import type { LimitConfig, LimitDraft, LimitsView, Scope } from '../lib/limit-config.ts';
import { limitText } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { ladderLane } from '../lib/limit-ladder.ts';
import { draftAfter, limitTasks, updateTask } from '../lib/limit-task.ts';
import type { LimitTask } from '../lib/limit-task.ts';
import {
  appliedText,
  applyLabel,
  capitalized,
  inheritorsText,
  ownNames,
  setterName,
} from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { listNames } from '../lib/phrase.ts';
import { FOUND } from '../lib/setting-refusal.ts';
import { CHANGE_LIMITS, useDraftCount, useLimitDraft } from '../lib/use-limit-draft.ts';
import type { Drafting } from '../lib/use-limit-draft.ts';
import { useMadeNotice } from '../lib/use-made-notice.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import {
  AddSystem,
  CollapsedSystems,
  FleetFields,
  openSystems,
  SystemFields,
} from './limit-fields.tsx';
import { DraftLadder, LimitLadder } from './limit-ladder.tsx';
import { LimitLines } from './limit-lines.tsx';
import { LimitLocks } from './limit-locks.tsx';
import { ClockMeaning, LimitMeaning } from './limit-meaning.tsx';
import {
  MovedLimits,
  pendingKeys,
  pendingLimits,
  refusedFields,
  refusedLimits,
} from './limit-outcomes.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import {
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
  SettingEditor,
  useAround,
} from './patterns/list-inspector.tsx';
import { notApplied } from './patterns/source-label.tsx';

// Which levels get a lane, a sentence or fields, and which Systems a line only.
type Levels = { collapsed: string[]; levels: Scope[] };

// How many Systems a conflict opens. The line of any other one says that it is in
// conflict.
const MOST_OPENED = 3;

// `system` is the one the page is narrowed to, `named` the Systems that need a level of
// their own, and `configs` the limits that say which others set any.
const levelsOf = (
  kind: LimitKindSpec,
  {
    configs,
    named,
    system,
  }: { configs: readonly LimitConfig[]; named: readonly string[]; system: string | undefined },
): Levels => {
  if (system !== undefined) {
    return { collapsed: [], levels: [null, ...new Set([system, ...named])] };
  }
  const { collapsed, open } = openSystems(kind, { configs, named });
  return { collapsed, levels: [null, ...open] };
};

// The Systems that a draft edits or brings into conflict.
const draftedSystems = ({ conflicts, drafted, task }: Drafting): string[] => {
  const refused = task.refusal?.kind === 'invalid' ? task.refusal.problems : [];
  const inConflict = new Set([...refused, ...conflicts].map((each) => each.system));
  return [
    ...[...drafted].map((key) => scopeOfKey(key).system),
    ...[...inConflict].slice(0, MOST_OPENED),
  ].filter((each) => each !== null);
};

// What a lane says beside its name.
const laneNote = (
  { kind, view }: Drafting,
  scope: Scope,
  { config, system }: { config: LimitConfig; system: string | undefined },
): string => {
  if (scope !== null) {
    const own = ownNames(kind, config, scope) ?? 'inherits all';
    return view.paired.includes(scope) ? own : `${own}, not paired`;
  }
  return system === undefined ? inheritorsText(kind.key, config, view.paired) : 'for comparison';
};

const ladderKey = ({ key }: LimitKindSpec) => (key === 'disk' || key === 'clock' ? key : undefined);

// The limits in force on their ladder, or as the sentences of a kind that has none,
// against a stored change that the Hub has yet to take up.
function Evidence({
  drafting,
  levels,
  system,
}: {
  drafting: Drafting;
  levels: readonly Scope[];
  system: string | undefined;
}) {
  const { kind, view } = drafting;
  const config = view.stored;
  const key = ladderKey(kind);
  if (key === undefined) {
    return (
      <LimitMeaning
        config={config}
        conflicts={[]}
        drafted={new Set(pendingKeys(kind, view))}
        kind={kind}
        systems={levels.filter((level) => level !== null || system === undefined)}
      />
    );
  }
  const isReplaced =
    view.hasBuiltin &&
    system === undefined &&
    kind.fields.some(({ field }) => ownValue(view.active, null, field) !== undefined);
  const builtin = { builtin: view.active.builtin, own: new Map<string, number>() };
  const margins = new Set(levels.map((scope) => valueIn(config, scope, `${key}.hysteresis`)));
  return (
    <LimitLadder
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
          lane: ladderLane(key, scope, { active: view.active, conflicts: [], next: config }),
          name: scope ?? 'Fleet default',
          note: laneNote(drafting, scope, { config, system }),
        })),
      ]}
    />
  );
}

// The scale that a draft of one level is drawn on. A System beside what the editor is
// about gets one only once the draft moves it.
function Scale({
  drafting: { conflicts, kind, next, view },
  isMain,
  scope,
}: {
  drafting: Drafting;
  isMain: boolean;
  scope: Scope;
}) {
  const key = ladderKey(kind);
  if (key === undefined) {
    return null;
  }
  const lane = ladderLane(key, scope, { active: view.active, conflicts, next });
  return isMain || lane.marks.some(({ isConflicting, isDraft }) => isConflicting || isDraft) ? (
    <DraftLadder kind={key} lane={lane} />
  ) : null;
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

// What the editor of one kind holds: the draft and what it comes to, beside its fields.
function Editor({
  drafting,
  system,
  systems,
}: {
  drafting: Drafting;
  system: string | undefined;
  systems: readonly string[];
}) {
  const { conflicts, drafted, edits, isFleetDrafted, kind, next, view } = drafting;
  // Systems opened by hand.
  const [opened, setOpened] = useState<readonly string[]>([]);
  const editor = useAround();
  const { collapsed, levels } = levelsOf(kind, {
    configs: [view.active, view.stored, next],
    named: [...draftedSystems(drafting), ...opened],
    system,
  });
  const isFleetShown = system === undefined || isFleetDrafted;
  // Of the Systems that are one line each, the paired ones a single fleet edit
  // reaches.
  const [only, ...others] = edits.filter((edit) => edit.system === null);
  const reached =
    only === undefined || others.length > 0
      ? 0
      : collapsed.filter(
          (each) => view.paired.includes(each) && ownValue(next, each, only.field) === undefined,
        ).length;
  const marks = refusedFields(drafting, (scope) => scope !== null || isFleetShown);
  const show = (each: string) => setOpened([...new Set([...opened, each])]);
  const fieldOf = (each: string) =>
    [...(editor.current?.querySelectorAll<HTMLElement>('[data-limit]') ?? [])].find(({ dataset }) =>
      dataset.limit?.startsWith(`${each} `),
    ) ?? null;
  return (
    <>
      <MovedLimits drafting={drafting} />
      {ladderKey(kind) === undefined && (
        <LimitMeaning
          config={next}
          conflicts={conflicts}
          drafted={drafted}
          kind={kind}
          systems={levels.filter((level) => level !== null || isFleetShown)}
        />
      )}
      {isFleetShown && (
        <FleetFields
          drafting={drafting}
          marks={marks}
          scale={<Scale drafting={drafting} isMain scope={null} />}
        />
      )}
      <InitialNote drafting={drafting} />
      {levels.map((scope) =>
        scope === null ? null : (
          <SystemFields
            drafting={drafting}
            isMain={scope === system}
            key={scope}
            marks={marks}
            scale={<Scale drafting={drafting} isMain={scope === system} scope={scope} />}
            system={scope}
          />
        ),
      )}
      {kind.key === 'clock' && (
        <div className="space-y-2.5">
          <ClockMeaning config={next} system={system ?? null} />
        </div>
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
        onOpen={(each) => {
          show(each);
          requestAnimationFrame(() => fieldOf(each)?.focus());
        }}
        systems={collapsed}
      />
      {system === undefined ? (
        <AddSystem
          hasOwn={systemsSetting(kind.key, next).length > 0}
          onOpen={show}
          systems={systems.filter((each) => !levels.includes(each) && !collapsed.includes(each))}
          takesFocus={fieldOf}
        />
      ) : (
        <Narrowed drafting={drafting} system={system} />
      )}
    </>
  );
}

// Each value in force with where it came from, and who inherits it.
function InForce({
  kind,
  levels: { collapsed, levels },
  onOpen,
  system,
  view,
}: {
  kind: LimitKindSpec;
  levels: Levels;
  onOpen: (system: string) => void;
  system: string | undefined;
  view: LimitsView;
}) {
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

// What the draft of one kind leaves open once the Hub has `sent` of it: whatever was
// typed after that went out, in the editor it is being typed in.
const settle = (
  kind: LimitKindSpec,
  sent: LimitDraft['typed'],
  view: Pick<LimitsView, 'stored'>,
) => {
  const draft = draftAfter(kind.key, sent, view);
  const isEditing = limitTasks.get(kind.key)?.isEditing === true;
  updateTask(kind.key, {
    draft,
    isEditing: isEditing && draft !== undefined,
    isPending: false,
    refusal: undefined,
  });
};

// Sends the draft of one kind, and keeps it with the reason when that fails.
const useApply = (drafting: Drafting, onMade: ReturnType<typeof useMadeNotice>) => {
  const { edits, kind, task, typed, unreadable, view } = drafting;
  const change = useSettingChange<LimitDraft['typed']>();
  // The page shows a change whose answer was lost, so it was made.
  const lost = task.refusal?.kind === 'lost' ? task.refusal.sent : undefined;
  useEffect(() => {
    if (lost !== undefined && draftEdits(view, lost).edits.length === 0) {
      settle(kind, lost, view);
      onMade({ text: FOUND }, view.version);
    }
  }, [kind, lost, onMade, view]);
  return async () => {
    if (unreadable.length > 0) {
      updateTask(kind.key, { refusal: { kind: 'unreadable' } });
      return;
    }
    // The page has said what changed under the draft, so the draft goes out on what
    // the page shows.
    updateTask(kind.key, {
      draft: { base: view.stored.own, typed },
      isPending: true,
      refusal: undefined,
    });
    const sent = await change(typed, {
      answers: ConditionLimitsChangedSchema,
      body: { edits, version: view.version },
      method: 'PUT',
      path: '/condition-limits',
    });
    if (sent.kind === 'refused') {
      updateTask(kind.key, { isPending: false, refusal: sent.refusal });
      return;
    }
    settle(kind, typed, { stored: withEdits(view.stored, edits) });
    onMade({ text: appliedText(kind, view, edits) }, sent.answer.conditionLimits.version);
  };
};

// One kind of Condition limit: what is in force and where that came from, and for a
// browser that can change it, the button that opens the editor. `back` leads to the
// list on a phone, and `backAfter` beside what is still true of a change.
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
  const opener = useRef<HTMLElement>(null);
  const { access } = useOperator();
  const drafting = useLimitDraft(kind, view);
  const { drafted, edits, task } = drafting;
  // Systems opened by hand.
  const [opened, setOpened] = useState<readonly string[]>([]);
  const onMade = useMadeNotice(view.limits.version, `limits-${kind.key}`);
  const apply = useApply(drafting, onMade);

  const pending = pendingLimits(kind, view, now);
  const { isAny, noun } = editable(kind, view, system);
  const state = controlState(access, CHANGE_LIMITS);
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it. An open editor stays open.
  const canChange =
    view.canChange && isAny && (pending === undefined || view.limits.version.problem !== null);
  const levels = levelsOf(kind, { configs: [view.active, view.stored], named: opened, system });

  useEffect(
    // Leaving the page closes the editor, and keeps its draft.
    () => () => {
      if (limitTasks.get(kind.key)?.isEditing === true) {
        updateTask(kind.key, { isEditing: false });
      }
    },
    [kind],
  );

  const close = (left: Partial<LimitTask> = {}) =>
    updateTask(kind.key, { isEditing: false, ...left });
  const count = useDraftCount(kind, view);
  const subject = system === undefined ? noun : `${system}’s ${noun}`;
  const trigger = {
    label: `Change ${subject}`,
    onOpen: (button: HTMLButtonElement) => {
      opener.current = button;
      updateTask(kind.key, { isEditing: true });
    },
  };
  return (
    <Inspector
      action={
        canChange && (
          <OperatorControl operation={CHANGE_LIMITS}>
            {(blocked) => <InspectorTrigger blocked={blocked} trigger={trigger} />}
          </OperatorControl>
        )
      }
      back={back}
      bar={
        <RestBar
          back={backAfter}
          draft={count === 0 ? undefined : notApplied(count)}
          operation={CHANGE_LIMITS}
          outcome={pending}
          trigger={canChange ? trigger : undefined}
        />
      }
      heading={heading}
      title={system === undefined ? kind.label : `${kind.label} on ${system}`}
    >
      <InspectorPart>
        <Evidence drafting={drafting} levels={levels.levels} system={system} />
      </InspectorPart>
      <InspectorPart className="space-y-2.5">
        <InForce
          kind={kind}
          levels={levels}
          onOpen={(each) => {
            setOpened([...opened, each]);
            focusShown(heading);
          }}
          system={system}
          view={view}
        />
      </InspectorPart>
      <LimitLocks heading={heading} kind={kind} onMade={onMade} system={system} view={view} />
      <SettingEditor
        apply={applyLabel(kind, { edits, noun, shown: system ?? null, view })}
        blocked={state === 'blocked' ? HUB_UNREACHABLE : undefined}
        canApply={drafted.size > 0}
        draft={drafted.size === 0 ? undefined : notApplied(drafted.size)}
        heading={heading}
        isOpen={task.isEditing}
        isPending={task.isPending}
        isRevoked={state === 'hidden'}
        onApply={() => {
          void apply();
        }}
        onClose={() => close()}
        onDiscard={() => close({ draft: undefined, refusal: undefined })}
        opener={opener}
        outcome={refusedLimits(drafting, now) ?? pending}
        title={system === undefined ? capitalized(noun) : subject}
      >
        <Editor drafting={drafting} system={system} systems={systems} />
      </SettingEditor>
    </Inspector>
  );
}
