import { Link, createFileRoute, useRouter } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import type { Pin } from '../components/activity-list.tsx';
import { DeliveryFailingLine, FleetBoardView } from '../components/fleet-board.tsx';
import { EmptyFleetScene } from '../components/fleet-scenes.tsx';
import { FleetTiles } from '../components/fleet-tiles.tsx';
import { AgentsCard } from '../components/home-agents.tsx';
import { ChangesCard, JobsCard, MaintenanceCardView } from '../components/home-cards.tsx';
import { HomeVerdictCard } from '../components/home-verdict.tsx';
import { NeedsAttention } from '../components/needs-attention.tsx';
import { UnpairedLink } from '../components/unpaired-link.tsx';
import { pinWithin } from '../lib/activity-moment.ts';
import { fleetSearch } from '../lib/fleet-search.ts';
import { tileOrder } from '../lib/fleet-tile.ts';
import { maintenanceCard } from '../lib/home-maintenance.ts';
import { homeFigures, homeVerdict } from '../lib/home.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { emptyFleet } from '../lib/unpaired.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { DESKTOP_MEDIA, isDesktopWide, landingReads } from '../lib/viewport.ts';
import { getFleetBoard } from '../server/fleet-board-fn.ts';
import type { FleetBoard, FleetView } from '../server/fleet-board-types.ts';
import { getHome } from '../server/home-fn.ts';
import type { Home as HomeData } from '../server/home-types.ts';

type LandingDeps = {
  disks: boolean;
  exceptions: boolean;
  unpaired: boolean;
  view: FleetView;
  zone: string | undefined;
};

// Phone Home below 1024 px, Fleet from there, one snapshot each. The server
// cannot see the width, so it reads both and CSS shows one; the browser reads
// only the one its layout shows.
const readLanding = keepReadings(async ({ deps }: { deps: LandingDeps }) => {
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
            view: deps.view,
          },
        })
      : Promise.resolve(undefined),
  ]);
  return { board, home };
});

export const Route = createFileRoute('/')({
  component: Landing,
  head: titled(),
  // A refresh that fails keeps the readings on screen, which hold only the
  // layout last read. When the window has crossed 1024 px since, the layout
  // it shows now was never read, so the page fails as a first open does.
  loader: async (call: Parameters<typeof readLanding>[0]) => {
    const data = await readLanding(call);
    const reads = landingReads(isDesktopWide());
    if ((reads.home && data.home === undefined) || (reads.board && data.board === undefined)) {
      throw new Error('The dashboard has not read this layout yet.');
    }
    return data;
  },
  loaderDeps: ({ search }) => ({
    disks: search.disks === 'all',
    exceptions: search.exceptions === 'all',
    unpaired: search.unpaired === true,
    view: search.view ?? ('systems' as const),
    zone: search.zone,
  }),
  // See fleetSearch for what each parameter holds.
  validateSearch: (
    search: {
      disks?: unknown;
      exceptions?: unknown;
      pin?: unknown;
      pinOn?: unknown;
      unpaired?: unknown;
      view?: unknown;
      zone?: unknown;
    } & SearchSchemaInput,
  ) => fleetSearch(search),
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
// history under both. The server and hydration render both, and CSS shows
// one; then only the one the window shows stays mounted.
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
  // Once the browser knows its width, the layout it hides leaves the page.
  const shown = landingReads(useDesktopWide());
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <div className="lg:hidden">
        {shown.home && home !== undefined && (
          <Home
            footer={<UnpairedLink count={home.unpairedCount} shown={showUnpaired} />}
            home={home}
            showUnpaired={showUnpaired}
            timeZone={timeZone}
          />
        )}
      </div>
      <div className="hidden lg:block">
        {shown.board && board !== undefined && (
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
  search: {
    disks: 'all' | undefined;
    exceptions: 'all' | undefined;
    pin: number | undefined;
    pinOn: string | undefined;
    view: FleetView | undefined;
  };
  showUnpaired: boolean;
  timeZone: string | undefined;
}) {
  const navigate = Route.useNavigate();
  // Agent work read in another zone than the browser's waits for its own.
  const agents = board.agents?.timeZone === timeZone ? board.agents : undefined;
  // A pin off the six hours, from an old link or a refresh hours later, is none.
  const pin = pinWithin<Pin>(
    search.pin === undefined ? undefined : { at: search.pin, system: search.pinOn },
    { from: board.from, to: board.now },
  );
  const setPin = (next: Pin | undefined) => {
    void navigate({
      replace: true,
      resetScroll: false,
      search: (previous) => ({ ...previous, pin: next?.at, pinOn: next?.system }),
    });
  };
  return (
    <FleetBoardView
      board={{ ...board, agents }}
      expanded={{ disks: search.disks === 'all', exceptions: search.exceptions === 'all' }}
      onPin={setPin}
      pin={pin}
      view={search.view ?? 'systems'}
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
// stacked in that order. With no System paired, the keeper's scene takes the
// page; with paired Systems yet to send a first Report, it replaces the verdict.
// Failing alert delivery stays in a plain line under the scene.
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
  const empty = emptyFleet(home.lanes, home.unpairedCount);
  const unpaired = showUnpaired && (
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
  );
  if (empty !== undefined && empty.kind !== 'waiting') {
    return (
      <>
        <div className="pt-3 sm:pt-3.5">
          <EmptyFleetScene empty={empty} />
        </div>
        <DeliveryFailingLine className="mt-3" glance={home} />
        {unpaired}
        {footer}
      </>
    );
  }
  return (
    <>
      <h1 className="sr-only">Home</h1>
      <div className="flex flex-col gap-3 pt-3 sm:gap-3.5 sm:pt-3.5">
        {empty === undefined ? (
          <HomeVerdictCard
            agents={
              agents === undefined ? undefined : { running: running.length, today: agents.today }
            }
            figures={homeFigures(home)}
            verdict={homeVerdict(home)}
          />
        ) : (
          <>
            <EmptyFleetScene empty={empty} heading="h2" />
            <DeliveryFailingLine glance={home} />
          </>
        )}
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
      {unpaired}
      {footer}
    </>
  );
}
