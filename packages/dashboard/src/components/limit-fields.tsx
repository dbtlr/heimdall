import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { focusShown } from '../lib/focus-shown.ts';
import {
  inheritedValue,
  limitKey,
  managerOf,
  ownValue,
  restingText,
  systemsSetting,
  valueIn,
} from '../lib/limit-config.ts';
import type { GapProblem, LimitChange, LimitConfig, Scope } from '../lib/limit-config.ts';
import { limitText, UNIT_SUFFIX } from '../lib/limit-kinds.ts';
import type { LimitFieldSpec, LimitKindSpec } from '../lib/limit-kinds.ts';
import { typeLimits } from '../lib/limit-task.ts';
import { capitalized, conflictText, reachText, resetText, setterName } from '../lib/limit-words.ts';
import type { Drafting } from '../lib/use-limit-draft.ts';
import { cn } from '../lib/utils.ts';
import { ConditionGlyph } from './condition-glyph.tsx';
import { useAround } from './patterns/list-inspector.tsx';
import { SourceLabel } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

export const TEXT_BUTTON = cn(BUTTON_LOOKS.text, 'underline');

type Marks = ReadonlyMap<string, string>;

const originFact = ({ view }: Drafting, field: string): string => {
  const stored = view.storedOf.get(limitKey(null, field));
  if (stored === undefined) {
    return 'built-in';
  }
  const who = setterName(stored.setBy);
  switch (stored.origin) {
    case 'imported': {
      return 'imported';
    }
    case 'initial': {
      return who === undefined ? 'initial value' : `initial value from ${who}`;
    }
    default: {
      return who === undefined ? 'set' : `set by ${who}`;
    }
  }
};

// What somebody did to a limit under a draft, and what it was before.
const movedFact = ({ view }: Drafting, { field, system, was }: LimitChange): string => {
  if (was !== undefined) {
    const did = ownValue(view.stored, system, field) === undefined ? 'cleared' : 'changed';
    return `${did} this from ${limitText(field, was)}`;
  }
  return system === null
    ? `changed this from the built-in ${limitText(field, inheritedValue(view.stored, null, field))}`
    : 'set this, which was inherited';
};

// Under a field: the value in force beside a draft, where an untouched value comes
// from, and what somebody else changed since the draft began.
function FieldFact({
  drafting,
  fields,
  system,
}: {
  drafting: Drafting;
  fields: readonly LimitFieldSpec[];
  system: Scope;
}) {
  const { changes, drafted, kind, next, view } = drafting;
  const isLadder = kind.key === 'disk' || kind.key === 'clock';
  const text = (config: LimitConfig) =>
    fields.length === 1
      ? limitText(fields[0]!.field, valueIn(config, system, fields[0]!.field))
      : `${fields.map(({ field }) => String(valueIn(config, system, field))).join(' of ')} min`;
  const active = text(view.active);
  const isDrafted = fields.some(({ field }) => drafted.has(limitKey(system, field)));
  const isOwn = fields.some(({ field }) => ownValue(next, system, field) !== undefined);
  const [first] = fields;
  let fact: string | undefined;
  if (isDrafted && isOwn) {
    fact = `Active ${active}`;
    if (system === null && !isLadder && first !== undefined) {
      fact += `, ${originFact(drafting, first.field)}`;
    }
  } else if (system === null) {
    if (isDrafted) {
      fact = `Would be the built-in ${text(next)}, active ${active}`;
    } else if (!isLadder && first !== undefined) {
      fact = capitalized(originFact(drafting, first.field));
    }
  } else if (isOwn) {
    fact = 'Its own';
  } else {
    const would = text(next);
    fact = would === active ? 'Inherited' : `Would inherit ${would}, active ${active}`;
  }
  const moved = changes.find(
    (change) => change.system === system && fields.some(({ field }) => field === change.field),
  );
  return (
    <>
      {fact}
      {moved !== undefined && (
        <span className="block text-foreground">
          {capitalized(setterName(moved.by) ?? 'somebody else')} {movedFact(drafting, moved)}
        </span>
      )}
    </>
  );
}

