import { Link, createFileRoute, useRouter } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import { FleetBoardView } from '../components/fleet-board.tsx';
import { FleetTiles } from '../components/fleet-tiles.tsx';
import { AgentsCard } from '../components/home-agents.tsx';
import { ChangesCard, JobsCard, MaintenanceCardView } from '../components/home-cards.tsx';
import { HomeVerdictCard } from '../components/home-verdict.tsx';
import { NeedsAttention } from '../components/needs-attention.tsx';
import { UnpairedLink } from '../components/unpaired-link.tsx';
import { validZone } from '../lib/agents-search.ts';
import { tileOrder } from '../lib/fleet-tile.ts';
import { maintenanceCard } from '../lib/home-maintenance.ts';
import { homeFigures, homeVerdict } from '../lib/home.ts';
import { contentFrame } from '../lib/layout.ts';
import { unpairedFromSearch } from '../lib/unpaired.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { DESKTOP_MEDIA, isDesktopWide, landingReads } from '../lib/viewport.ts';
import { getFleetBoard } from '../server/fleet-board-fn.ts';
import type { FleetBoard } from '../server/fleet-board-types.ts';
import { getHome } from '../server/home-fn.ts';
import type { Home as HomeData } from '../server/home-types.ts';

type LandingDeps = {
  disks: boolean;
  exceptions: boolean;
  unpaired: boolean;
  zone: string | undefined;
};

const all = (value: unknown) => (value === 'all' ? ('all' as const) : undefined);

export const Route = createFileRoute('/')({
  component: Landing,
  // Phone Home below 1024 px, Fleet from there, one snapshot each. The server
  // cannot see the width, so it reads both and CSS shows one; the browser
  // reads only the one its layout shows.
  loader: async ({ deps }: { deps: LandingDeps }) => {
    const reads = landingReads(isDesktopWide());
    const [home, board] = await Promise.all([
      reads.home
        ? getHome({ data: { timeZone: deps.zone, unpaired: deps.unpaired } })
        : Promise.resolve(undefined),
      reads.board
        ? getFleetBoard({
            data: {
              all: { disks: deps.disks, exceptions: deps.exceptions },
              timeZone: deps.zone,
              unpaired: deps.unpaired,
            },
          })
        : Promise.resolve(undefined),
    ]);
    return { board, home };
  },
  loaderDeps: ({ search }) => ({
    disks: search.disks === 'all',
    exceptions: search.exceptions === 'all',
    unpaired: search.unpaired === true,
    zone: search.zone,
  }),
  // `unpaired` is true or absent. `zone` is the viewer's time zone, which the
  // page adds once the browser tells it, as the Agents page does; agent work
  // is counted in it. `exceptions` and `disks` are `all` when Fleet lists that
  // list whole. The page has no range, so an older link that names one opens
  // it as it is.
  validateSearch: (
    search: {
      disks?: unknown;
      exceptions?: unknown;
      unpaired?: unknown;
      zone?: unknown;
    } & SearchSchemaInput,
  ) => ({
    disks: all(search.disks),
    exceptions: all(search.exceptions),
    unpaired: unpairedFromSearch(search) || undefined,
    zone: validZone(search.zone),
  }),
});

// Reads the page again when the window crosses 1024 px, so the layout it
// switches to has its own read.
const useReadOnLayoutChange = () => {
  const router = useRouter();
  useEffect(() => {
    const desktop = globalThis.matchMedia(DESKTOP_MEDIA);
    const read = () => {
      void router.invalidate({ filter: (match) => match.routeId === '/' });
    };
    desktop.addEventListener('change', read);
    return () => {
      desktop.removeEventListener('change', read);
    };
  }, [router]);
};

