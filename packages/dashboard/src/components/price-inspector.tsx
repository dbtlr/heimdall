import {
  inUseAt,
  overrideProblems,
  PricesChangedSchema,
  PricesReleasedSchema,
} from '@heimdall/schema';
import type { PricedModel, PricesRead, StoredOverride } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';

import { focusShown } from '../lib/focus-shown.ts';
import { standingOf } from '../lib/hub-settings.ts';
import { capitalized, setterName } from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { listNames } from '../lib/phrase.ts';
import {
  draftingOf,
  isOverrideFound,
  modelTask,
  modelTasks,
  NEW,
  newTexts,
  settleOverride,
  textsOf,
  updateModel,
  useModelTask,
} from '../lib/price-draft.ts';
import type {
  ModelTask,
  OverrideDraft,
  OverrideDrafting,
  OverridePart,
} from '../lib/price-draft.ts';
import type { DraftPrice } from '../lib/price-history.ts';
import {
  barLabel,
  byNewest,
  inOut,
  isOverrideInUse,
  longDay,
  originOf,
  reachOf,
  shortDay,
  tierText,
} from '../lib/price-words.ts';
import { FOUND } from '../lib/setting-refusal.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft, TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import {
  EditBar,
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
} from './patterns/list-inspector.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import { activeOutcome, DraftNotice, refusedOutcome } from './patterns/setting-outcome.tsx';
import { DraftLabel, notApplied, SourceLabel } from './patterns/source-label.tsx';
import { PriceFields } from './price-fields.tsx';
import { PriceHistoryChart } from './price-history.tsx';
import {
  CHANGE_PRICES,
  count,
  isAwaited,
  isRecalculating,
  Pending,
  pendingPrices,
  RecalculationLine,
  stalePrices,
} from './price-parts.tsx';

const PATH = { method: 'PUT', path: '/prices' } as const;
const PART_NAMES: Partial<Record<OverridePart, string>> = {
  cacheRead: 'cache read price',
  cacheWrite1h: '1-hour cache write price',
  cacheWrite5m: '5-minute cache write price',
  contextWindow: 'context window',
  input: 'input price',
  output: 'output price',
  promptOver: 'prompt tier',
  validFrom: 'first day',
};
const partName = (part: string | undefined) =>
  Object.entries(PART_NAMES).find(([name]) => name === part)?.[1] ?? 'values';

const versionOf = (read: PricesRead) => read.version.storedVersion ?? 0;

// Whether an id is one that an override can name. A Harness can record another.
const isPriceable = (model: string) =>
  !overrideProblems({ model }).some(({ part }) => part === 'model');

// How many drafts of a model differ from what is stored, and what a row says of them.
export const draftWords = (
  model: string,
  task: ModelTask,
  overrides: readonly StoredOverride[],
): string | undefined => {
  const drafted = Object.entries(task.drafts).filter(
    ([, draft]) => draftingOf(model, draft, overrides).isDrafted,
  );
  if (drafted.length === 0) {
    return undefined;
  }
  return drafted.every(([key]) => key === NEW)
    ? notApplied(drafted.length, 'new override')
    : notApplied(drafted.length);
};

const applyText = ({ draft: { base, isRemoved, texts } }: OverrideDrafting) => {
  if (isRemoved && base !== null) {
    return `Remove override from ${shortDay(base.validFrom)}`;
  }
  const from = texts.validFrom.trim();
  const when = from === '' ? '' : ` from ${shortDay(from)}`;
  return `${base === null ? 'Add' : 'Change'} override${when}`;
};

const doneText = ({ draft: { base, isRemoved }, entry }: OverrideDrafting) => {
  if (isRemoved && base !== null) {
    return `The override ${reachOf(base)} is removed.`;
  }
  return `Override ${reachOf({
    promptOver: entry.promptOver ?? null,
    validFrom: entry.validFrom ?? '',
  })}.`;
};

