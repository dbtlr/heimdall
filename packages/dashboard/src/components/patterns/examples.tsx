// One working example of each shared pattern, with fictional data. The
// development gallery at /dev/patterns renders them; production builds leave
// this module out.
import { Link } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { useRef, useState } from 'react';

import { ActiveFilters } from './active-filters.tsx';
import { ExclusiveChoice } from './exclusive-choice.tsx';
import { FilterDialog } from './filter-dialog.tsx';
import { StatusLabel } from './status-label.tsx';
import { TopBarPanel } from './top-bar-panel.tsx';
import { viewLink, ViewLinkLabel, ViewLinks } from './view-links.tsx';

const SHOW = [
  { label: 'Everything', value: 'everything' },
  { label: 'Main conversation', value: 'main' },
  { label: 'Requests with tool calls', value: 'tools' },
] as const;

export function ExclusiveChoiceExample() {
  const [show, setShow] = useState<(typeof SHOW)[number]['value']>('everything');
  return (
    <div className="space-y-2">
      <ExclusiveChoice label="Show" onChange={setShow} options={SHOW} value={show} />
      <p className="text-sm text-muted-foreground">Showing {show}.</p>
    </div>
  );
}

// The panel in a strip of the top bar's surface, holding a local choice.
export function TopBarPanelExample() {
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState<(typeof SHOW)[number]['value']>('everything');
  return (
    <div className="bar-ink bar-surface flex justify-end rounded-lg px-2 py-1">
      <TopBarPanel
        current={false}
        icon={<Ellipsis aria-hidden="true" className="size-[22px]" />}
        label="Example panel"
        onOpenChange={setOpen}
        open={open}
      >
        <div className="space-y-2 p-4">
          <ExclusiveChoice label="Show" onChange={setShow} options={SHOW} value={show} />
          <p className="text-sm text-muted-foreground">Showing {show}.</p>
        </div>
      </TopBarPanel>
    </div>
  );
}

const RANGES = ['24h', '7d', '30d'] as const;

export function ViewLinksExample({ range }: { range: string | undefined }) {
  return (
    <ViewLinks label="Range">
      {RANGES.map((option) => (
        <Link
          {...viewLink((range ?? '24h') === option)}
          key={option}
          resetScroll={false}
          search={{ range: option }}
          to="/dev/patterns"
        >
          <ViewLinkLabel>{option.replace(/(\d+)/u, '$1 ')}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

const SYSTEMS = [
  { count: 3, label: 'laptop-1', value: 'laptop-1' },
  { count: 0, label: 'server-1', value: 'server-1' },
  { count: 12, label: 'a-system-with-a-long-name-1', value: 'a-system-with-a-long-name-1' },
];

export function FilterPatternsExample() {
  const filterRef = useRef<HTMLButtonElement>(null);
  const [applied, setApplied] = useState<string[]>([]);
  const [draft, setDraft] = useState<string[]>([]);
  const shown =
    draft.length === 0
      ? 15
      : SYSTEMS.filter((system) => draft.includes(system.value)).reduce(
          (sum, system) => sum + system.count,
          0,
        );
  return (
    <div className="space-y-3">
      <FilterDialog
        filterRef={filterRef}
        activeCount={applied.length}
        groups={[{ choices: SYSTEMS, key: 'system', selected: draft, title: 'System' }]}
        noun={{ one: 'Service', other: 'Services' }}
        onApply={() => setApplied(draft)}
        onClear={() => setDraft([])}
        onGroupChange={(_group, values) => setDraft(values)}
        onOpen={() => setDraft(applied)}
        shown={shown}
        title="Filter Services"
      />
      <ActiveFilters
        filterRef={filterRef}
        onClear={() => setApplied([])}
        pills={applied.map((system) => ({
          key: system,
          label: system,
          remove: () => setApplied(applied.filter((value) => value !== system)),
        }))}
      />
    </div>
  );
}

// Every mark with its word, and a quiet fact beside a colored mark.
export function StatusLabelExample() {
  return (
    <ul className="space-y-1 text-sm">
      <li>
        <StatusLabel mark="alert">Down 2 h</StatusLabel>
      </li>
      <li>
        <StatusLabel mark="warning">Disk 92% full</StatusLabel>
      </li>
      <li>
        <StatusLabel className="text-muted-foreground" mark="note">
          Restarted 04:15
        </StatusLabel>
      </li>
      <li>
        <StatusLabel mark="cleared">Cleared</StatusLabel>
      </li>
      <li>
        <StatusLabel className="text-muted-foreground" mark="unknown">
          Unknown
        </StatusLabel>
      </li>
    </ul>
  );
}
