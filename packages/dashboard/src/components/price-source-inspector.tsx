import { LITELLM_PRICE_LIST, PricesChangedSchema, PricesReleasedSchema } from '@heimdall/schema';
import type { PricesRead, StoredPriceSource } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { capitalized, setterName } from '../lib/limit-words.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import {
  isSourceFound,
  sourceDraftAfter,
  sourceDraftingOf,
  sourceStoredBy,
  sourceTask,
  updateSource,
  useSourceTask,
} from '../lib/price-draft.ts';
import type { SourceChoice, SourceDraft, SourceTask } from '../lib/price-draft.ts';
import { isQueryHidden } from '../lib/price-words.ts';
import { FOUND } from '../lib/setting-refusal.ts';
import { useHeld } from '../lib/use-held.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { useMadeNotice } from '../lib/use-made-notice.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';
import {
  Inspector,
  InspectorPart,
  InspectorTrigger,
  RestBar,
  SettingEditor,
} from './patterns/list-inspector.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { SettingLock } from './patterns/setting-lock.tsx';
import { DraftNotice, refusedOutcome } from './patterns/setting-outcome.tsx';
import { notApplied } from './patterns/source-label.tsx';
import { TextField } from './patterns/text-field.tsx';
import {
  CHANGE_PRICES,
  count,
  pendingPrices,
  SourceOrigin,
  SourceText,
  stalePrices,
} from './price-parts.tsx';

const CHOICES: readonly { hint: string; label: string; value: SourceChoice }[] = [
  {
    hint: 'The default. Fetched when the Hub starts and about once a day.',
    label: 'LiteLLM’s public list',
    value: 'litellm',
  },
  {
    hint: 'An http or https address that serves a list in the same format.',
    label: 'Another list',
    value: 'list',
  },
  {
    hint: 'The Hub fetches nothing. Prices already fetched stay in use. A model with no price from any source reads as unpriced, never free.',
    label: 'Off',
    value: 'off',
  },
];

const refusedSource = (
  { refusal, shownAt }: SourceTask,
  { now, read: { latest } }: { now: number; read: PricesRead },
): Outcome | undefined => {
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      return refusedOutcome('Check the list address.');
    }
    case 'locked': {
      return refusedOutcome(
        `The price source is managed by ${refusal.locked[0]?.manager ?? 'a manager'}.`,
      );
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    case 'stale': {
      return stalePrices(latest, { now, shownAt });
    }
    default: {
      return refusedOutcome(refusal.error);
    }
  }
};

const doneText = ({ address, choice }: SourceDraft) => {
  switch (choice) {
    case 'off': {
      return 'The Hub fetches no prices, and keeps the ones it has.';
    }
    case 'litellm': {
      return 'The Hub fetches LiteLLM’s public list.';
    }
    default: {
      return `The Hub fetches ${new URL(address.trim()).host}.`;
    }
  }
};

// What somebody else made of the source under this draft: who, when, and from what. An
// address never says what its query is, only that it is another one. A draft that began
// from nothing stored began from the built-in list.
function ChangedSource({
  changed,
  from,
  now,
  read: {
    source: { active },
  },
}: {
  changed: StoredPriceSource | null;
  from: SourceDraft['base'];
  now: number;
  read: PricesRead;
}) {
  const was = from?.value ?? ({ kind: 'list', url: LITELLM_PRICE_LIST } as const);
  const is = changed?.value ?? active;
  const isQueryOnly = isQueryHidden(is) && JSON.stringify(was) === JSON.stringify(is);
  return (
    <>
      {capitalized(setterName(changed?.setBy ?? null) ?? 'somebody else')} changed the price source
      {changed !== null && (
        <>
          {' '}
          at <DateTime at={Date.parse(changed.setAt)} format="when" now={now} />
        </>
      )}
      {isQueryOnly ? (
        <>
          , to another query of <SourceText value={is} />
        </>
      ) : (
        <>
          , from <SourceText value={was} /> to <SourceText value={is} />
        </>
      )}
      . Your draft is kept. Check it, then apply it.
    </>
  );
}

const staysText = ({ overrides }: PricesRead) =>
  overrides.length === 0
    ? 'Fetched prices win over the ones that come with the Hub, in the same tier.'
    : `Your ${count(overrides.length, 'override')} ${overrides.length === 1 ? 'stays and still wins' : 'stay and still win'} over fetched prices in the same tier.`;