const refusedPrice = (
  duplicate: OverrideDrafting['duplicate'],
  {
    model,
    now,
    read,
    task: { refusal, shownAt },
  }: { model: string; now: number; read: PricesRead; task: ModelTask },
): Outcome | undefined => {
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      if (duplicate !== undefined) {
        return refusedOutcome(`${model} already has an override ${reachOf(duplicate)}.`);
      }
      const parts = refusal.problems.flatMap((each) =>
        each.kind === 'value' && each.part !== undefined ? [partName(each.part)] : [],
      );
      const [first] = refusal.problems;
      return refusedOutcome(
        parts.length === 0 && first?.kind === 'value'
          ? first.message
          : `Check the ${listNames([...new Set(parts)])}.`,
      );
    }
    case 'locked': {
      const [first] = refusal.locked;
      return refusedOutcome(`This override is managed by ${first?.manager ?? 'a manager'}.`);
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    case 'stale': {
      return stalePrices(read.latest, { now, shownAt });
    }
    default: {
      return refusedOutcome(refusal.error);
    }
  }
};

// Who removed an override and when, which the read says only of the newest change.
function RemovedBy({
  field,
  now,
  read: { latest },
}: {
  field: string;
  now: number;
  read: PricesRead;
}) {
  return latest?.removed.includes(field) === true ? (
    <>
      {capitalized(setterName(latest.setBy) ?? 'somebody else')} removed this override at{' '}
      <DateTime at={Date.parse(latest.at)} format="when" now={now} />
    </>
  ) : (
    'Somebody else removed this override'
  );
}

// What somebody else made of the override under this draft: who, when, and from
// what.
function ChangedSince({
  drafting: { changed, draft },
  now,
  read,
}: {
  drafting: OverrideDrafting;
  now: number;
  read: PricesRead;
}) {
  let text: ReactNode;
  if (draft.base !== null && changed === null) {
    text = (
      <>
        <RemovedBy field={draft.base.field} now={now} read={read} />, after you began. It was{' '}
        {inOut(draft.base)}. Your draft is kept, and applying it adds the override again.
      </>
    );
  } else if (draft.base !== null && changed != null) {
    text = (
      <>
        {capitalized(setterName(changed.setBy) ?? 'somebody else')} changed this override at{' '}
        <DateTime at={Date.parse(changed.setAt)} format="when" now={now} />, from{' '}
        {inOut(draft.base)} to {inOut(changed)}. Your draft is kept. Check it against what is stored
        now, then apply it.
      </>
    );
  }
  return <DraftNotice>{text}</DraftNotice>;
}

const draftPrice = ({ draft, entry }: OverrideDrafting): DraftPrice | undefined => {
  const identity = draft.isRemoved && draft.base !== null ? draft.base : entry;
  const { promptOver, validFrom } = identity;
  if (
    validFrom === undefined ||
    overrideProblems({ promptOver: promptOver ?? undefined, validFrom }).some(
      ({ part }) => part === 'validFrom' || part === 'promptOver',
    )
  ) {
    return undefined;
  }
  const { input, output } = entry;
  const isPriced =
    input !== undefined &&
    output !== undefined &&
    Number.isFinite(input) &&
    Number.isFinite(output);
  return {
    from: validFrom,
    isRemoval: draft.isRemoved,
    label: isPriced ? barLabel({ input, output }) : undefined,
    promptOver: promptOver ?? null,
  };
};

const errorsOf = (
  { duplicate }: OverrideDrafting,
  { refusal }: ModelTask,
): ReadonlyMap<string, string> => {
  if (refusal?.kind !== 'invalid') {
    return new Map();
  }
  return new Map([
    ...refusal.problems.flatMap((each) =>
      each.kind === 'value' && each.part !== undefined ? [[each.part, each.message] as const] : [],
    ),
    ...(duplicate === undefined
      ? []
      : ([
          ['validFrom', 'Same day as an existing override'],
          ['promptOver', 'Same tier as that override'],
        ] as const)),
  ]);
};

