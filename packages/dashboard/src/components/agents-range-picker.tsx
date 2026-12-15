import { Link } from '@tanstack/react-router';

import { AGENTS_RANGES } from '../server/agents-overview-types.ts';
import type { AgentsRange } from '../server/agents-overview-types.ts';
import { viewLink, ViewLinkLabel, ViewLinks } from './patterns/view-links.tsx';

const labels: Record<AgentsRange, string> = { '30d': '30 days', '7d': '7 days', today: 'Today' };

export function AgentsRangePicker({ current }: { current: AgentsRange }) {
  return (
    <ViewLinks label="Agents period">
      {AGENTS_RANGES.map((range) => (
        <Link
          {...viewLink(range === current)}
          key={range}
          resetScroll={false}
          search={(previous) => ({ ...previous, page: undefined, pick: undefined, range })}
          to="."
        >
          <ViewLinkLabel>{labels[range]}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}