// A draft of a setting from before a manager locked it, or somebody removed it: it
// cannot apply, and has no field to take it back in. `children` say what it would
// store. It leaves with its draft, so what stands around it takes the focus.
export const LockedDraft = ({
  children,
  onTakeOut,
}: {
  children: ReactNode;
  onTakeOut: () => void;
}) => {
  const around = useAround();
  return (
    <p className="pt-1 text-xs">
      <StatusLabel mark="warning">Your draft of {children} cannot apply</StatusLabel>
      <button
        className={TEXT_BUTTON}
        onClick={() => {
          onTakeOut();
          focusShown(around);
        }}
        type="button"
      >
        Take it out
      </button>
    </p>
  );
};

function LockedLimitDraft({
  drafting: { drafted, kind, typed, view },
  field,
  system,
}: {
  drafting: Drafting;
  field: string;
  system: Scope;
}) {
  const key = limitKey(system, field);
  return drafted.has(key) ? (
    <LockedDraft
      onTakeOut={() =>
        typeLimits(kind.key, view, [{ field, system, text: restingText(view, system, field) }])
      }
    >
      {typed[key] === '' ? 'no value' : typed[key]}
    </LockedDraft>
  ) : null;
}

// A limit a manager holds: its value and who holds it, and no field.
function LockedLimit({
  drafting,
  label,
  manager,
  spec: { field },
  system,
}: {
  drafting: Drafting;
  label: ReactNode;
  manager: string;
  spec: LimitFieldSpec;
  system: Scope;
}) {
  return (
    <div className="min-w-0">
      <p className="pb-1 text-muted-foreground">{label}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <b className="text-sm font-semibold">
          {limitText(field, valueIn(drafting.view.active, system, field))}
        </b>
        <SourceLabel manager={manager} source="set" />
      </p>
      <LockedLimitDraft drafting={drafting} field={field} system={system} />
    </div>
  );
}

function LimitInput({
  className,
  refusedBy,
  drafting,
  error,
  fact,
  inputClassName,
  label,
  spec: { field, unit },
  system,
}: {
  className?: string;
  // The id of an error that stands beside the field, not under it.
  refusedBy?: string | undefined;
  drafting: Drafting;
  error?: string | undefined;
  fact?: ReactNode;
  inputClassName?: string;
  label: ReactNode;
  spec: LimitFieldSpec;
  system: Scope;
}) {
  const { drafted, kind, next, typed, view } = drafting;
  const key = limitKey(system, field);
  return (
    <TextField
      aria-describedby={refusedBy}
      autoComplete="off"
      {...(className !== undefined && { className })}
      data-limit={key}
      error={error}
      fact={fact}
      inputClassName={cn('tabular-nums placeholder:font-normal', inputClassName)}
      inputMode="decimal"
      isDraft={drafted.has(key)}
      label={label}
      onChange={(text) => typeLimits(kind.key, view, [{ field, system, text }])}
      placeholder={String(inheritedValue(next, system, field))}
      isRefused={refusedBy !== undefined}
      unit={unit === 'minutes' ? undefined : UNIT_SUFFIX[unit]}
      value={typed[key] ?? restingText(view, system, field)}
    />
  );
}

const Whose = ({ system }: { system: Scope }) => (
  <span className="sr-only"> for {system ?? 'the fleet default'}</span>
);

