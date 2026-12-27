import { Link } from '@tanstack/react-router';

import { MAINTENANCE_RETURN } from '../lib/activity-return.ts';
import { isSecurityUpdate } from '../lib/condition-detail.ts';
import {
  ago,
  checkSentence,
  managersWithSeveralInstallations,
  maintenanceSummary,
  nothingPending,
  packageKey,
  pendingCheckNote,
  splitPackages,
  upstreamName,
} from '../lib/maintenance.ts';
import { cn } from '../lib/utils.ts';
import type {
  Maintenance,
  MaintenancePackage,
  MaintenanceServiceUpdate,
  MaintenanceSystem,
} from '../server/maintenance-types.ts';
import { ServiceVersion } from './service-version.tsx';

// A fact that can wait, such as a security update or a pending reboot, in
// neutral ink: the Hub owns its urgency, and an open Condition for it shows its
// level with the other actionable Conditions on Fleet and the System.
const FACT = 'flex-none rounded-full border px-2 py-0.5 text-xs whitespace-nowrap';

const HEADING = 'text-[13px] font-semibold text-muted-foreground';

// A package: its name, its installation when the System's packages of its
// manager are pending in more than one, its installed version and the update
// as literals, and for a security update a fact saying how long the Hub has
// held it as one.
function PackageRow({
  now,
  pkg,
  showInstallation,
}: {
  now: number;
  pkg: MaintenancePackage;
  showInstallation: boolean;
}) {
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t py-1.5 first:border-t-0">
      <span className="min-w-0 break-all" title={pkg.name}>
        {pkg.label}
        {pkg.cask && <span className="ml-1.5 text-xs text-muted-foreground">cask</span>}
        {showInstallation && (
          <span className="ml-1.5 text-xs text-muted-foreground">{pkg.installation}</span>
        )}
      </span>
      <ServiceVersion service={{ update: pkg.available ?? undefined, version: pkg.installed }} />
      {isSecurityUpdate(pkg) && (
        <span className={cn(FACT, 'ml-auto')}>
          Security update
          {pkg.securitySince !== null && (
            <span className="text-muted-foreground">{` since ${ago(pkg.securitySince, now)} ago`}</span>
          )}
        </span>
      )}
    </li>
  );
}

// A System's packages, security first: the first few, and the rest behind a
// "+N more" expander.
function Packages({ now, packages }: { now: number; packages: readonly MaintenancePackage[] }) {
  const { more, shown } = splitPackages(packages);
  const security = packages.filter(isSecurityUpdate).length;
  const several = managersWithSeveralInstallations(packages);
  return (
    <div className="mt-3">
      <h3 className={HEADING}>
        {`Packages ${String(packages.length)}${security === 0 ? '' : ` · ${String(security)} security`}`}
      </h3>
      <ul className="mt-1 text-[13.5px]">
        {shown.map((pkg) => (
          <PackageRow
            key={packageKey(pkg)}
            now={now}
            pkg={pkg}
            showInstallation={several.has(pkg.manager)}
          />
        ))}
      </ul>
      {more.length > 0 && (
        <details className="group">
          <summary className="min-h-9 cursor-pointer py-1.5 text-xs text-link hover:underline">
            {`+${String(more.length)} more`}
          </summary>
          <ul className="text-[13.5px]">
            {more.map((pkg) => (
              <PackageRow
                key={packageKey(pkg)}
                now={now}
                pkg={pkg}
                showInstallation={several.has(pkg.manager)}
              />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// A Service with a newer version: its name, linking to its page on `system`,
// its versions as literals, when its upstream's releases found the update,
// which upstream, and a fact when its package is a security update.
function ServiceUpdateRow({
  now,
  system,
  update,
}: {
  now: number;
  system: string;
  update: MaintenanceServiceUpdate;
}) {
  const found = [
    update.since === undefined ? undefined : `found ${ago(update.since, now)} ago`,
    upstreamName(update.upstream),
  ].filter((part) => part !== undefined);
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t py-1.5 first:border-t-0">
      <Link
        className="min-w-0 break-all text-link hover:underline"
        params={{ name: system, service: update.name }}
        search={MAINTENANCE_RETURN}
        to="/systems/$name/services/$service"
      >
        {update.name}
      </Link>
      <ServiceVersion service={{ update: update.available, version: update.installed }} />
      {found.length > 0 && (
        <span className="ml-auto text-xs text-muted-foreground">{found.join(' · ')}</span>
      )}
      {update.security && (
        <span className={cn(FACT, found.length === 0 && 'ml-auto')}>Security update</span>
      )}
    </li>
  );
}

// One System's card: the System and its package managers with a pending
// reboot and how long it has been required, its packages, and its Services
// with an update. A System with none of them is a short card saying when it
// was last checked, or why its checks cannot show it is up to date. A card
// that lists something under a check that is not current says why the list may
// be out of date. All of it can wait, so nothing here is tinted as a problem.
function SystemCard({ now, system }: { now: number; system: MaintenanceSystem }) {
  const id = `maintenance-${system.system}`;
  const checkNote = nothingPending(system)
    ? checkSentence(system.check, now)
    : pendingCheckNote(system.check, now);
  return (
    <section aria-labelledby={id} className="min-w-0 card-surface rounded-xl border px-4 py-3.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="min-w-0 text-base font-semibold wrap-anywhere" id={id}>
          <Link
            className="text-link hover:underline"
            params={{ name: system.system }}
            to="/systems/$name"
          >
            {system.system}
          </Link>
        </h2>
        <span className="text-xs text-muted-foreground">{system.managers.join(' · ')}</span>
        {system.rebootSince !== undefined && (
          <span className={cn(FACT, 'ml-auto')}>
            {`Reboot pending for ${ago(system.rebootSince, now)}`}
          </span>
        )}
      </div>
      {checkNote !== undefined && (
        <p className="mt-3 text-[13.5px] break-words text-muted-foreground">{checkNote}</p>
      )}
      {system.packages.length > 0 && <Packages now={now} packages={system.packages} />}
      {system.updates.length > 0 && (
        <div className="mt-3">
          <h3 className={HEADING}>Service updates</h3>
          <ul className="mt-1 text-[13.5px]">
            {system.updates.map((update) => (
              <ServiceUpdateRow
                key={update.name}
                now={now}
                system={system.system}
                update={update}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// The Maintenance page's body: a sentence counting what can wait, then a card
// per System in the order given, two across on a wide screen and stacked on a
// phone.
export function MaintenanceCards({ maintenance }: { maintenance: Maintenance }) {
  const { now, systems } = maintenance;
  return (
    <>
      <p className="pb-4 text-sm text-muted-foreground">{maintenanceSummary(systems)}</p>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        {systems.map((system) => (
          <SystemCard key={system.system} now={now} system={system} />
        ))}
      </div>
    </>
  );
}
