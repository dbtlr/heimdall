import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight, Ellipsis } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { Access } from '../lib/operator.ts';
import { isMorePage } from '../lib/sections.ts';
import { cn } from '../lib/utils.ts';
import { AppearanceSetting } from './appearance.tsx';
import { useOperator } from './operator.tsx';
import { TopBarPanel } from './patterns/top-bar-panel.tsx';
import { DashboardVersion } from './update-notice.tsx';

const ROW = 'flex min-h-13 items-center justify-between gap-3 px-4 py-2';

// One row of More that leads to a page: its name, a short line on what it
// holds, and a chevron.
export function MoreLink({
  children,
  label,
  onNavigate,
  to,
}: {
  children?: ReactNode;
  label: string;
  onNavigate?: (() => void) | undefined;
  to: '/access' | '/collectors' | '/doctor' | '/hub' | '/hub/settings' | '/jobs' | '/maintenance';
}) {
  return (
    <Link
      // Doctor and Collectors keep a view in the address; the page is still
      // current. Hub settings and Access are current on each address under
      // theirs; Hub status only on /hub itself.
      activeOptions={{ exact: to === '/hub', includeSearch: false }}
      className={cn(ROW, 'hover:text-link aria-[current=page]:bg-secondary')}
      onClick={onNavigate}
      to={to}
    >
      <span className="font-semibold">{label}</span>
      <span className="flex items-center gap-1 text-right text-sm text-muted-foreground">
        {children}
        <ChevronRight aria-hidden="true" className="size-4 flex-none" />
      </span>
    </Link>
  );
}

// What this browser may do, in one line of the same height whatever the Hub
// answers. `revoked` was approved once.
const mayChange = (access: Access): string => {
  switch (access.kind) {
    case 'approved': {
      return 'Allowed on this device';
    }
    case 'asking': {
      return 'Asking the Hub…';
    }
    case 'unreachable': {
      return 'Can’t reach the Hub right now';
    }
    case 'unsupported': {
      return 'Needs a newer Hub';
    }
    default: {
      return access.revoked ? 'No longer approved: read only' : 'Read only on this device';
    }
  }
};

// Whether this browser can change what the Hub holds. Only one that cannot is
// offered Approve.
function ChangesRow({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const { access } = useOperator();
  const text = (
    <span className="flex flex-col">
      <span className="font-semibold">Changes</span>
      <span className="text-sm text-muted-foreground">{mayChange(access)}</span>
    </span>
  );
  return access.kind === 'reader' ? (
    <Link className={cn(ROW, 'hover:text-link')} onClick={onNavigate} to="/access/approve">
      {text}
      <span className="flex items-center gap-1 text-sm text-link">
        Approve
        <ChevronRight aria-hidden="true" className="size-4 flex-none" />
      </span>
    </Link>
  ) : (
    <div className={ROW}>{text}</div>
  );
}

// What this browser holds: its appearance, the dashboard build it runs with a
// way to load a newer one, and whether it can make changes. `onReload` stands
// in for the page's reload.
export function DeviceRows({
  onNavigate,
  onReload,
}: {
  onNavigate?: (() => void) | undefined;
  onReload?: () => void;
}) {
  return (
    <ul className="divide-y">
      <li>
        <AppearanceSetting />
      </li>
      <li>
        <DashboardVersion {...(onReload === undefined ? {} : { onReload })} />
      </li>
      <li>
        <ChangesRow onNavigate={onNavigate} />
      </li>
    </ul>
  );
}

// The Hub's own pages, one step from More at every width.
export function MonitoringLinks({
  hubVersion,
  onNavigate,
}: {
  hubVersion: string | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <ul className="divide-y">
      <li>
        <MoreLink label="Hub status" onNavigate={onNavigate} to="/hub">
          {hubVersion === undefined ? 'Hub version unknown' : `Hub v${hubVersion}`}
        </MoreLink>
      </li>
      <li>
        <MoreLink label="Hub settings" onNavigate={onNavigate} to="/hub/settings">
          What the Hub applied
        </MoreLink>
      </li>
      <li>
        <MoreLink label="Access" onNavigate={onNavigate} to="/access">
          Devices and clients
        </MoreLink>
      </li>
      <li>
        <MoreLink label="Collectors" onNavigate={onNavigate} to="/collectors">
          Pairings, Reports, and Pairing codes
        </MoreLink>
      </li>
      <li>
        <MoreLink label="Doctor" onNavigate={onNavigate} to="/doctor">
          Hub capacity and history
        </MoreLink>
      </li>
    </ul>
  );
}

const GROUP_HEADING = 'px-4 pt-3 pb-1 text-[13px] font-semibold text-muted-foreground';

// More from 1024 px: an icon-only trigger at the end of the top bar that
// opens this device's settings and the Hub's pages beside it. Following a
// link closes it; Escape, a press outside or focus leaving close it too, and
// focus returns to the trigger.
export function DesktopMore({ hubVersion }: { hubVersion: string | undefined }) {
  const [open, setOpen] = useState(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const close = () => {
    setOpen(false);
  };
  return (
    <TopBarPanel
      className="hidden lg:flex"
      current={isMorePage(pathname)}
      icon={<Ellipsis aria-hidden="true" className="size-[22px]" />}
      label="More"
      onOpenChange={setOpen}
      open={open}
    >
      <section aria-labelledby="more-device">
        <h2 className={GROUP_HEADING} id="more-device">
          This device
        </h2>
        <DeviceRows onNavigate={close} />
      </section>
      <section aria-labelledby="more-monitoring" className="border-t">
        <h2 className={GROUP_HEADING} id="more-monitoring">
          Monitoring
        </h2>
        <MonitoringLinks hubVersion={hubVersion} onNavigate={close} />
      </section>
    </TopBarPanel>
  );
}