function LimitField({
  drafting,
  marks,
  spec,
  system,
}: {
  drafting: Drafting;
  marks: Marks;
  spec: LimitFieldSpec;
  system: Scope;
}) {
  const { kind, view } = drafting;
  const manager = managerOf(view, system, spec.field);
  const label = (
    <span className="flex h-5 items-center gap-1.5">
      {spec.level !== undefined && <ConditionGlyph className="size-[10px]" kind={spec.level} />}
      <span>
        {spec.label}
        <Whose system={system} />
      </span>
      {spec.unit === 'points' || spec.field === 'clock.hysteresis' ? (
        <span aria-hidden="true" className="h-2 w-[18px] border-2 border-t-0 border-plot" />
      ) : null}
    </span>
  );
  return manager === null ? (
    <LimitInput
      {...((kind.key === 'cpu' || kind.key === 'memory' || kind.key === 'process') && {
        className: 'max-w-44',
      })}
      drafting={drafting}
      error={marks.get(limitKey(system, spec.field))}
      fact={<FieldFact drafting={drafting} fields={[spec]} system={system} />}
      label={label}
      spec={spec}
      system={system}
    />
  ) : (
    <LockedLimit drafting={drafting} label={label} manager={manager} spec={spec} system={system} />
  );
}

// The busy minutes of one level and the window they are counted in, which read as
// one sentence.
function TimesField({
  drafting,
  level,
  marks,
  specs,
  system,
}: {
  drafting: Drafting;
  level: 'note' | 'warning';
  marks: Marks;
  specs: readonly LimitFieldSpec[];
  system: Scope;
}) {
  const id = useId();
  const { view } = drafting;
  const locked = specs.filter(({ field }) => managerOf(view, system, field) !== null);
  const open = specs.filter((spec) => !locked.includes(spec));
  return (
    <div aria-describedby={`${id}-fact`} aria-labelledby={id} className="min-w-0" role="group">
      <p className="inline-flex items-center gap-1.5 pb-1 text-muted-foreground" id={id}>
        <ConditionGlyph className="size-[10px]" kind={level} />
        <span>
          {level === 'note' ? 'Note' : 'Warning'}
          <Whose system={system} />
        </span>
      </p>
      <div className="flex items-center gap-x-2 text-muted-foreground">
        {specs.map((spec, i) => (
          <div className="contents" key={spec.field}>
            <span aria-hidden="true">{i === 0 ? 'for' : 'of'}</span>
            {locked.includes(spec) ? (
              <b className="text-sm font-semibold text-foreground">
                {String(valueIn(view.active, system, spec.field))}
              </b>
            ) : (
              <LimitInput
                className="min-w-0 max-w-28 flex-1 *:data-[slot=field-label]:sr-only"
                drafting={drafting}
                refusedBy={
                  marks.has(limitKey(system, spec.field)) ? `${id}-${spec.field}` : undefined
                }
                label={
                  <>
                    {spec.label}
                    <Whose system={system} />
                  </>
                }
                spec={spec}
                system={system}
              />
            )}
          </div>
        ))}
        <span>min</span>
      </div>
      {locked.map(({ field, label }) => (
        <div className="pt-1" key={field}>
          <SourceLabel
            manager={managerOf(view, system, field) ?? ''}
            of={label.replace(/^\w+: /u, '').replace(/^./u, (letter) => letter.toUpperCase())}
            source="set"
          />
          <LockedLimitDraft drafting={drafting} field={field} system={system} />
        </div>
      ))}
      <p className="pt-1 text-xs text-muted-foreground" id={`${id}-fact`}>
        {open.length > 0 && <FieldFact drafting={drafting} fields={specs} system={system} />}
      </p>
      <div aria-live="polite">
        {specs.map(({ field }) => {
          const error = marks.get(limitKey(system, field));
          return error === undefined ? null : (
            <p className="pt-1" id={`${id}-${field}`} key={field}>
              <StatusLabel mark="warning">{error}</StatusLabel>
            </p>
          );
        })}
      </div>
    </div>
  );
}

// Every field of one kind for the fleet default or one System.
function Fields({ drafting, marks, system }: { drafting: Drafting; marks: Marks; system: Scope }) {
  const { fields } = drafting.kind;
  const plain = fields.filter(({ unit }) => unit !== 'minutes');
  const timed = (['note', 'warning'] as const).flatMap((level) => {
    const specs = fields.filter((spec) => spec.unit === 'minutes' && spec.level === level);
    return specs.length === 0 ? [] : [{ level, specs }];
  });
  return (
    <div className={cn('grid gap-3', timed.length === 0 && 'grid-cols-2 items-start')}>
      {plain.map((spec) => (
        <LimitField
          drafting={drafting}
          key={spec.field}
          marks={marks}
          spec={spec}
          system={system}
        />
      ))}
      {timed.map(({ level, specs }) => (
        <TimesField
          drafting={drafting}
          key={level}
          level={level}
          marks={marks}
          specs={specs}
          system={system}
        />
      ))}
    </div>
  );
}

