import { Link } from '@tanstack/react-router';

import { TABS } from '../lib/session-search.ts';
import type { Tab } from '../lib/session-search.ts';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

const TAB_NAMES: Record<Tab, string> = { cost: 'Cost', timeline: 'Timeline', trace: 'Trace' };

// The Session page's views, in the compact choice look the other shareable
// views use. The open one is in the URL, and the selected request, the
// period and the Trace's narrowing carry across them.
export function SessionTabs({ current }: { current: Tab }) {
  return (
    <ViewLinks className="mt-3 mb-2 -ml-0.5 border-b" label="Session views">
      {TABS.map((tab) => (
        <Link
          {...viewLink(tab === current)}
          from="/systems/$name/sessions/$harness/$source/$sessionId"
          key={tab}
          search={(previous) => ({ ...previous, tab })}
          to="."
        >
          <ViewLinkLabel>{TAB_NAMES[tab]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}
