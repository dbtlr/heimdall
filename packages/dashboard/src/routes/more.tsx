import { createFileRoute, Link, useLoaderData } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { JumpBox } from '../components/jump-box.tsx';
import { DashboardVersion } from '../components/update-notice.tsx';
import { contentFrame } from '../lib/layout.ts';
import { getJumpIndex } from '../server/jump-index-fn.ts';

export const Route = createFileRoute('/more')({ component: More });

const ROW = 'flex min-h-13 items-center justify-between gap-3 px-4 py-2';

function RowLink({ children, label }: { children?: ReactNode; label: string }) {
  return (
    <>
      <span className="font-semibold">{label}</span>
      <span className="flex items-center gap-1 text-sm text-muted-foreground">
        {children}
        <ChevronRight aria-hidden="true" className="size-4" />
      </span>
    </>
  );
}

// More, the bottom bar's last tab below 1024 px: the sections the bar has no
// room for, the jump box, the Hub's status, and the dashboard's version with a
// way to load a newer one. Every System is on Home.
function More() {
  const { hubVersion } = useLoaderData({ from: '__root__' });
  return (
    <main className={`${contentFrame('narrow')} pb-8`}>
      <h1 className="pt-5 pb-4 text-2xl font-semibold sm:pt-6">More</h1>
      <ul className="divide-y rounded-xl border card-surface">
        <li>
          <Link className={ROW} to="/jobs">
            <RowLink label="Jobs">Runs, failures, and when each is next due</RowLink>
          </Link>
        </li>
        <li>
          <Link className={ROW} to="/maintenance">
            <RowLink label="Maintenance">Packages, reboots, and Service updates</RowLink>
          </Link>
        </li>
        <li className="flex flex-col gap-2 px-4 py-3">
          <span className="font-semibold">Jump to</span>
          <JumpBox loadIndex={() => getJumpIndex()} wide />
        </li>
        <li>
          <Link className={ROW} to="/hub">
            <RowLink label="Hub status">
              {hubVersion === undefined ? 'Hub version unknown' : `Hub v${hubVersion}`}
            </RowLink>
          </Link>
        </li>
        <li>
          <Link className={ROW} to="/doctor">
            <RowLink label="Doctor">Hub capacity and history</RowLink>
          </Link>
        </li>
        <li>
          <DashboardVersion />
        </li>
      </ul>
    </main>
  );
}
