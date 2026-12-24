import { Link, useNavigate } from '@tanstack/react-router';
import { useMemo } from 'react';
import type { ReactNode } from 'react';

import { limitsNotices } from '../lib/hub-settings.ts';
import { limitsView, systemsSetting } from '../lib/limit-config.ts';
import type { LimitsView } from '../lib/limit-config.ts';
import { LIMIT_KINDS, limitKindOf } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useDraftCount } from '../lib/use-limit-draft.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { FEW_SYSTEMS } from './limit-fields.tsx';
import { LimitInspector } from './limit-inspector.tsx';
import { LimitLines } from './limit-lines.tsx';
import { pendingKeys } from './limit-outcomes.tsx';
import { InspectorRow, ListInspector } from './patterns/list-inspector.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import { notApplied } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

// The Systems the limits can be narrowed to, as a native select whose choice
// lives in the address, so Back restores it.
function LimitsPicker({ current, systems }: { current: string | undefined; systems: string[] }) {
  const navigate = useNavigate();
  return (
    <label className="flex items-center gap-2 text-[13px] text-foreground">
      <span className="flex-none">Show limits for</span>
      <select
        className="min-h-11 max-w-full min-w-0 rounded-md border border-dim bg-secondary px-2 text-sm text-foreground max-lg:text-base"
        onChange={(event) => {
          const system = event.target.value === '' ? undefined : event.target.value;
          void navigate({
            resetScroll: false,
            search: ({ item }: { item?: string }) => ({
              ...(item !== undefined && { item }),
              ...(system !== undefined && { system }),
            }),
            to: '.',
          });
        }}
        value={current ?? ''}
      >
        <option value="">All Systems</option>
        {systems.map((system) => (
          <option key={system} value={system}>
            {system}
          </option>
        ))}
      </select>
    </label>
  );
}

// The anchor of a kind's row, which the ways back from its page name, so returning
// puts focus back on it.
const limitAnchor = ({ key }: LimitKindSpec) => `limit-${key}`;

function KindRow({
  isShowing,
  kind,
  system,
  view,
}: {
  isShowing: boolean;
  kind: LimitKindSpec;
  system: string | undefined;
  view: LimitsView;
}) {
  const wide = useDesktopWide();
  const count = useDraftCount(kind, view);
  return (
    <InspectorRow
      draft={count === 0 ? undefined : notApplied(count)}
      isShowing={isShowing}
      link={(props) => (
        <Link
          {...props}
          aria-current={isShowing ? 'true' : undefined}
          id={limitAnchor(kind)}
          params={{ section: 'limits' }}
          // A phone opens the kind as a page, from the top; desktop keeps the list
          // where it was beside the inspector.
          resetScroll={wide !== true}
          search={{ item: kind.key, ...(system !== undefined && { system }) }}
          to="/hub/settings/$section"
        >
          {kind.label}
        </Link>
      )}
    >
      <LimitLines
        kind={kind}
        shown={
          system === undefined
            ? systemsSetting(kind.key, view.active).slice(0, FEW_SYSTEMS)
            : [system]
        }
        system={system}
        view={view}
      />
      {pendingKeys(kind, view).length > 0 && (
        <OutcomeLine outcome={{ kind: 'working', text: 'A change is pending' }} />
      )}
    </InspectorRow>
  );
}

const ownText = (count: number) => {
  if (count === 0) {
    return 'No System sets its own';
  }
  return count === 1 ? '1 System sets its own' : `${String(count)} Systems set their own`;
};

// Condition limits: a list of six kinds, and an inspector for the one the address
// names in `item`.
export function LimitsSection({ item, page }: { item: string | undefined; page: HubSettingsPage }) {
  const { read, systems } = page;
  const view = useMemo(() => limitsView(page), [page]);
  const system = read.system ?? undefined;
  const chosen = limitKindOf(item);
  const kind = chosen ?? LIMIT_KINDS[0]!;
  const picker = <LimitsPicker current={system} systems={systems} />;
  const back = (children: ReactNode, className: string) => (
    <Link
      className={className}
      hash={limitAnchor(kind)}
      params={{ section: 'limits' }}
      search={system === undefined ? {} : { system }}
      to="/hub/settings/$section"
    >
      {children}
    </Link>
  );
  return (
    <ListInspector
      inspector={
        <LimitInspector
          back={back('‹ Condition limits', 'flex min-h-11 w-fit items-center text-sm text-link')}
          backAfter={back(
            '‹ Back to Condition limits',
            'inline-flex min-h-11 items-center text-sm text-link',
          )}
          // Going back to the list leaves the kind it was on, even the first one.
          key={`${kind.key} ${String(chosen !== undefined)}`}
          kind={kind}
          now={Date.parse(read.now)}
          system={system}
          systems={systems}
          view={view}
        />
      }
      isOpen={chosen !== undefined}
      list={
        <>
          <div className="mb-3 lg:hidden">{picker}</div>
          <section
            aria-label="Condition limits"
            className="overflow-hidden rounded-xl border card-surface"
          >
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3">
              <h2 className="text-base font-semibold max-lg:hidden">Condition limits</h2>
              <span className="text-[13px] text-muted-foreground">
                {ownText(read.conditionLimits.systemsSettingOwn)}
              </span>
              <div className="w-full min-w-0 max-lg:hidden">{picker}</div>
            </header>
            {limitsNotices(read.conditionLimits.version).map(({ key, text }) => (
              <p className="border-t px-4 py-3 text-[13px]" key={key}>
                <StatusLabel mark="warning">{text}</StatusLabel>
              </p>
            ))}
            <ul>
              {LIMIT_KINDS.map((each) => (
                <KindRow
                  isShowing={each.key === kind.key}
                  key={each.key}
                  kind={each}
                  system={system}
                  view={view}
                />
              ))}
            </ul>
          </section>
        </>
      }
    />
  );
}
