import { createFileRoute, notFound } from '@tanstack/react-router';

import { HubSettingsContent } from '../components/hub-settings.tsx';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { getHubSettings } from '../server/hub-settings-fn.ts';
import { settingsSearch } from '../server/hub-settings-search.ts';

export const Route = createFileRoute('/hub_/settings/')({
  component: HubSettings,
  head: titled('Hub settings'),
  loader: keepReadings(async ({ deps }: { deps: { system?: string } }) => {
    const page = await getHubSettings({ data: deps });
    if (page === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
    return page;
  }),
  // Which row is open changes nothing that is read.
  loaderDeps: ({ search: { system } }) => (system === undefined ? {} : { system }),
  validateSearch: settingsSearch,
});

// Hub settings with no section chosen: the first section on desktop, the list of
// sections on a phone.
function HubSettings() {
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <HubSettingsContent page={Route.useLoaderData()} section={undefined} />
    </main>
  );
}
