import { createFileRoute } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';
import { useRef } from 'react';

import { ActivityAxis } from '../components/activity-axis.tsx';
import {
  ActiveActivityFilters,
  ActivityRangePicker,
  KindChips,
  SystemSelect,
} from '../components/activity-filters.tsx';
import { ActivityList } from '../components/activity-list.tsx';
import type { Pin } from '../components/activity-list.tsx';
import { PinnedMomentCard, useMomentRead } from '../components/pinned-moment.tsx';
import { pinWithin } from '../lib/activity-moment.ts';
import { activityCounts, activitySearch, filterActivity, groupActivity } from '../lib/activity.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { getActivity } from '../server/activity-fn.ts';
import type { ActivityRange } from '../server/activity-types.ts';

export const Route = createFileRoute('/activity')({
  component: ActivityPage,
  head: titled('Activity'),
  // Annotated, because Router infers `deps` only from a `loaderDeps` written first, which key order forbids.
  loader: keepReadings(({ deps }: { deps: { range: ActivityRange } }) =>
    getActivity({ data: deps }),
  ),
  loaderDeps: ({ search }) => ({ range: search.range }),
  validateSearch: (
    search: {
      kind?: unknown;
      pin?: unknown;
      pinOn?: unknown;
      range?: unknown;
      system?: unknown;
    } & SearchSchemaInput,
  ) => activitySearch(search),
});

function ActivityPage() {
  const filterRef = useRef<HTMLSelectElement>(null);
  const { bucketMs, events, from, lanes, now, range, systems, unpaired } = Route.useLoaderData();
  const view = Route.useSearch();
  const { kind, pin: pinAt, pinOn, system } = view;
  const navigate = Route.useNavigate();
  const setFilters = (next: { kind?: typeof kind; system?: string | undefined }) => {
    void navigate({ resetScroll: false, search: (previous) => ({ ...previous, ...next }) });
  };
  const filters = { kind, system };
  const shown = filterActivity(events, filters);
  const lines = groupActivity(shown);
  const counts = activityCounts(events, filters);
  const unpairedSystems = new Set(unpaired);
  // A pin off the range's axis, from an old link or a longer range, is none.
  const pin = pinWithin<Pin>(pinAt === undefined ? undefined : { at: pinAt, system: pinOn }, {
    from,
    to: now,
  });
  const setPin = (next: Pin | undefined) => {
    void navigate({
      replace: true,
      resetScroll: false,
      search: (previous) => ({ ...previous, pin: next?.at, pinOn: next?.system }),
    });
  };
  const read = useMomentRead(pin);
  // The axis keeps a lane for each System the filter leaves, and a mark for
  // each change it leaves, of every kind the list shows.
  const shownLanes = lanes.filter((lane) => system === undefined || lane.system === system);
  return (
    <main className={`${contentFrame('wide')} py-5`}>
      <header>
        <h1 className="text-2xl font-semibold">Activity</h1>
        <p className="mt-1 text-base text-muted-foreground">
          What changed across the fleet on one time axis, then newest first. Changes on one System
          within 2 minutes share a line.
        </p>
      </header>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <KindChips counts={counts} current={kind} />
        <SystemSelect
          filterRef={filterRef}
          counts={counts.system}
          current={system}
          onChange={(next) => {
            setFilters({ system: next });
          }}
          systems={systems}
          unpaired={unpairedSystems}
        />
        <div className="sm:ml-auto">
          <ActivityRangePicker current={range} />
        </div>
      </div>
      <div className="mt-3 empty:hidden">
        <ActiveActivityFilters
          filterRef={filterRef}
          kind={kind}
          onChange={setFilters}
          system={system}
        />
      </div>
      {shownLanes.length > 0 && (
        <section
          aria-label="Shared time axis"
          className="card-surface mt-4 rounded-xl border px-4 py-3"
        >
          <ActivityAxis
            bucketMs={bucketMs}
            lanes={shownLanes}
            lines={lines}
            onPin={setPin}
            pin={pin}
            range={range}
            window={{ from, to: now }}
          />
        </section>
      )}
      <PinnedMomentCard
        events={shown}
        now={now}
        onClear={() => {
          setPin(undefined);
        }}
        pin={pin}
        read={read}
      />
      <section aria-label="Changes" className="card-surface mt-3 rounded-xl border px-4 py-4">
        {lines.length === 0 ? (
          <p aria-live="polite" className="text-muted-foreground">
            {events.length === 0
              ? 'Nothing changed in this range.'
              : 'No change matches these filters.'}
          </p>
        ) : (
          <ActivityList
            lines={lines}
            now={now}
            onPick={(line) => {
              setPin({ at: line.at, system: line.system });
            }}
            pinned={pin}
            unpaired={unpairedSystems}
            view={view}
          />
        )}
      </section>
    </main>
  );
}
