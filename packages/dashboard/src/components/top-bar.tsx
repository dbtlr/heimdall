import { Link, useRouterState } from '@tanstack/react-router';

import type { FleetSummary } from '../lib/fleet.ts';
import { contentFrame } from '../lib/layout.ts';
import { sectionOf, SECTIONS } from '../lib/sections.ts';
import type { Section } from '../lib/sections.ts';
import { cn } from '../lib/utils.ts';
import type { JumpIndex } from '../server/jump-index-types.ts';
import { ServicesBadge } from './app-navigation.tsx';
import { FleetVerdict } from './fleet-verdict.tsx';
import { JumpBox } from './jump-box.tsx';

const SECTION_PATHS: Record<
  Section,
  '/' | '/activity' | '/agents' | '/maintenance' | '/services' | '/systems'
> = {
  activity: '/activity',
  agents: '/agents',
  home: '/',
  maintenance: '/maintenance',
  services: '/services',
  systems: '/systems',
};

function SectionLink({
  current,
  label,
  section,
}: {
  current: boolean;
  label: string;
  section: Section;
}) {
  // The router would also mark any link the location starts with; only an
  // exact match may agree with `current`, so the section alone is marked.
  const shared = {
    activeOptions: { exact: true },
    'aria-current': current ? ('page' as const) : undefined,
    className: cn(
      'flex min-h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[15px] text-muted-foreground hover:text-foreground',
      current &&
        'bg-secondary font-semibold text-foreground shadow-[inset_0_0_0_1px_rgb(255_246_221/0.16)]',
    ),
  };
  const content = (
    <>
      {label}
      {section === 'services' && <ServicesBadge />}
    </>
  );
  return (
    <Link {...shared} to={SECTION_PATHS[section]}>
      {content}
    </Link>
  );
}

// Heimdall's bridge and star, drawn in the bar's cream, trim, and star colors.
// The geometry is the app icon's.
function BridgeMark() {
  return (
    <svg aria-hidden="true" className="size-[31px] flex-none" viewBox="14 5 132 132">
      <g className="fill-bar-trim">
        <g>
          <path className="fill-bar-wordmark" d="M19 59H44V78Q54 67 70 65V88Q43 96 43 131H19Z" />
          <path d="M19 52V35L44 19V52Z" />
        </g>
        <g transform="translate(160) scale(-1 1)">
          <path className="fill-bar-wordmark" d="M19 59H44V78Q54 67 70 65V88Q43 96 43 131H19Z" />
          <path d="M19 52V35L44 19V52Z" />
        </g>
        <path d="M49 131Q51 94 80 94Q109 94 111 131H94Q94 111 80 111Q66 111 66 131Z" />
      </g>
      <path className="fill-bar-star" d="M63 46L74 44L80 13L86 44L97 46L86 50L80 74L74 50Z" />
    </svg>
  );
}

// The bar across the top of every page: the name and the fleet verdict, and
// from `sm` up the sections, with the one the page belongs to marked, and the
// jump box, which a bare `/` focuses. Below `lg` the sections take a row of
// their own. It keeps the plum bar's own ink in either theme. Without a fleet summary (its read failed) the verdict is left out.
// `loadJumpIndex` reads the jump box's names.
export function TopBar({
  fleet,
  loadJumpIndex,
}: {
  fleet: FleetSummary | undefined;
  loadJumpIndex: () => Promise<JumpIndex>;
}) {
  const location = useRouterState({ select: (state) => state.location });
  const active = sectionOf(location.pathname);
  return (
    <header className="bar-ink bar-surface pt-[env(safe-area-inset-top)]">
      <div
        className={cn(
          contentFrame('wide'),
          'flex min-h-[50px] flex-wrap items-center gap-x-3.5 py-2 lg:flex-nowrap',
        )}
      >
        <span className="flex items-center gap-[9px] font-serif text-[21px] font-bold tracking-[-0.025em] text-bar-wordmark">
          <BridgeMark />
          Heimdall
        </span>
        <nav
          aria-label="Main navigation"
          className="order-last -mx-2.5 hidden basis-full gap-0.5 overflow-x-auto pt-1 sm:flex lg:order-none lg:mx-0 lg:basis-auto lg:pt-0"
        >
          {SECTIONS.map(({ key, label }) => (
            <SectionLink current={active === key} key={key} label={label} section={key} />
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3.5">
          {fleet?.verdictShown === true && (
            <FleetVerdict
              counts={fleet.counts}
              scoped={location.pathname.replace(/\/$/u, '') === '/doctor'}
            />
          )}
          <div className="hidden sm:block">
            <JumpBox loadIndex={loadJumpIndex} shortcut />
          </div>
        </div>
      </div>
    </header>
  );
}
