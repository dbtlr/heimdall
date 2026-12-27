import { createFileRoute, useLoaderData } from '@tanstack/react-router';

import { JumpBox } from '../components/jump-box.tsx';
import { DeviceRows, MonitoringLinks, MoreLink } from '../components/more-menu.tsx';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { getJumpIndex } from '../server/jump-index-fn.ts';

export const Route = createFileRoute('/more')({
  component: More,
  head: titled('More'),
});

const CARD = 'rounded-xl border card-surface';
const HEADING = 'pt-6 pb-2 text-base font-semibold';

// More, the bottom bar's last tab below 1024 px: the sections the bar has no
// room for and the jump box, then this device's appearance and the
// dashboard's version with a way to load a newer one, and whether this browser
// can make changes, then the Monitoring group: Hub status, Hub settings,
// Access, Collectors and Doctor. Every System is on
// Home. From 1024 px the top bar's More holds the last two groups.
function More() {
  const { hubVersion } = useLoaderData({ from: '__root__' });
  return (
    <main className={`${contentFrame('narrow')} pb-8`}>
      <h1 className="pt-5 pb-4 text-2xl font-semibold sm:pt-6">More</h1>
      <ul className={`divide-y ${CARD}`}>
        <li>
          <MoreLink label="Jobs" to="/jobs">
            Runs, failures, and when each is next due
          </MoreLink>
        </li>
        <li>
          <MoreLink label="Maintenance" to="/maintenance">
            Packages, reboots, and Service updates
          </MoreLink>
        </li>
        <li className="flex flex-col gap-2 px-4 py-3">
          <span className="font-semibold">Jump to</span>
          <JumpBox loadIndex={() => getJumpIndex()} wide />
        </li>
      </ul>
      <section aria-labelledby="more-page-device">
        <h2 className={HEADING} id="more-page-device">
          This device
        </h2>
        <div className={CARD}>
          <DeviceRows />
        </div>
      </section>
      <section aria-labelledby="more-page-monitoring">
        <h2 className={HEADING} id="more-page-monitoring">
          Monitoring
        </h2>
        <div className={CARD}>
          <MonitoringLinks hubVersion={hubVersion} />
        </div>
      </section>
    </main>
  );
}
