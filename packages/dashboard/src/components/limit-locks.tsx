import { SettingReleasedSchema } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import type { RefObject } from 'react';

import { inFieldOrder, scopeOfKey, valueIn } from '../lib/limit-config.ts';
import type { LimitsView, Scope } from '../lib/limit-config.ts';
import { limitName, limitText } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { limitTasks, updateTask } from '../lib/limit-task.ts';
import { capitalized } from '../lib/limit-words.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { OperatorControl } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { InspectorPart } from './patterns/list-inspector.tsx';
import { SourceLabel } from './patterns/source-label.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

function LockRow({
  field,
  heading,
  kind,
  manager,
  system,
  view,
}: {
  field: string;
  heading: RefObject<HTMLHeadingElement | null>;
  kind: LimitKindSpec;
  manager: string;
  system: Scope;
  view: LimitsView;
}) {
  const asked = useConfirmation();
  const change = useHubChange();
  const router = useRouter();
  const name = limitName(system, field);
  const value = limitText(field, valueIn(view.stored, system, field));
  const release = async () => {
    const sent = await change({
      answers: SettingReleasedSchema,
      body: { area: 'conditions', field, system, version: view.version },
      method: 'POST',
      path: '/setting-releases',
    });
    if (sent.kind === 'done') {
      const { version } = sent.answer.conditions;
      const { refusal } = limitTasks.get(kind.key) ?? {};
      updateTask(kind.key, {
        made: {
          text: `${capitalized(name)} is no longer managed by ${manager}. It stays ${value}.`,
          version,
        },
        // The lock it named is gone. A limit still locked says so in its place.
        refusal: refusal?.kind === 'locked' ? undefined : refusal,
      });
    } else if (sent.kind === 'refused') {
      void router.invalidate();
    }
    return sent;
  };
  return (
    <li className="py-1">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="wrap-anywhere">{capitalized(name)}</span>
          <b className="font-semibold">{value}</b>
          <SourceLabel manager={manager} source="set" />
        </span>
        <OperatorControl operation="release_setting">
          {(blocked) => (
            <button
              {...asked.trigger}
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
            >
              Release<span className="sr-only"> {name}</span>
            </button>
          )}
        </OperatorControl>
      </div>
      <Confirmation
        asked={asked}
        className="mt-2 mb-3 rounded-lg border p-3"
        confirm="Release the lock"
        isDestructive={false}
        onConfirm={release}
        returnTo={heading}
        title={`Release ${name} from ${manager}?`}
      >
        Its value stays {value}, and anyone who can change Condition limits can then change it. The
        next configuration document from {manager} locks it again, unless the setting is removed
        there.
      </Confirmation>
    </li>
  );
}

// The limits of one kind that a manager holds, each with the way for an approved
// device to release it. `system` is the one the page is
// narrowed to.
export function LimitLocks({
  heading,
  kind,
  system: shown,
  view,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  kind: LimitKindSpec;
  system: string | undefined;
  view: LimitsView;
}) {
  const locks = inFieldOrder(
    [...view.storedOf].flatMap(([key, { manager }]) => {
      const { field, system } = scopeOfKey(key);
      return manager !== null &&
        kind.fields.some((spec) => spec.field === field) &&
        (shown === undefined || system === null || system === shown)
        ? [{ field, key, manager, system }]
        : [];
    }),
  );
  if (locks.length === 0) {
    return null;
  }
  return (
    <InspectorPart>
      <h3 className="text-sm font-semibold">Managed settings</h3>
      <ul className="divide-y">
        {locks.map(({ key, ...lock }) => (
          <LockRow {...lock} heading={heading} key={key} kind={kind} view={view} />
        ))}
      </ul>
    </InspectorPart>
  );
}