// What the page says of a draft of the source that this browser can apply, or undefined.
// While the editor is open it says what it did before.
export const useSourceDraft = (read: PricesRead): string | undefined => {
  const { access } = useOperator();
  const task = useSourceTask();
  const { isDrafted } = sourceDraftingOf(read, task);
  const canChange = controlState(access, CHANGE_PRICES) !== 'hidden';
  return useHeld(isDrafted && canChange ? notApplied(1) : undefined, task.isEditing);
};

const close = (left: Partial<SourceTask> = {}) => updateSource({ isEditing: false, ...left });

// Where the Hub fetches list prices from, and for a browser that can change it, the
// button that opens the editor.
export function PriceSourceInspector({
  back,
  backAfter,
  now,
  read,
}: {
  back: ReactNode;
  backAfter: ReactNode;
  now: number;
  read: PricesRead;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement>(null);
  const { access } = useOperator();
  const change = useSettingChange<SourceDraft | undefined>();
  const release = useHubChange();
  const router = useRouter();
  const device = access.kind === 'approved' ? access.device.id : undefined;
  const task = useSourceTask();
  const drafting = sourceDraftingOf(read, task, device);
  const { changed, draft, isDrafted, isMissing, problems, source } = drafting;
  const { active, fetchedModels, lastFetchAt, stored } = read.source;
  const { problem, storedVersion } = read.version;
  const onMade = useMadeNotice(read.version, 'price-source');
  const manager = stored?.manager ?? null;

  const pending = pendingPrices(read, now);
  const state = controlState(access, CHANGE_PRICES);
  const isApproved = state === 'usable' || state === 'blocked';
  const canChange =
    storedVersion !== null && manager === null && (pending === undefined || problem !== null);

  useEffect(
    // Leaving the page closes the editor, and keeps its draft.
    () => () => {
      if (sourceTask().isEditing) {
        updateSource({ isEditing: false });
      }
    },
    [],
  );

  const lost = task.refusal?.kind === 'lost' ? task.refusal.sent : undefined;
  const isFound = lost !== undefined && isSourceFound(read, lost);
  useEffect(() => {
    if (isFound && lost !== undefined) {
      const { draft: held, isEditing: wasEditing } = sourceTask();
      const left = sourceDraftAfter(held, lost, stored);
      updateSource({
        draft: left,
        isEditing: left !== undefined && wasEditing,
        refusal: undefined,
      });
      onMade({ text: FOUND }, storedVersion ?? 0);
    }
  }, [isFound, lost, onMade, stored, storedVersion]);

  const keep = (next: Partial<SourceDraft>) =>
    updateSource({
      draft: { ...draft, ...sourceTask().draft, ...next },
      refusal: undefined,
    });
  const apply = async () => {
    if (problems.length > 0) {
      updateSource({ refusal: { kind: 'invalid', problems } });
      return;
    }
    const sent = draft;
    const text = doneText(sent);
    updateSource({ isPending: true, refusal: undefined, shownAt: read.latest?.at });
    const result = await change(sent, {
      answers: PricesChangedSchema,
      body: { source, version: storedVersion ?? 0 },
      method: 'PUT',
      path: '/prices',
    });
    if (result.kind === 'refused') {
      updateSource({ isPending: false, refusal: result.refusal });
      return;
    }
    const { change: record, prices } = result.answer;
    // Without a change, what was sent is what was stored already.
    const left = sourceDraftAfter(
      sourceTask().draft,
      sent,
      record === null ? stored : sourceStoredBy(sent, record.at),
    );
    updateSource({
      draft: left,
      isEditing: left !== undefined && sourceTask().isEditing,
      isPending: false,
    });
    onMade({ text }, prices.version);
  };

  const trigger = {
    label: 'Change price source',
    onOpen: (button: HTMLButtonElement) => {
      opener.current = button;
      updateSource({ isEditing: true });
    },
  };
  let blocked: string | undefined;
  if (state === 'blocked') {
    blocked = HUB_UNREACHABLE;
  } else if (manager !== null) {
    blocked = `${manager} manages the price source now.`;
  } else if (isDrafted && isMissing) {
    blocked = 'Give the address of the list.';
  }
  const lockedDraft = manager !== null && isApproved && isDrafted && (
    <LockedDraft onTakeOut={() => close({ draft: undefined, refusal: undefined })}>
      {draft.choice === 'list'
        ? draft.address || 'another list'
        : CHOICES.find(({ value }) => value === draft.choice)?.label}
    </LockedDraft>
  );
  const inUse = (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <SourceText value={active} /> <SourceOrigin read={read} />
    </p>
  );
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
          draft={useSourceDraft(read)}
          operation={CHANGE_PRICES}
          outcome={pending}
          trigger={canChange ? trigger : undefined}
        />
      }
      heading={heading}
      title="Price source"
    >
      <InspectorPart className="space-y-1">
        {inUse}
        {!task.isEditing && lockedDraft}
        <p className="text-muted-foreground">
          {active?.kind === 'off'
            ? 'The Hub fetches nothing. Prices it fetched before stay in use.'
            : 'Fetched when the Hub starts, when this changes, and about once a day.'}
        </p>
        <p className="text-muted-foreground">
          {count(fetchedModels, 'model')} fetched.{' '}
          {lastFetchAt === null ? (
            'No fetch is recorded.'
          ) : (
            <>
              Last fetch <DateTime at={Date.parse(lastFetchAt)} format="when" now={now} />.
            </>
          )}
        </p>
      </InspectorPart>
      <InspectorPart>
        <h3 className="text-[13px] font-semibold">What stays</h3>
        <p className="mt-1">{staysText(read)}</p>
      </InspectorPart>
      {manager !== null && (
        <InspectorPart>
          <h3 className="text-[13px] font-semibold">Managed settings</h3>
          <ul className="divide-y">
            <SettingLock
              heading={heading}
              label="Price source"
              manager={manager}
              name="the price source"
              onRelease={async () => {
                const sent = await release({
                  answers: PricesReleasedSchema,
                  body: {
                    area: 'prices',
                    field: 'source',
                    system: null,
                    version: storedVersion ?? 0,
                  },
                  method: 'POST',
                  path: '/setting-releases',
                });
                if (sent.kind === 'done') {
                  onMade(
                    {
                      text: `The price source is no longer managed by ${manager}. It stays as it is.`,
                    },
                    sent.answer.prices.version,
                  );
                  updateSource({ refusal: undefined });
                } else if (sent.kind === 'refused') {
                  void router.invalidate();
                }
                return sent;
              }}
            >
              It stays as it is, and anyone who can change prices can then change it. The next
              configuration document from {manager} locks it again, unless the setting is removed
              there.
            </SettingLock>
          </ul>
        </InspectorPart>
      )}
      <SettingEditor
        apply={draft.choice === 'off' ? 'Turn fetching off' : 'Set price source'}
        blocked={blocked}
        canApply={isDrafted}
        draft={isDrafted ? notApplied(1) : undefined}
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
        outcome={refusedSource(task, { now, read }) ?? pending}
        title="Price source"
      >
        <DraftNotice>
          {changed !== undefined && (
            <ChangedSource changed={changed} from={draft.base} now={now} read={read} />
          )}
        </DraftNotice>
        {manager === null ? (
          <>
            <ExclusiveChoice
              label="Where the Hub fetches prices from"
              onChange={(choice) => keep({ choice })}
              options={CHOICES}
              value={draft.choice}
            />
            {draft.choice === 'list' && (
              <TextField
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                data-price="source"
                error={
                  task.refusal?.kind === 'invalid'
                    ? 'Give an http or https address without a user name or password.'
                    : undefined
                }
                inputMode="url"
                isDraft={isDrafted && draft.address !== ''}
                label="List address"
                onChange={(address) => keep({ address })}
                placeholder="https://prices.example/list.json"
                spellCheck={false}
                value={draft.address}
              />
            )}
            <p className="text-xs text-muted-foreground">
              Active: <SourceText value={active} />
            </p>
          </>
        ) : (
          <div className="space-y-1">
            {inUse}
            {lockedDraft}
          </div>
        )}
        <p className="text-muted-foreground">{staysText(read)}</p>
      </SettingEditor>
    </Inspector>
  );
}
