import { createFileRoute, notFound } from '@tanstack/react-router';

import { HubSettingsContent } from '../components/hub-settings.tsx';
import { settingsSectionOf } from '../lib/hub-settings.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { getHubSettings } from '../server/hub-settings-fn.ts';
import { settingsSearch } from '../server/hub-settings-search.ts';

export const Route = createFileRoute('/hub_/settings/$section')({
  beforeLoad: ({ params }) => {
    if (settingsSectionOf(params.section) === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
  },
  component: HubSettingsSection,
  loader: keepReadings(async ({ deps }: { deps: ReturnType<typeof settingsSearch> }) => {
    const page = await getHubSettings({ data: deps });
    if (page === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
    return page;
  }),
  loaderDeps: ({ search }) => search,
  validateSearch: settingsSearch,
});

// One section of Hub settings: on its own page on a phone, and scrolled to
// beside the others on desktop.
function HubSettingsSection() {
  const { section } = Route.useParams();
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <HubSettingsContent page={Route.useLoaderData()} section={settingsSectionOf(section)} />
    </main>
  );
}
