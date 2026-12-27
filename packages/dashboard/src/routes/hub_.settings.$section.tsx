import { createFileRoute, notFound, useLocation } from '@tanstack/react-router';
import { useEffect } from 'react';

import { HubSettingsContent } from '../components/hub-settings.tsx';
import { settingsSectionLabel, settingsSectionOf } from '../lib/hub-settings.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { unlistedModel } from '../lib/price-items.ts';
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
  head: ({ match, params }: { match: TitledMatch; params: { section: string } }) => {
    const section = settingsSectionOf(params.section);
    return pageHead(match, section && `${settingsSectionLabel(section)} · Hub settings`);
  },
  loader: keepReadings(
    async ({
      deps,
      params: { section },
    }: {
      deps: { model?: string; system?: string };
      params: { section: string };
    }) => {
      const page = await getHubSettings({ data: { ...deps, section } });
      if (page === undefined) {
        // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
        throw notFound();
      }
      return page;
    },
  ),
  // Which row is open changes nothing that is read, but for a model that no row has.
  loaderDeps: ({ search: { item, system } }) => {
    const model = unlistedModel(item);
    return { ...(model !== undefined && { model }), ...(system !== undefined && { system }) };
  },
  validateSearch: settingsSearch,
});

// One section of Hub settings: on its own page on a phone, and beside the
// navigation on desktop.
function HubSettingsSection() {
  const { section } = Route.useParams();
  const { item } = Route.useSearch();
  const hash = useLocation({ select: (location) => location.hash });
  // Arriving with a row's anchor, as the phone's way back does, focuses that
  // row's link, so keyboard focus resumes where it left. The list is there only
  // once no item is open.
  useEffect(() => {
    if (hash !== '' && item === undefined) {
      document.getElementById(hash.replace(/^#/u, ''))?.focus({ preventScroll: false });
    }
  }, [hash, item]);
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <HubSettingsContent
        item={item}
        page={Route.useLoaderData()}
        section={settingsSectionOf(section)}
      />
    </main>
  );
}