// Sends the open draft, and keeps it with the reason when that fails.
const useApply = (
  model: string,
  read: PricesRead,
  { drafting, onDone }: { drafting: OverrideDrafting | undefined; onDone: () => void },
) => {
  const change = useSettingChange<OverrideDraft | undefined>();
  const { open, refusal } = useModelTask(model);
  const sentLost = refusal?.kind === 'lost' ? refusal.sent : undefined;
  const isFound =
    sentLost !== undefined &&
    isOverrideFound(model, sentLost, read.overrides) &&
    open !== undefined;
  const { storedVersion } = read.version;
  useEffect(() => {
    if (isFound && open !== undefined && sentLost !== undefined) {
      settleOverride(model, { key: open, sent: sentLost });
      updateModel(model, {
        made: { text: FOUND, version: storedVersion ?? 0 },
        refusal: undefined,
      });
    }
  }, [isFound, model, open, sentLost, storedVersion]);
  return async () => {
    if (drafting === undefined || open === undefined) {
      return;
    }
    const { draft: sent, duplicate, input, problems } = drafting;
    if (problems.length > 0 || duplicate !== undefined) {
      updateModel(model, { refusal: { kind: 'invalid', problems } });
      return;
    }
    const text = doneText(drafting);
    updateModel(model, {
      isPending: true,
      made: undefined,
      refusal: undefined,
      shownAt: read.latest?.at,
    });
    const result = await change(sent, {
      ...PATH,
      answers: PricesChangedSchema,
      body: { ...input, version: versionOf(read) },
    });
    if (result.kind === 'refused') {
      updateModel(model, { isPending: false, refusal: result.refusal });
      return;
    }
    settleOverride(model, { key: open, sent });
    updateModel(model, { isPending: false, made: { text, version: result.answer.prices.version } });
    if (modelTask(model).open === undefined) {
      onDone();
    }
  };
};

// Each override that a manager holds, with the way for an approved device to release
// it.
function PriceLocks({
  heading,
  held,
  onReleased,
  version,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  held: readonly StoredOverride[];
  onReleased: (text: string, version: number) => void;
  version: number;
}) {
  const change = useHubChange();
  const router = useRouter();
  if (held.length === 0) {
    return null;
  }
  return (
    <InspectorPart>
      <h3 className="text-[13px] font-semibold">Managed settings</h3>
      <ul className="divide-y">
        {held.map((override) => {
          const manager = override.manager ?? '';
          return (
            <SettingLock
              heading={heading}
              key={override.field}
              label={`Override ${reachOf(override)}`}
              manager={manager}
              name={`the override ${reachOf(override)}`}
              onRelease={async () => {
                const sent = await change({
                  answers: PricesReleasedSchema,
                  body: { area: 'prices', field: override.field, system: null, version },
                  method: 'POST',
                  path: '/setting-releases',
                });
                if (sent.kind === 'done') {
                  onReleased(
                    `The override ${reachOf(override)} is no longer managed by ${manager}. It stays as it is.`,
                    sent.answer.prices.version,
                  );
                } else if (sent.kind === 'refused') {
                  void router.invalidate();
                }
                return sent;
              }}
            >
              It stays as it is, and anyone who can change prices can then change or remove it. The
              next configuration document from {manager} locks it again, unless the override is
              removed there.
            </SettingLock>
          );
        })}
      </ul>
    </InspectorPart>
  );
}

// A draft of `override` that cannot apply: a manager has locked it since, or somebody
// has removed it.
function StrandedDraft({
  draft,
  isGone = false,
  onTakeOut,
  override,
}: {
  draft: OverrideDraft | undefined;
  isGone?: boolean;
  onTakeOut: () => void;
  override: StoredOverride;
}) {
  if (draft === undefined || (override.manager === null && !isGone)) {
    return null;
  }
  const drafting = draftingOf(override.model, draft, isGone ? [] : [override]);
  return drafting.isDrafted ? (
    <LockedDraft onTakeOut={onTakeOut}>
      {draft.isRemoved ? 'its removal' : (draftPrice(drafting)?.label ?? 'a change')}
    </LockedDraft>
  ) : null;
}

const OverrideName = ({ promptOver, validFrom }: StoredOverride) => (
  <p className="font-semibold">
    From {longDay(validFrom)},{' '}
    {promptOver === null ? 'all prompts' : tierText(promptOver).replace('Prompts ', '')}
  </p>
);