// The landing page: the phone Home briefing below 1024 px and the Fleet board
// from there, each from its own read, with the way to the unpaired Systems'
// history under both.
function Landing() {
  const { board, home } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const timeZone = useTimeZone();
  useReadOnLayoutChange();
  useEffect(() => {
    if (timeZone !== undefined && search.zone !== timeZone) {
      void navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => ({ ...previous, zone: timeZone }),
      });
    }
  }, [navigate, search.zone, timeZone]);
  const showUnpaired = search.unpaired === true;
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <div className="lg:hidden">
        {home !== undefined && (
          <Home
            footer={<UnpairedLink count={home.unpairedCount} shown={showUnpaired} />}
            home={home}
            showUnpaired={showUnpaired}
            timeZone={timeZone}
          />
        )}
      </div>
      <div className="hidden lg:block">
        {board !== undefined && (
          <Board board={board} search={search} showUnpaired={showUnpaired} timeZone={timeZone} />
        )}
      </div>
    </main>
  );
}

function Board({
  board,
  search,
  showUnpaired,
  timeZone,
}: {
  board: FleetBoard;
  search: { disks: 'all' | undefined; exceptions: 'all' | undefined };
  showUnpaired: boolean;
  timeZone: string | undefined;
}) {
  // Agent work read in another zone than the browser's waits for its own.
  const agents = board.agents?.timeZone === timeZone ? board.agents : undefined;
  return (
    <FleetBoardView
      board={{ ...board, agents }}
      expanded={{ disks: search.disks === 'all', exceptions: search.exceptions === 'all' }}
      footer={
        <div className="mt-4">
          <UnpairedLink count={board.unpairedCount} shown={showUnpaired} />
        </div>
      }
      showUnpaired={showUnpaired}
    />
  );
}

// Home, the briefing below 1024 px: the verdict, what needs attention, agent
// work, a tile per paired System, then the maintenance that can wait, what
// changed, and the jobs, and the ways on to Activity and the unpaired Systems,
// stacked in that order.
function Home({
  footer,
  home,
  showUnpaired,
  timeZone,
}: {
  footer: ReactNode;
  home: HomeData;
  showUnpaired: boolean;
  timeZone: string | undefined;
}) {
  const { now } = home;
  // Agent work read in another zone than the browser's waits for its own.
  const agents = home.agents?.timeZone === timeZone ? home.agents : undefined;
  const running = agents?.running ?? [];
  const tiles = tileOrder(home.lanes, home.attention, now);
  return (
    <>
      <h1 className="sr-only">Home</h1>
      <div className="flex flex-col gap-3 pt-3 sm:gap-3.5 sm:pt-3.5">
        <HomeVerdictCard
          agents={
            agents === undefined ? undefined : { running: running.length, today: agents.today }
          }
          figures={homeFigures(home)}
          verdict={homeVerdict(home)}
        />
        <NeedsAttention
          attention={home.attention}
          lastCleared={home.lastCleared}
          lead={home.lead}
          now={now}
        />
        <AgentsCard agents={agents} now={now} />
        <section aria-label="Systems">
          <FleetTiles from={home.from} now={now} running={running} tiles={tiles} />
        </section>
        <div className="grid items-start gap-3 sm:gap-3.5">
          <MaintenanceCardView
            card={maintenanceCard(
              {
                attention: home.attention,
                packages: home.maintenance.packages,
                updates: home.maintenance.updates,
              },
              now,
            )}
          />
          <ChangesCard changes={home.changes} now={now} />
          <JobsCard jobs={home.jobs} now={now} />
        </div>
      </div>
      <Link
        className="mt-2 inline-flex min-h-11 items-center text-base text-primary underline underline-offset-4"
        to="/activity"
      >
        Activity on one time axis →
      </Link>
      {showUnpaired && (
        <section className="mt-4">
          <h2 className="mb-3 text-base font-semibold">Unpaired, history kept</h2>
          {home.unpairedLanes.length === 0 ? (
            <p>No System is unpaired.</p>
          ) : (
            <FleetTiles
              from={home.from}
              now={now}
              running={running}
              tiles={tileOrder(home.unpairedLanes, home.attention, now)}
            />
          )}
        </section>
      )}
      {footer}
    </>
  );
}