// Under a rule, but for the first: what stands above it is a paragraph.
const SCOPE = 'space-y-3 border-t pt-4 first-of-type:border-t-0 first-of-type:pt-0';

// The fleet default: how far a change to it reaches, the `scale` it is drafted on, and
// its fields.
export function FleetFields({
  drafting,
  marks,
  scale,
}: {
  drafting: Drafting;
  marks: Marks;
  scale: ReactNode;
}) {
  const { edits, kind, next, view } = drafting;
  return (
    <div className={SCOPE}>
      <div>
        <h3 className="text-sm font-semibold">Fleet default</h3>
        <p className="mt-0.5 text-muted-foreground">
          {reachText(kind, { config: next, edits, paired: view.paired })}
        </p>
      </div>
      {scale}
      <Fields drafting={drafting} marks={marks} system={null} />
    </div>
  );
}

// One System's own limits: an empty field inherits. Resetting is part of the
// draft like any other edit. Its `scale` stands above the fields where it is what the
// editor is about, and otherwise under them, so one that a draft brings moves no field.
export function SystemFields({
  drafting,
  isMain,
  marks,
  scale,
  system,
}: {
  drafting: Drafting;
  isMain: boolean;
  marks: Marks;
  scale: ReactNode;
  system: string;
}) {
  const { kind, next, view } = drafting;
  const name = useRef<HTMLHeadingElement>(null);
  const around = useAround();
  const setHere = kind.fields.filter(
    ({ field }) =>
      ownValue(next, system, field) !== undefined && managerOf(view, system, field) === null,
  );
  const cleared = resetText(kind, system, { config: next, stored: view.stored });
  return (
    <div className={SCOPE}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h3
          className="rounded-sm text-sm font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
          ref={name}
          tabIndex={-1}
        >
          {system}
        </h3>
        {setHere.length > 0 && (
          <button
            className={cn(TEXT_BUTTON, '-mx-2')}
            onClick={() => {
              typeLimits(
                kind.key,
                view,
                setHere.map(({ field }) => ({ field, system, text: '' })),
              );
              // The button leaves with what it reset. What that comes to stands next.
              focusShown(name, around);
            }}
            type="button"
          >
            Reset to inherit
            <span className="sr-only">, {system}</span>
          </button>
        )}
      </div>
      {cleared !== undefined && <p>{cleared}</p>}
      {isMain && scale}
      <Fields drafting={drafting} marks={marks} system={system} />
      {!isMain && scale}
    </div>
  );
}

