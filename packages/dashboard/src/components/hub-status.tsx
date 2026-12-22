import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { settingsSectionLabel } from '../lib/hub-settings.ts';
import type { Phrase } from '../lib/phrase.ts';
import { cn } from '../lib/utils.ts';
import type {
  HubCheck,
  HubCheckState,
  HubLink,
  HubStatus,
  HubTable,
} from '../server/hub-status-types.ts';
import { PhraseText } from './date-time.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import type { StatusMark } from './patterns/status-label.tsx';

// Each part's state as the shared mark and a word: current on fresh evidence,
// needs a look for the Hub's own warning, unknown before a part reports.
const STATE: Record<HubCheckState, { mark: StatusMark; word: string }> = {
  ok: { mark: 'up', word: 'Current' },
  unknown: { mark: 'unknown', word: 'Unknown' },
  warning: { mark: 'warning', word: 'Needs a look' },
};

// "A", "A and B", or "A, B, and C".
const listText = (items: string[]) =>
  items.length < 3
    ? items.join(' and ')
    : `${items.slice(0, -1).join(', ')}, and ${items.at(-1) ?? ''}`;

const UPGRADE = 'Upgrade the Hub to record its version, delivery configuration, and timer passes.';

// The page's verdict and the sentence under it. A Hub that has recorded
// nothing for too long says so once, instead of every part it leaves behind
// warning on its own. A Hub
// older than its status table is asked to upgrade whatever else the page says.
export const hubVerdict = (
  status: HubStatus,
): { mark: StatusMark; verdict: string; summary: Phrase } => {
  const upgrade = status.runtime === 'missing' ? [` ${UPGRADE}`] : [];
  if (status.down !== undefined) {
    return { mark: 'warning', summary: [...status.down, ...upgrade], verdict: 'Hub silent' };
  }
  const warnings = status.checks.filter((c) => c.state === 'warning').map((c) => c.part);
  const unknown = status.checks.some((c) => c.state === 'unknown');
  if (warnings.length > 0) {
    const one = warnings.length === 1;
    return {
      mark: 'warning',
      summary: [
        `${listText(warnings)} ${one ? 'needs' : 'need'} attention.${unknown ? '' : ' Everything else is current.'}`,
        ...upgrade,
      ],
      verdict: `${String(warnings.length)} ${one ? 'needs' : 'need'} a look`,
    };
  }
  if (status.runtime === 'missing') {
    return { mark: 'unknown', summary: [UPGRADE], verdict: 'Some status unknown' };
  }
  if (status.runtime === 'empty') {
    return {
      mark: 'unknown',
      summary: ['The Hub records its version and timer passes once it is listening.'],
      verdict: 'Some status unknown',
    };
  }
  if (unknown) {
    return {
      mark: 'unknown',
      summary: ['Some parts have not reported yet.'],
      verdict: 'Some status unknown',
    };
  }
  return { mark: 'up', summary: ['Every part of the Hub is current.'], verdict: 'All well' };
};

// The page holding the whole of what a row or table sums up.
function HubPageLink({ link }: { link: HubLink }) {
  return (
    <Link
      className="inline-flex min-h-11 items-center text-sm text-link hover:underline"
      to={link.to}
    >
      {link.label}
    </Link>
  );
}

// One part of the Hub: its name, its state in words beside the shared mark,
// and what its evidence says.
function Check({ check }: { check: HubCheck }) {
  const { mark, word } = STATE[check.state];
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[12rem_1fr]">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 sm:flex-col">
        <span className="font-semibold">{check.part}</span>
        <span className="text-[13px]">
          <StatusLabel mark={mark}>{word}</StatusLabel>
        </span>
      </div>
      <div className="min-w-0 break-words text-sm">
        <p>
          <PhraseText phrase={check.text} />
        </p>
        {check.detail.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            <PhraseText phrase={check.detail} />
          </p>
        )}
        {check.settings !== undefined && (
          <Link
            className="inline-flex min-h-11 items-center text-[13px] text-link"
            params={{ section: check.settings }}
            to="/hub/settings/$section"
          >
            {/* One child, because a flex row drops the space beside a hidden one. */}
            <span>
              View <span className="sr-only">{settingsSectionLabel(check.settings)} </span>settings
            </span>
          </Link>
        )}
        {check.link !== undefined && <HubPageLink link={check.link} />}
      </div>
    </div>
  );
}

// One table of the Hub's status. The first column names each row; the others
// hold readings, which align in tabular figures.
export function HubTableSection({ table }: { table: HubTable }) {
  return (
    <section className="mt-5 overflow-hidden rounded-xl border card-surface">
      <h2 className="flex items-baseline justify-between gap-3 px-4 py-3 text-base font-semibold">
        {table.title}
        {table.aside !== undefined && (
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {table.aside}
          </span>
        )}
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-y text-xs text-muted-foreground">
            <tr>
              {table.columns.map((c) => (
                <th className="px-4 py-2 font-medium" key={c}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {table.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td className={cn('px-4 py-2 align-top', j > 0 && 'tabular-nums')} key={j}>
                    <PhraseText phrase={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {table.rows.length === 0 && (
          <p className="px-4 py-3 text-sm text-muted-foreground">None recorded</p>
        )}
      </div>
      {table.notes.length > 0 && (
        <div className="space-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
          {table.notes.map((note, i) => (
            <p key={i}>
              <PhraseText phrase={note} />
            </p>
          ))}
        </div>
      )}
      {table.link !== undefined && (
        <div className="border-t px-4">
          <HubPageLink link={table.link} />
        </div>
      )}
    </section>
  );
}

// Shown as is from 640 px up; folded under `label` on a phone, so the
// checklist comes first there.
function FoldOnPhone({ children, label }: { children: ReactNode; label: string }) {
  return (
    <>
      <div className="hidden sm:block">{children}</div>
      <details className="mt-5 sm:hidden">
        <summary className="min-h-11 cursor-pointer py-2.5 text-base text-primary">{label}</summary>
        {children}
      </details>
    </>
  );
}

// The checklist first, then the tables the mock shows, then one Details
// disclosure for the rest.
export function HubStatusContent({ status }: { status: HubStatus }) {
  const { mark, summary, verdict } = hubVerdict(status);
  const titles = status.tables.map((t) => t.title);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 pb-3 lg:pt-6">
        <h1 className="text-2xl font-semibold">Hub status</h1>
        <span className="text-sm font-medium">
          <StatusLabel mark={mark}>{verdict}</StatusLabel>
        </span>
      </div>
      <p className="mb-5 text-sm text-muted-foreground">
        <PhraseText phrase={summary} />
      </p>
      <section
        aria-label="Hub health checklist"
        className="divide-y rounded-xl border card-surface"
      >
        {status.checks.map((c) => (
          <Check check={c} key={c.part} />
        ))}
      </section>
      <FoldOnPhone label={listText(titles)}>
        {status.tables.map((table) => (
          <HubTableSection key={table.title} table={table} />
        ))}
      </FoldOnPhone>
      {status.details.length > 0 && (
        <details className="mt-5">
          <summary className="min-h-11 cursor-pointer py-2.5 text-base text-primary">
            Details: {listText(status.details.map((t) => t.title.toLowerCase()))}
          </summary>
          {status.details.map((table) => (
            <HubTableSection key={table.title} table={table} />
          ))}
        </details>
      )}
    </>
  );
}
