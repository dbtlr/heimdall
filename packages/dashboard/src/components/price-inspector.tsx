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
import { useHeld } from '../lib/use-held.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useMadeNotice } from '../lib/use-made-notice.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft, TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import {
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
  SettingEditor,
  useAround,
} from './patterns/list-inspector.tsx';
import { notify } from './patterns/notice.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import { DraftNotice, refusedOutcome } from './patterns/setting-outcome.tsx';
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

const NO_DRAFTS: Pick<ModelTask, 'drafts'> = { drafts: {} };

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

// How many drafts of a model differ from what is stored, as the page says it.
const draftWords = (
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

// What the page says of the drafts of a model that this browser can apply, or undefined.
// While the editor is open it says what it did before.
export const useModelDraft = (model: string, { overrides }: PricesRead): string | undefined => {
  const { access } = useOperator();
  const task = useModelTask(model);
  const words =
    controlState(access, CHANGE_PRICES) === 'hidden'
      ? undefined
      : draftWords(
          model,
          task,
          overrides.filter((each) => each.model === model),
        );
  return useHeld(words, task.open !== undefined);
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
  { drafting, onMade }: { drafting: OverrideDrafting; onMade: ReturnType<typeof useMadeNotice> },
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
      updateModel(model, { refusal: undefined });
      onMade({ text: FOUND }, storedVersion ?? 0);
    }
  }, [isFound, model, onMade, open, sentLost, storedVersion]);
  return async () => {
    if (open === undefined) {
      return;
    }
    const { draft: sent, duplicate, input, problems } = drafting;
    if (problems.length > 0 || duplicate !== undefined) {
      updateModel(model, { refusal: { kind: 'invalid', problems } });
      return;
    }
    const text = doneText(drafting);
    updateModel(model, { isPending: true, refusal: undefined, shownAt: read.latest?.at });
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
    updateModel(model, { isPending: false });
    onMade({ text }, result.answer.prices.version);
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
  onOpen: (override: StoredOverride, button: HTMLButtonElement) => void;
  // Drops the draft of one that a manager has locked since, or somebody removed.
  onTakeOut: (override: StoredOverride) => void;
  overrides: readonly StoredOverride[];
  read: PricesRead;
  task: Pick<ModelTask, 'drafts'>;
}) {
  const isDrafted = ({ field, manager }: StoredOverride) => {
    const draft = task.drafts[field];
    return (
      draft !== undefined && manager === null && draftingOf(model.model, draft, overrides).isDrafted
    );
  };
  // What drafts began from and nothing stores any more.
  const gone = Object.values(task.drafts).flatMap((draft) => {
    const drafting = draftingOf(model.model, draft, overrides);
    return draft.base !== null && drafting.changed === null && drafting.isDrafted
      ? [draft.base]
      : [];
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
                {isDrafted(override) && <DraftLabel>{notApplied(1)}</DraftLabel>}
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
                    aria-haspopup="dialog"
                    className={TEXT_BUTTON}
                    disabled={blocked !== undefined}
                    onClick={({ currentTarget }) => onOpen(override, currentTarget)}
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
// closes the editor of one that is gone with nothing typed, with that said. A change of
// this browser's own, still out or with its answer lost, settles by itself.
const useSettledRemovals = (model: string, { overrides }: PricesRead, task: ModelTask) => {
  const isOut = task.isPending || task.refusal?.kind === 'lost';
  const isStored = (key: string | undefined) => overrides.some(({ field }) => field === key);
  const settled = isOut
    ? undefined
    : (Object.entries(task.drafts).find(
        ([, { base, isRemoved }]) => isRemoved && !isStored(base?.field),
      )?.[0] ??
      (task.open === undefined ||
      task.open === NEW ||
      task.open in task.drafts ||
      isStored(task.open)
        ? undefined
        : task.open));
  useEffect(() => {
    if (settled === undefined) {
      return;
    }
    const { drafts, open } = modelTask(model);
    const { [settled]: _dropped, ...others } = drafts;
    updateModel(model, {
      drafts: others,
      ...(open === settled && { open: undefined, refusal: undefined }),
    });
    if (open === settled) {
      notify({ kind: 'done', text: 'Somebody else has removed this override already.' });
    }
  }, [model, settled]);
};

const without = (drafts: ModelTask['drafts'], key: string): ModelTask['drafts'] => {
  const { [key]: _dropped, ...others } = drafts;
  return others;
};

// What the editor of one override holds: the history with the draft, and the fields.
function OverrideForm({
  drafting,
  model,
  now,
  onKeep,
  onTakeOut,
  read,
  stored,
  typed,
}: {
  drafting: OverrideDrafting;
  model: PricedModel;
  now: number;
  onKeep: (draft: OverrideDraft) => void;
  onTakeOut: () => void;
  read: PricesRead;
  // The override as the Hub stores it now, or undefined for one it does not.
  stored: StoredOverride | undefined;
  // The draft, or undefined while nothing is typed.
  typed: OverrideDraft | undefined;
}) {
  const task = useModelTask(model.model);
  const around = useAround();
  // Removing and keeping stand in one place, so focus passes from one to the other.
  const removal = useRef<HTMLButtonElement>(null);
  const { draft, duplicate, isDrafted } = drafting;
  // What it knew as the draft went out, since the page can show what the draft stored
  // before the editor closes.
  const changed = useHeld(drafting.changed, task.isPending);
  const readBefore = useHeld(read, task.isPending);
  return (
    <>
      <ChangedSince drafting={{ ...drafting, changed }} now={now} read={readBefore} />
      <PriceHistoryChart
        draft={typed !== undefined && isDrafted ? draftPrice(drafting) : undefined}
        now={now}
        prices={model.history}
      />
      {task.refusal?.kind === 'invalid' && duplicate !== undefined && (
        <div className="text-muted-foreground">
          Change that override, or give this one another date or prompt tier.
          {duplicate.manager === null ? (
            <button
              className={`${TEXT_BUTTON} -mx-2 block`}
              onClick={() => {
                updateModel(model.model, { open: duplicate.field, refusal: undefined });
                focusShown(around);
              }}
              type="button"
            >
              Change the existing override
            </button>
          ) : (
            ` That one is managed by ${duplicate.manager}.`
          )}
        </div>
      )}
      {stored?.manager != null && (
        <div className="space-y-0.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {inOut(stored)} <SourceLabel {...originOf(stored)} />
          </p>
          <StrandedDraft draft={typed} onTakeOut={onTakeOut} override={stored} />
        </div>
      )}
      {stored?.manager == null && draft.isRemoved && (
        <div>
          <p>
            <b className="border-b border-dashed border-foreground font-semibold">
              Removed, once this applies.
            </b>{' '}
            Requests from {longDay(draft.base?.validFrom ?? '')} on then take the next price in
            line, or read as unpriced without one.
          </p>
          <button
            className={`${TEXT_BUTTON} -mx-2`}
            onClick={() => {
              onKeep({ ...draft, isRemoved: false });
              focusShown(removal);
            }}
            ref={removal}
            type="button"
          >
            Keep the override
          </button>
        </div>
      )}
      {stored?.manager == null && !draft.isRemoved && (
        <>
          <PriceFields
            draft={typed}
            errors={errorsOf(drafting, task)}
            onType={(part, text) => onKeep({ ...draft, texts: { ...draft.texts, [part]: text } })}
            standing={standingOf(read.version)}
            stored={stored}
            texts={draft.texts}
          />
          {stored !== undefined && (
            <button
              className={`${TEXT_BUTTON} -mx-2`}
              onClick={() => {
                onKeep({ ...draft, isRemoved: true });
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
    </>
  );
}

// One model: its prices by day, tier and source, its overrides, and for a browser that
// can change them, the buttons that open the editor of one.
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
  const opener = useRef<HTMLElement>(null);
  const wide = useDesktopWide();
  const { access } = useOperator();
  const device = access.kind === 'approved' ? access.device.id : undefined;
  const task = useModelTask(name);
  const { drafts, open } = task;
  const overrides = read.overrides.filter((each) => each.model === name).toSorted(byNewest);
  const history = model.history ?? [];
  const today = new Date(now).toISOString().slice(0, 10);

  const { problem, storedVersion } = read.version;
  const pending = pendingPrices(read, now);
  const state = controlState(access, CHANGE_PRICES);
  const canUse =
    storedVersion !== null && isPriceable(name) && (state === 'usable' || state === 'blocked');
  // A change the Hub has yet to take up is waited for before another one starts,
  // unless the Hub cannot load it. An open editor stays open.
  const canChange = canUse && (pending === undefined || problem !== null);

  // What the editor holds, which stays while it closes. Its texts are the stored ones
  // until something is typed.
  const key = useHeld(open ?? NEW, open === undefined);
  const stored = overrides.find(({ field }) => field === key);
  const contextWindow = (inUseAt(history, null, today) ?? history[0])?.contextWindow;
  const draft: OverrideDraft = drafts[key] ?? {
    base: stored ?? null,
    isRemoved: false,
    texts: stored === undefined ? newTexts(today, contextWindow) : textsOf(stored),
  };
  const drafting = draftingOf(name, draft, overrides, device);
  const isDrafted = key in drafts && drafting.isDrafted;

  const onMade = useMadeNotice(read.version, `prices-${name}`);
  const apply = useApply(name, read, { drafting, onMade });
  useSettledRemovals(name, read, task);
  useEffect(
    // Leaving the page closes the editor, and keeps its drafts.
    () => () => {
      if (modelTasks.get(name)?.open !== undefined) {
        updateModel(name, { open: undefined });
      }
    },
    [name],
  );

  const edit = (which: string) => (button: HTMLButtonElement) => {
    opener.current = button;
    updateModel(name, { open: which, refusal: undefined });
  };
  const close = () => updateModel(name, { open: undefined });
  const drop = (which: string) =>
    updateModel(name, {
      drafts: without(modelTask(name).drafts, which),
      open: undefined,
      refusal: undefined,
    });
  const trigger = { label: 'Add an override', onOpen: edit(NEW) };

  let blocked: string | undefined;
  if (state === 'blocked') {
    blocked = HUB_UNREACHABLE;
  } else if (stored?.manager != null) {
    blocked = `${stored.manager} manages this override now.`;
  } else if (isDrafted && drafting.missing.length > 0) {
    blocked = `Give the ${listNames(drafting.missing.map(partName))}.`;
  }
  const title =
    draft.base === null ? `New override for ${name}` : `Change the override ${reachOf(draft.base)}`;

  return (
    <Inspector
      action={
        canChange && (
          <OperatorControl operation={CHANGE_PRICES}>
            {(why) => <InspectorTrigger blocked={why} trigger={trigger} />}
          </OperatorControl>
        )
      }
      back={back}
      bar={
        <RestBar
          back={backAfter}
          draft={useModelDraft(name, read)}
          operation={CHANGE_PRICES}
          outcome={pending}
          trigger={canChange ? trigger : undefined}
        />
      }
      heading={heading}
      title={name}
    >
      {isRecalculating(read.recalculation) && wide !== true && (
        <InspectorPart className="lg:hidden">
          <RecalculationLine {...read.recalculation} />
        </InspectorPart>
      )}
      <InspectorPart>
        <PriceHistoryChart draft={undefined} now={now} prices={model.history} />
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
      <OverrideList
        canChange={canChange}
        model={model}
        now={now}
        onOpen={({ field }, button) => edit(field)(button)}
        onTakeOut={({ field }) => drop(field)}
        overrides={overrides}
        read={read}
        task={useHeld(canUse ? task : NO_DRAFTS, open !== undefined)}
      />
      <PriceLocks
        heading={heading}
        held={overrides.filter(({ manager }) => manager !== null)}
        onReleased={(text, version) => {
          onMade({ text }, version);
          updateModel(name, { refusal: undefined });
        }}
        version={versionOf(read)}
      />
      <SettingEditor
        apply={applyText(drafting)}
        blocked={blocked}
        canApply={isDrafted}
        draft={
          isDrafted ? notApplied(1, draft.base === null ? 'new override' : 'change') : undefined
        }
        heading={heading}
        isOpen={open !== undefined}
        isPending={task.isPending}
        isRevoked={state === 'hidden'}
        onApply={() => {
          void apply();
        }}
        onClose={close}
        onDiscard={() => drop(key)}
        opener={opener}
        outcome={refusedPrice(drafting.duplicate, { model: name, now, read, task }) ?? pending}
        title={title}
      >
        <OverrideForm
          drafting={drafting}
          model={model}
          now={now}
          onKeep={(next) =>
            updateModel(name, {
              drafts: { ...modelTask(name).drafts, [key]: next },
              refusal: undefined,
            })
          }
          onTakeOut={() => drop(key)}
          read={read}
          stored={stored}
          typed={drafts[key]}
        />
      </SettingEditor>
    </Inspector>
  );
}
