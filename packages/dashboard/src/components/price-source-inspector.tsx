import { LITELLM_PRICE_LIST, PricesChangedSchema, PricesReleasedSchema } from '@heimdall/schema';
import type { PricesRead, StoredPriceSource } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { focusShown } from '../lib/focus-shown.ts';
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
import { useHubChange } from '../lib/use-hub-change.ts';
import { useSettingChange } from '../lib/use-setting-change.ts';
import { DateTime } from './date-time.tsx';
import { LockedDraft, TEXT_BUTTON } from './limit-fields.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { ExclusiveChoice } from './patterns/exclusive-choice.tsx';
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
import { DraftLabel, notApplied } from './patterns/source-label.tsx';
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

// Where the Hub fetches list prices from, and for a browser that can change it, the
// choice in its place.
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
  const deskTrigger = useRef<HTMLButtonElement>(null);
  const phoneTrigger = useRef<HTMLButtonElement>(null);
  const { access } = useOperator();
  const change = useSettingChange<SourceDraft | undefined>();
  const release = useHubChange();
  const router = useRouter();
  const device = access.kind === 'approved' ? access.device.id : undefined;
  const task = useSourceTask();
  const drafting = sourceDraftingOf(read, task, device);
  const { changed, draft, isDrafted, isMissing, problems, source } = drafting;
  const { active, fetchedModels, lastFetchAt, stored } = read.source;
  const { activeSince, activeVersion, problem, storedVersion } = read.version;
  const manager = stored?.manager ?? null;

  const pending = pendingPrices(read, now);
  const state = controlState(access, CHANGE_PRICES);
  const isApproved = state === 'usable' || state === 'blocked';
  const canUse = storedVersion !== null && manager === null && isApproved;
  const canChange = canUse && (pending === undefined || problem !== null);
  const isEditing = task.isEditing && canUse;

  useEffect(
    () => () => {
      if (sourceTask().made !== undefined) {
        updateSource({ made: undefined });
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
        made: { text: FOUND, version: storedVersion ?? 0 },
        refusal: undefined,
      });
    }
  }, [isFound, lost, stored, storedVersion]);

  const close = (left: Partial<SourceTask> = {}) => {
    updateSource({ isEditing: false, refusal: undefined, ...left });
    focusShown(deskTrigger, phoneTrigger, heading);
  };
  const keep = (next: Partial<SourceDraft>) =>
    updateSource({
      draft: { ...draft, ...sourceTask().draft, ...next },
      made: undefined,
      refusal: undefined,
    });
  const apply = async () => {
    if (problems.length > 0) {
      updateSource({ refusal: { kind: 'invalid', problems } });
      return;
    }
    const sent = draft;
    const text = doneText(sent);
    updateSource({
      isPending: true,
      made: undefined,
      refusal: undefined,
      shownAt: read.latest?.at,
    });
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
    const made = { text, version: result.answer.prices.version };
    const { change: record } = result.answer;
    // Without a change, what was sent is what was stored already.
    const left = sourceDraftAfter(
      sourceTask().draft,
      sent,
      record === null ? stored : sourceStoredBy(sent, record.at),
    );
    if (left !== undefined) {
      updateSource({ draft: left, isPending: false, made });
    } else {
      close({ draft: undefined, isPending: false, made });
    }
  };

  const refused = refusedSource(task, { now, read });
  const made =
    pending === undefined && task.made !== undefined && activeVersion === task.made.version
      ? activeOutcome({
          now,
          since: activeSince === null ? undefined : Date.parse(activeSince),
          text: task.made.text,
        })
      : undefined;
  const words = isDrafted ? notApplied(1) : undefined;
  const trigger = {
    label: 'Change price source',
    onOpen: () => {
      updateSource({ isEditing: true, made: undefined });
      focusShown(heading);
    },
  };
  let blocked: string | undefined;
  if (state === 'blocked') {
    blocked = HUB_UNREACHABLE;
  } else if (isDrafted && isMissing) {
    blocked = 'Give the address of the list.';
  }
  return (
    <Inspector
      action={
        isEditing ? (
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
        ) : (
          canChange && (
            <OperatorControl operation={CHANGE_PRICES}>
              {(why) => (
                <InspectorTrigger blocked={why} trigger={{ ...trigger, ref: deskTrigger }} />
              )}
            </OperatorControl>
          )
        )
      }
      back={back}
      bar={
        isEditing ? (
          <EditBar
            apply={draft.choice === 'off' ? 'Turn fetching off' : 'Set price source'}
            blocked={blocked}
            canApply={isDrafted}
            draft={words}
            isPending={task.isPending}
            onApply={() => {
              void apply();
            }}
            onClose={() => close()}
            onDiscard={() => close({ draft: undefined })}
            outcome={refused ?? pending ?? made}
          />
        ) : (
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
        )
      }
      heading={heading}
      title="Price source"
    >
      {isEditing ? (
        <InspectorPart className="space-y-3">
          <DraftNotice>
            {changed !== undefined && (
              <ChangedSource changed={changed} from={draft.base} now={now} read={read} />
            )}
          </DraftNotice>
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
        </InspectorPart>
      ) : (
        <InspectorPart className="space-y-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SourceText value={active} /> <SourceOrigin read={read} />
          </p>
          {manager !== null && isApproved && isDrafted && (
            <LockedDraft
              onTakeOut={() =>
                updateSource({ draft: undefined, isEditing: false, refusal: undefined })
              }
            >
              {draft.choice === 'list'
                ? draft.address || 'another list'
                : CHOICES.find(({ value }) => value === draft.choice)?.label}
            </LockedDraft>
          )}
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
      )}
      <InspectorPart>
        <h3 className="text-[13px] font-semibold">What stays</h3>
        <p className="mt-1">
          {read.overrides.length === 0
            ? 'Fetched prices win over the ones that come with the Hub, in the same tier.'
            : `Your ${count(read.overrides.length, 'override')} ${read.overrides.length === 1 ? 'stays and still wins' : 'stay and still win'} over fetched prices in the same tier.`}
        </p>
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
                  updateSource({
                    made: {
                      text: `The price source is no longer managed by ${manager}. It stays as it is.`,
                      version: sent.answer.prices.version,
                    },
                    refusal: undefined,
                  });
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
    </Inspector>
  );
}
