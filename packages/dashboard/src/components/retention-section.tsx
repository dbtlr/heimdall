import type { HubSettingsRead, RetentionField } from '@heimdall/schema';
import { RETENTION_FIELDS } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { retentionNotices } from '../lib/hub-settings.ts';
import { controlState } from '../lib/operator.ts';
import {
  activeDays,
  daysText,
  retentionAnchor,
  retentionDraftingOf,
  retentionFieldOf,
  useRetentionTask,
  WINDOW_WORDS,
} from '../lib/retention-draft.ts';
import { sizeText } from '../lib/size.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { useOperator } from './operator.tsx';
import { InspectorRow, ListInspector } from './patterns/list-inspector.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import { notApplied } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { CHANGE_RETENTION, RetentionInspector, WindowOrigin } from './retention-inspector.tsx';

function WindowRow({
  field,
  isShowing,
  read,
}: {
  field: RetentionField;
  isShowing: boolean;
  read: HubSettingsRead;
}) {
  const wide = useDesktopWide();
  const canChange = controlState(useOperator().access, CHANGE_RETENTION) !== 'hidden';
  const { retention } = read;
  const { isDrafted } = retentionDraftingOf(retention, field, useRetentionTask(field));
  const { state, problem } = retention.version;
  const isAwaited =
    state === 'pending' &&
    problem === null &&
    retention.stored.some((each) => each.field === field && each.value !== retention[field].value);
  const { item, title } = WINDOW_WORDS[field];
  return (
    <InspectorRow
      draft={isDrafted && canChange ? notApplied(1) : undefined}
      isShowing={isShowing}
      link={(props) => (
        <Link
          {...props}
          aria-current={isShowing ? 'true' : undefined}
          id={retentionAnchor(field)}
          params={{ section: 'retention' }}
          // A phone opens the window as a page, from the top; desktop keeps the list
          // where it was beside the inspector.
          resetScroll={wide !== true}
          search={{ item }}
          to="/hub/settings/$section"
        >
          {title}
        </Link>
      )}
    >
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{daysText(activeDays(retention, field))}</span>
        <WindowOrigin field={field} read={retention} />
      </p>
      {isAwaited && <OutcomeLine outcome={{ kind: 'working', text: 'A change is pending' }} />}
    </InspectorRow>
  );
}

const Group = ({ children }: { children: string }) => (
  <h3 className="border-t px-4 pt-3.5 pb-1.5 text-[13px] font-semibold text-muted-foreground">
    {children}
  </h3>
);

function Fixed({ children, label, value }: { children?: ReactNode; label: string; value: string }) {
  return (
    <div className="border-t px-4 py-2.5">
      <dt className="float-left text-sm font-semibold">{label}</dt>
      <dd className="text-right text-sm tabular-nums">{value}</dd>
      {children !== undefined && (
        <dd className="clear-both pt-0.5 text-[13px] text-muted-foreground">{children}</dd>
      )}
    </div>
  );
}

const fixedDays = ({ value }: { value: number | null }) =>
  value === null ? 'Unknown' : daysText(value);

// How long the Hub keeps history: the two windows that can change, each with an
// inspector, the ones that cannot, and the room it all takes.
export function RetentionSection({
  item,
  page: { reach, read },
}: {
  item: string | undefined;
  page: HubSettingsPage;
}) {
  const chosen = retentionFieldOf(item);
  const shown = chosen ?? RETENTION_FIELDS[0];
  const { retention } = read;
  return (
    <ListInspector
      inspector={<RetentionInspector field={shown} key={shown} reach={reach} read={read} />}
      isOpen={chosen !== undefined}
      list={
        <section
          aria-label="Retention and storage"
          className="overflow-hidden rounded-xl border card-surface"
        >
          <header className="flex items-center px-4 max-lg:hidden lg:min-h-14">
            <h2 className="text-base font-semibold">Retention and storage</h2>
          </header>
          {retentionNotices(retention.version).map(({ key, text }) => (
            <p className="border-t px-4 py-3 text-[13px]" key={key}>
              <StatusLabel mark="warning">{text}</StatusLabel>
            </p>
          ))}
          <ul className="max-lg:[&>li:first-child]:border-t-0">
            {RETENTION_FIELDS.map((field) => (
              <WindowRow field={field} isShowing={field === shown} key={field} read={read} />
            ))}
          </ul>
          <Group>Not adjustable</Group>
          <dl>
            <Fixed label="Job runs" value={fixedDays(retention.jobRunDays)}>
              Each job’s latest 14 always stay
            </Fixed>
            <Fixed label="Ended Service stops" value={fixedDays(retention.serviceStopDays)} />
          </dl>
          <Group>Storage</Group>
          <dl>
            <Fixed label="Database" value={sizeText(retention.databaseBytes)}>
              Transcript archive {sizeText(retention.transcriptBytes)} of it
            </Fixed>
          </dl>
        </section>
      }
    />
  );
}