// The Systems that set their own and are not open: a line each with what they
// set, and a way to open one.
export function CollapsedSystems({
  config,
  conflicts,
  kind,
  note,
  onOpen,
  systems,
}: {
  config: LimitConfig;
  conflicts: readonly GapProblem[];
  kind: LimitKindSpec;
  note: string | undefined;
  onOpen: (system: string) => void;
  systems: readonly string[];
}) {
  if (systems.length === 0) {
    return null;
  }
  return (
    <div className={SCOPE}>
      <p className="font-semibold">
        {systems.length} more {systems.length === 1 ? 'System sets its' : 'Systems set their'} own.
        {note !== undefined && ` ${note}`}
      </p>
      <ul className="!mt-1 divide-y">
        {systems.map((system) => (
          <li className="flex items-center justify-between gap-x-3" key={system}>
            <span className="min-w-0 wrap-anywhere">
              {system}
              {conflicts
                .filter((conflict) => conflict.system === system)
                .slice(0, 1)
                .map((conflict) => (
                  <span className="block text-xs" key={conflict.upper.field}>
                    <StatusLabel mark="warning">{capitalized(conflictText(conflict))}</StatusLabel>
                  </span>
                ))}
            </span>
            <span className="flex flex-none items-center gap-x-2.5">
              <span className="flex max-w-44 flex-wrap justify-end gap-x-2.5 font-semibold">
                {kind.fields
                  .filter(({ field }) => ownValue(config, system, field) !== undefined)
                  .map(({ field, level, name }) => (
                    <span className="inline-flex items-center gap-1" key={field}>
                      {level === undefined ? (
                        <span className="font-normal text-muted-foreground">{name}</span>
                      ) : (
                        <>
                          <ConditionGlyph className="size-[10px]" kind={level} />
                          <span className="sr-only">{name}</span>
                        </>
                      )}
                      {limitText(field, valueIn(config, system, field))}
                    </span>
                  ))}
              </span>
              <button className={TEXT_BUTTON} onClick={() => onOpen(system)} type="button">
                Open<span className="sr-only"> {system}</span>
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Gives a System that inherits everything fields of its own, once a question over the
// editor has asked which. `takesFocus` finds what takes the focus then.
export function AddSystem({
  hasOwn,
  onOpen,
  systems,
  takesFocus,
}: {
  hasOwn: boolean;
  onOpen: (system: string) => void;
  systems: readonly string[];
  takesFocus: (system: string) => HTMLElement | null;
}) {
  const command = useRef<HTMLButtonElement>(null);
  const [isAsking, setAsking] = useState(false);
  const [chosen, setChosen] = useState('');
  const label = hasOwn ? 'Give another System its own limits' : 'Give a System its own limits';
  const close = () => setAsking(false);
  return (
    <div className="empty:hidden">
      {systems.length > 0 && (
        <button
          aria-haspopup="dialog"
          className={cn(TEXT_BUTTON, '-ml-2')}
          onClick={() => {
            setChosen('');
            setAsking(true);
          }}
          ref={command}
          type="button"
        >
          {label}
        </button>
      )}
      <TaskDialog
        foot={
          <TaskButtons>
            <button className={BUTTON_LOOKS.quiet} onClick={close} type="button">
              Cancel
            </button>
            <button
              className={BUTTON_LOOKS.primary}
              disabled={chosen === ''}
              onClick={() => {
                close();
                onOpen(chosen);
              }}
              type="button"
            >
              {chosen === '' ? 'Set its limits' : `Set limits for ${chosen}`}
            </button>
          </TaskButtons>
        }
        isOpen={isAsking}
        onClose={close}
        returnTo={[
          {
            get current() {
              return chosen === '' ? null : takesFocus(chosen);
            },
          },
          command,
        ]}
        title={label}
      >
        <label className="block text-[13px]">
          <span className="block pb-1 text-muted-foreground">System</span>
          <select
            className="min-h-11 w-full rounded-md border border-dim bg-background px-2 text-base text-foreground lg:text-sm"
            onChange={({ target }) => setChosen(target.value)}
            value={chosen}
          >
            <option disabled value="">
              Choose a System
            </option>
            {systems.map((system) => (
              <option key={system} value={system}>
                {system}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground">
          It inherits the fleet default. Nothing changes until you apply a value of its own.
        </p>
      </TaskDialog>
    </div>
  );
}

// The Systems of `kind` that need fields or a lane of their own: while few set
// their own, all of them, and otherwise only those opened, edited or in conflict.
export const FEW_SYSTEMS = 2;
export const openSystems = (
  kind: LimitKindSpec,
  { configs, named }: { configs: readonly LimitConfig[]; named: readonly string[] },
): { collapsed: string[]; open: string[] } => {
  const own = systemsSetting(kind.key, ...configs);
  const isFew = own.length <= FEW_SYSTEMS;
  return {
    collapsed: isFew ? [] : own.filter((system) => !named.includes(system)),
    open: [...new Set([...(isFew ? own : []), ...named])].toSorted(),
  };
};