function OverrideList({
  canChange,
  model,
  now,
  onOpen,
  onTakeOut,
  overrides,
  read,
  task,
}: {
  canChange: boolean;
  model: PricedModel;
  now: number;
  onOpen: (override: StoredOverride) => void;
  // Drops the draft of one that a manager has locked since, or somebody removed.
  onTakeOut: (override: StoredOverride) => void;
  overrides: readonly StoredOverride[];
  read: PricesRead;
  task: ModelTask;
}) {
  // What drafts began from and nothing stores any more.
  const gone = Object.values(task.drafts).flatMap((draft) => {
    const { changed, isDrafted } = draftingOf(model.model, draft, overrides);
    return draft.base !== null && changed === null && isDrafted ? [draft.base] : [];
  });
  if (overrides.length + gone.length === 0) {
    return null;
  }
  return (
    <InspectorPart>
      <h3 className="text-[13px] font-semibold">Overrides</h3>
      <ul className="divide-y">
        {overrides.map((override) => (
          <li
            className="flex items-center justify-between gap-3 py-2 last:pb-0"
            key={override.field}
          >
            <div className="min-w-0 space-y-0.5">
              <OverrideName {...override} />
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {inOut(override)} <SourceLabel {...originOf(override)} />
                {task.drafts[override.field] !== undefined && override.manager === null && (
                  <DraftLabel>{notApplied(1)}</DraftLabel>
                )}
              </p>
              {isAwaited(read) && !isOverrideInUse(override, model.history ?? []) && <Pending />}
              <StrandedDraft
                draft={task.drafts[override.field]}
                onTakeOut={() => onTakeOut(override)}
                override={override}
              />
            </div>
            {canChange && override.manager === null && (
              <OperatorControl operation={CHANGE_PRICES}>
                {(blocked) => (
                  <button
                    className={TEXT_BUTTON}
                    disabled={blocked !== undefined}
                    onClick={() => onOpen(override)}
                    type="button"
                  >
                    Change
                    <span className="sr-only"> the override {reachOf(override)}</span>
                  </button>
                )}
              </OperatorControl>
            )}
          </li>
        ))}
        {gone.map((override) => (
          <li className="space-y-0.5 py-2 last:pb-0" key={override.field}>
            <OverrideName {...override} />
            <p>
              <RemovedBy field={override.field} now={now} read={read} />.
            </p>
            <StrandedDraft
              draft={task.drafts[override.field]}
              isGone
              onTakeOut={() => onTakeOut(override)}
              override={override}
            />
          </li>
        ))}
      </ul>
    </InspectorPart>
  );
}

// Drops a drafted removal of an override that somebody else has removed already, and
// closes its form with that said. A change of this browser's own, still out or with its
// answer lost, settles by itself.
const useSettledRemovals = (
  model: string,
  { onClosed, read, task }: { onClosed: () => void; read: PricesRead; task: ModelTask },
) => {
  const isOut = task.isPending || task.refusal?.kind === 'lost';
  const settled = isOut
    ? undefined
    : Object.entries(task.drafts).find(
        ([, { base, isRemoved }]) =>
          isRemoved && !read.overrides.some(({ field }) => field === base?.field),
      )?.[0];
  const { storedVersion } = read.version;
  useEffect(() => {
    if (settled === undefined) {
      return;
    }
    const { drafts, open } = modelTask(model);
    const { [settled]: draft, ...others } = drafts;
    if (open !== settled || draft?.base == null) {
      updateModel(model, { drafts: others });
      return;
    }
    updateModel(model, {
      drafts: others,
      made: {
        text: `The override ${reachOf(draft.base)} was removed already.`,
        version: storedVersion ?? 0,
      },
      open: undefined,
      refusal: undefined,
    });
    onClosed();
  }, [settled]);
};

