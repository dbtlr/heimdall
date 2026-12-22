import { Link, useRouterState } from '@tanstack/react-router';
import { Bot, Cog, Ellipsis, History, House } from 'lucide-react';
import { createContext, useContext } from 'react';

import { PHONE_TABS, phoneTabOf } from '../lib/sections.ts';
import type { PhoneTab } from '../lib/sections.ts';
import { cn } from '../lib/utils.ts';

export const ServiceAttentionCount = createContext(0);

const TAB_ICONS = { activity: History, agents: Bot, home: House, more: Ellipsis, services: Cog };

const TAB_PATHS: Record<PhoneTab, '/' | '/agents' | '/more' | '/services' | '/activity'> = {
  activity: '/activity',
  agents: '/agents',
  home: '/',
  more: '/more',
  services: '/services',
};

// The count of Services down, hidden at zero; restarts never add to it; screen readers get
// it in words. It sits beside the Services label in the top bar. With `corner`
// it sits on the corner of the phone bar's Services icon, placed from the
// tab's center, so the count adds no width to its tab and the five tabs stay
// evenly spaced. Its ring is the bar's surface: warm white in Daylight, plum
// in Dusk.
export function ServicesBadge({ corner = false }: { corner?: boolean }) {
  const count = useContext(ServiceAttentionCount);
  if (count === 0) {
    return null;
  }
  return (
    <>
      <span
        aria-hidden="true"
        className={
          corner
            ? 'absolute top-1 left-1/2 ml-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[11px] leading-4 font-semibold text-primary-foreground tabular-nums ring-2 ring-background dark:ring-bar'
            : 'rounded-full bg-primary/15 px-1.5 text-xs font-semibold text-foreground tabular-nums'
        }
      >
        {count}
      </span>
      <span className="sr-only">
        {`${String(count)} ${count === 1 ? 'Service' : 'Services'} down`}
      </span>
    </>
  );
}

// The navigation below 1024 px: a tab bar at the bottom with an icon over each
// label, Home, Services, Agents, Activity, and More, and the tab the page
// belongs to in the primary color. In Daylight it is the opaque page surface under a fine
// rule, and the current tab is also bolder with a heavier icon stroke. In Dusk
// it shares the top bar's plum ink, raised over the page with a shadow and blur.
// It leaves while the on-screen keyboard is up under a page with a pinned foot.
export function AppNavigation() {
  const location = useRouterState({ select: (state) => state.location });
  const active = phoneTabOf(location.pathname);
  return (
    <nav
      aria-label="Main navigation"
      data-bottom-bar
      className="tab-bar-ink fixed inset-x-0 bottom-0 z-40 flex border-t bg-background px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:bg-bar/92 dark:shadow-[var(--bar-shadow)] dark:backdrop-blur-lg in-data-keyboard:hidden lg:hidden"
    >
      {PHONE_TABS.map(({ key, label }) => {
        const Icon = TAB_ICONS[key];
        return (
          <Link
            // Only an exact match may make the router mark a tab too, so the
            // tab the page belongs to is the one marked.
            activeOptions={{ exact: true }}
            aria-current={active === key ? 'page' : undefined}
            className={cn(
              'relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[13px] font-normal tracking-[0.02em] text-muted-foreground dark:font-medium',
              active === key && 'font-bold text-primary dark:font-semibold',
            )}
            key={key}
            to={TAB_PATHS[key]}
          >
            <Icon
              aria-hidden="true"
              className={cn('size-6', active === key && 'stroke-[2.75] dark:stroke-2')}
            />
            {key === 'services' && <ServicesBadge corner />}
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
