import { Link } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { statusWord } from '../lib/lane.ts';
import { contentFrame } from '../lib/layout.ts';
import { DESKTOP_TABS, desktopTab, SYSTEM_TABS } from '../lib/system-search.ts';
import type { ChartGroup, SystemSearch, SystemTab } from '../lib/system-search.ts';
import { cn } from '../lib/utils.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import type { SystemNavigation } from '../server/system-navigation.ts';
import { MARK_COLOR } from './attention-status.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';
import { RangePicker } from './range-picker.tsx';

const TAB_NAMES: Record<SystemTab, string> = {
  activity: 'Activity',
  now: 'Now',
  records: 'Records',
  sessions: 'Sessions',
  vitals: 'Vitals',
};

const statusLabel = (system: SystemNavigation[number]) => {
  if (system.status === 'unpaired') {
    return 'Unpaired';
  }
  if (system.level === 'alert') {
    return 'Alert';
  }
  if (system.level === 'warning') {
    return 'Warning';
  }
  return statusWord(system.status);
};

// The level a System's word names, whose mark stands beside it.
const markedLevel = ({ level, status }: SystemNavigation[number]) =>
  status !== 'unpaired' && (level === 'alert' || level === 'warning') ? level : undefined;

const statusColor = (system: SystemNavigation[number]) => {
  if (system.status === 'unpaired') {
    return 'text-muted-foreground';
  }
  if (system.level !== undefined) {
    return MARK_COLOR[system.level];
  }
  return system.status === 'up' ? 'text-status-good-text' : 'text-muted-foreground';
};

// A chip's mark: the shape of an alert or a warning, or a dot. The current
// chip is dark in Daylight and light in Dusk, so its mark sits on the page color.
function ChipMark({ isCurrent, system }: { isCurrent: boolean; system: SystemNavigation[number] }) {
  const level = markedLevel(system);
  if (level !== undefined) {
    return (
      <span className={cn('rounded-sm', isCurrent && 'bg-background p-0.5')}>
        <ConditionGlyph kind={level} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2.5 rounded-full',
        statusColor(system),
        isCurrent && 'ring-2 ring-background',
        system.status === 'up' || system.level !== undefined
          ? 'bg-current'
          : 'border-2 border-current',
        system.status === 'unpaired' && 'border-2 border-dashed bg-transparent',
      )}
    />
  );
}

// The System's local navigation stays visible: its name and status, a chip for
// each System to switch to, and its tabs. Switching Systems keeps the tab,
// range and chart layouts, and drops the sample. `action` ends the title's row,
// and can take a row of its own on a phone.
export function SystemNavigationHeader({
  action,
  current,
  layouts = {},
  range,
  systems,
  tab,
}: {
  action?: ReactNode;
  current: string;
  layouts?: Partial<Pick<SystemSearch, ChartGroup>>;
  range: Range;
  systems: SystemNavigation;
  tab: SystemTab;
}) {
  const selected = systems.find((system) => system.name === current);
  const selectedLevel = selected === undefined ? undefined : markedLevel(selected);
  const activePill = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    activePill.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  return (
    // Under the top bar, it sticks below the strip that paints the status area. On
    // a short viewport, such as a zoomed one, it would cover the page, so it scrolls.
    <header className="tall:sticky top-[max(6px,env(safe-area-inset-top))] z-20 border-b bg-background sm:pointer-fine:top-[env(safe-area-inset-top)]">
      <div className={contentFrame('wide')}>
        <div className="flex min-h-14 flex-wrap items-center gap-x-3">
          <Link
            className="flex min-h-11 shrink-0 items-center text-base text-muted-foreground lg:hidden"
            to="/"
          >
            ‹ Home
          </Link>
          <h1 className="min-w-0 flex-1 text-2xl font-semibold wrap-anywhere">{current}</h1>
          {selected !== undefined && (
            <span
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 text-sm font-semibold',
                statusColor(selected),
              )}
            >
              {selectedLevel !== undefined && <ConditionGlyph kind={selectedLevel} />}
              {statusLabel(selected)}
            </span>
          )}
          {action}
        </div>
        <nav
          aria-label="Systems"
          className="flex gap-2 overflow-x-auto pb-2 [scrollbar-width:thin] lg:gap-1.5"
        >
          {systems.map((system) => (
            <Link
              aria-current={system.name === current ? 'page' : undefined}
              aria-label={`${system.name}: ${statusLabel(system)}`}
              className={cn(
                'flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-3 text-base lg:min-h-8 lg:gap-1.5 lg:px-2.5 lg:text-sm',
                system.name === current
                  ? 'border-foreground bg-foreground text-background'
                  : 'bg-secondary',
              )}
              hash=""
              key={system.name}
              params={{ name: system.name }}
              ref={system.name === current ? activePill : undefined}
              search={{ range, tab, ...layouts }}
              to="/systems/$name"
            >
              <ChipMark isCurrent={system.name === current} system={system} />
              {system.name}
            </Link>
          ))}
        </nav>
        <div className="hidden items-center justify-between gap-4 lg:flex">
          <nav aria-label="System views" className="flex gap-6">
            {DESKTOP_TABS.map((item) => (
              <Link
                aria-current={desktopTab(tab) === desktopTab(item.tab) ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-1.5 text-base text-muted-foreground sm:px-4',
                  desktopTab(tab) === desktopTab(item.tab) &&
                    'border-select font-semibold text-foreground',
                )}
                from="/systems/$name"
                hash=""
                key={item.name}
                resetScroll
                search={(previous) => ({ ...previous, tab: item.tab })}
                to="."
              >
                {item.name}
              </Link>
            ))}
          </nav>
          {desktopTab(tab) === 'overview' && <RangePicker current={range} />}
        </div>
        <nav
          aria-label="System views"
          className="flex justify-between gap-1 overflow-x-auto lg:hidden"
        >
          {SYSTEM_TABS.map((item) => (
            <Link
              aria-current={tab === item ? 'page' : undefined}
              className={cn(
                'flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-1.5 text-base text-muted-foreground sm:px-4',
                tab === item && 'border-select font-semibold text-foreground',
              )}
              from="/systems/$name"
              hash=""
              key={item}
              resetScroll
              search={(previous) => ({ ...previous, tab: item })}
              to="."
            >
              {TAB_NAMES[item]}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