// One model: its prices by day, tier and source, its overrides, and for a browser
// that can change them, the form for one beside that.
export function PriceInspector({
  back,
  backAfter,
  model,
  now,
  read,
}: {
  back: ReactNode;
  backAfter: ReactNode;
  model: PricedModel;
  now: number;
  read: PricesRead;
}) {
  const name = model.model;
  const heading = useRef<HTMLHeadingElement>(null);
  const deskTrigger = useRef<HTMLButtonElement>(null);
  const phoneTrigger = useRef<HTMLButtonElement>(null);
  // Removing and keeping stand in one place, so focus passes from one to the other.
  const removal = useRef<HTMLButtonElement>(null);
  const wide = useDesktopWide();
  const { access } = useOperator();
  const device = access.kind === 'approved' ? access.device.id : undefined;
  const task = useModelTask(name);
  const { drafts, open } = task;
  const overrides = read.overrides.filter((each) => each.model === name).toSorted(byNewest);
  const history = model.history ?? [];
  const today = new Date(now).toISOString().slice(0, 10);

  const { activeSince, activeVersion, problem, storedVersion } = read.version;
  const pending = pendingPrices(read, now);
  const state = controlState(access, CHANGE_PRICES);
  const canUse =
    storedVersion !== null && isPriceable(name) && (state === 'usable' || state === 'blocked');
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it.
  const canChange = canUse && (pending === undefined || problem !== null);

  // The form that is open, whose texts are the stored ones until something is typed.
  const openOverride = overrides.find(({ field }) => field === open);
  const isEditing =
    open !== undefined &&
    canUse &&
    (openOverride?.manager ?? null) === null &&
    (open === NEW || openOverride !== undefined || drafts[open] !== undefined);
  const contextWindow = (inUseAt(history, null, today) ?? history[0])?.contextWindow;
  const initial: OverrideDraft = {
    base: openOverride ?? null,
    isRemoved: false,
    texts: openOverride === undefined ? newTexts(today, contextWindow) : textsOf(openOverride),
  };
  const draft = isEditing ? drafts[open] : undefined;
  const drafting = isEditing ? draftingOf(name, draft ?? initial, overrides, device) : undefined;
  const isDrafted = draft !== undefined && drafting?.isDrafted === true;

  const isFormOpen = open !== undefined;
  useEffect(() => {
    // The button that led here to an open form went with its own page.
    if (isFormOpen && document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  useEffect(
    // What came of a change belongs to this visit.
    () => () => {
      if (modelTasks.get(name)?.made !== undefined) {
        updateModel(name, { made: undefined });
      }
    },
    [name],
  );

  const close = () => {
    updateModel(name, { open: undefined, refusal: undefined });
    focusShown(deskTrigger, phoneTrigger, heading);
  };
  const apply = useApply(name, read, {
    drafting,
    onDone: () => focusShown(deskTrigger, phoneTrigger, heading),
  });
  useSettledRemovals(name, {
    onClosed: () => focusShown(deskTrigger, phoneTrigger, heading),
    read,
    task,
  });
  const openForm = (key: string) => {
    updateModel(name, { made: undefined, open: key, refusal: undefined });
    focusShown(heading);
  };
  const keep = (next: OverrideDraft | undefined) => {
    if (open === undefined) {
      return;
    }
    const { [open]: _dropped, ...others } = modelTask(name).drafts;
    updateModel(name, {
      drafts: next === undefined ? others : { ...others, [open]: next },
      made: undefined,
      refusal: undefined,
    });
  };

  const words = draftWords(name, task, overrides);
  const refused = refusedPrice(drafting?.duplicate, { model: name, now, read, task });
  const made =
    pending === undefined && task.made !== undefined && activeVersion === task.made.version
      ? activeOutcome({
          now,
          since: activeSince === null ? undefined : Date.parse(activeSince),
          text: task.made.text,
        })
      : undefined;
  const trigger = { label: 'Add an override', onOpen: () => openForm(NEW) };

  let action: ReactNode;
  if (isEditing) {
    action = (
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
    );
  } else if (canChange) {
    action = (
      <OperatorControl operation={CHANGE_PRICES}>
        {(blocked) => (
          <InspectorTrigger blocked={blocked} trigger={{ ...trigger, ref: deskTrigger }} />
        )}
      </OperatorControl>
    );
  }

  let bar: ReactNode;
  if (drafting !== undefined) {
    const { missing } = drafting;
    const isMissing = isDrafted && missing.length > 0;
    let blocked: string | undefined;
    if (state === 'blocked') {
      blocked = HUB_UNREACHABLE;
    } else if (isMissing) {
      blocked = `Give the ${listNames(missing.map(partName))}.`;
    }
    bar = (
      <EditBar
        apply={applyText(drafting)}
        blocked={blocked}
        canApply={isDrafted}
        draft={isDrafted ? notApplied(1, open === NEW ? 'new override' : 'change') : undefined}
        isPending={task.isPending}
        onApply={() => {
          void apply();
        }}
        onClose={close}
        onDiscard={() => {
          keep(undefined);
          close();
        }}
        outcome={refused ?? pending ?? made}
      />
    );
  } else {
    bar = (
      <RestBar
        back={backAfter}
        operation={CHANGE_PRICES}
        outcome={
          // A browser revoked while it edits has no form left to hear it from.
          refused ??
          pending ??
          made ??
          (words !== undefined && canUse
            ? { kind: 'done', text: <DraftLabel>{words}</DraftLabel> }
            : undefined)
        }
        trigger={canChange ? { ...trigger, ref: phoneTrigger } : undefined}
      />
    );
  }

  const held = overrides.filter(({ manager }) => manager !== null);
  return (
    <Inspector action={action} back={back} bar={bar} heading={heading} title={name}>
      {isRecalculating(read.recalculation) && wide !== true && (
        <InspectorPart className="lg:hidden">
          <RecalculationLine {...read.recalculation} />
        </InspectorPart>
      )}
      <InspectorPart>
        <PriceHistoryChart
          draft={isDrafted && drafting !== undefined ? draftPrice(drafting) : undefined}
          now={now}
          prices={model.history}
        />
        {model.unpricedRequests > 0 && (
          <p className="mt-3 text-muted-foreground">
            {count(model.unpricedRequests, 'request')}{' '}
            {model.unpricedRequests === 1 ? 'has' : 'have'} no price{' '}
            {history.length === 0
              ? 'from any source'
              : 'on their day, or use tokens of a kind that has none'}
            .
          </p>
        )}
        {!isPriceable(name) && (
          <p className="mt-3 text-muted-foreground">
            This is not a model id that an override can name.
          </p>
        )}
      </InspectorPart>
      {drafting !== undefined && open !== undefined && (
        <InspectorPart className="space-y-3">
          <h3 className="text-[13px] font-semibold">
            {open === NEW
              ? 'New override'
              : `Change the override ${reachOf(drafting.draft.base ?? openOverride!)}`}
          </h3>
          <ChangedSince drafting={drafting} now={now} read={read} />
          {task.refusal?.kind === 'invalid' && drafting.duplicate !== undefined && (
            <div className="text-muted-foreground">
              Change that override, or give this one another date or prompt tier. Your draft is
              kept.
              {drafting.duplicate.manager === null ? (
                <button
                  className={`${TEXT_BUTTON} -mx-2 block`}
                  onClick={() => openForm(drafting.duplicate?.field ?? NEW)}
                  type="button"
                >
                  Change the existing override
                </button>
              ) : (
                ` That one is managed by ${drafting.duplicate.manager}.`
              )}
            </div>
          )}
          {drafting.draft.isRemoved ? (
            <div>
              <p>
                <b className="border-b border-dashed border-foreground font-semibold">
                  Removed, once this applies.
                </b>{' '}
                Requests from {longDay(drafting.draft.base?.validFrom ?? today)} on then take the
                next price in line, or read as unpriced without one.
              </p>
              <button
                className={`${TEXT_BUTTON} -mx-2`}
                onClick={() => {
                  keep({ ...drafting.draft, isRemoved: false });
                  focusShown(removal);
                }}
                ref={removal}
                type="button"
              >
                Keep the override
              </button>
            </div>
          ) : (
            <>
              <PriceFields
                draft={draft}
                errors={errorsOf(drafting, task)}
                onType={(part, text) => {
                  const from = modelTask(name).drafts[open] ?? initial;
                  keep({ ...from, texts: { ...from.texts, [part]: text } });
                }}
                standing={standingOf(read.version)}
                stored={openOverride}
                texts={drafting.draft.texts}
              />
              {openOverride !== undefined && (
                <button
                  className={`${TEXT_BUTTON} -mx-2`}
                  onClick={() => {
                    keep({ ...drafting.draft, isRemoved: true });
                    focusShown(removal);
                  }}
                  ref={removal}
                  type="button"
                >
                  Remove this override
                </button>
              )}
            </>
          )}
        </InspectorPart>
      )}
      {!isEditing && (
        <>
          <OverrideList
            canChange={canChange}
            model={model}
            now={now}
            onOpen={({ field }) => openForm(field)}
            onTakeOut={({ field }) => {
              const { [field]: _dropped, ...others } = drafts;
              updateModel(name, {
                drafts: others,
                open: open === field ? undefined : open,
                refusal: undefined,
              });
            }}
            overrides={overrides}
            read={read}
            task={canUse ? task : { ...task, drafts: {} }}
          />
          <PriceLocks
            heading={heading}
            held={held}
            onReleased={(text, version) =>
              updateModel(name, { made: { text, version }, refusal: undefined })
            }
            version={versionOf(read)}
          />
        </>
      )}
    </Inspector>
  );
}
