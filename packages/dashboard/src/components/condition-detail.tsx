import { Link } from '@tanstack/react-router';

import type { ConditionDetailView, HistoryRow } from '../lib/condition-detail.ts';
import { jobRunsLink } from '../lib/job-runs.ts';
import { cn } from '../lib/utils.ts';
import type { ConditionDetail } from '../server/condition-detail-types.ts';
import { CommandLiteral } from './command-literal.tsx';
import { ConditionChart } from './condition-chart.tsx';
import { ConditionDelivery } from './condition-delivery.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';
import { DateTime, PhraseText } from './date-time.tsx';
import { MemoryHolders } from './memory-holders.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { VitalsWindowCard } from './vitals-window.tsx';

const CHIP =
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm font-semibold';

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// The title, the level the Hub stored, and whether it has cleared.
function Heading({ view }: { view: ConditionDetailView }) {
  return (
    <header className="min-w-0">
      <h1 className="text-2xl leading-tight font-semibold wrap-anywhere">{view.title}</h1>
      <p className="mt-2 flex flex-wrap items-center gap-2">
        <span className={CHIP}>
          <StatusLabel mark={view.level}>{capitalize(view.level)}</StatusLabel>
        </span>
        {view.cleared && (
          <span className={CHIP}>
            <StatusLabel className="text-muted-foreground" mark="cleared">
              Cleared
            </StatusLabel>
          </span>
        )}
      </p>
    </header>
  );
}

// The number the page leads with, with its unit and the sentence it starts,
// and for a disk the estimate of how fast it fills.
function Hero({ view }: { view: ConditionDetailView }) {
  const { hero, rate } = view;
  return (
    <section aria-label="Reading" className="mt-5 min-w-0">
      <p className="flex items-baseline gap-1.5">
        <span className="text-xl leading-none font-semibold tabular-nums">{hero.value}</span>
        <span className="text-base text-muted-foreground">{hero.unit}</span>
      </p>
      <p className="mt-2 text-base wrap-anywhere">
        <PhraseText phrase={hero.text} />
      </p>
      {rate !== undefined && (
        <p className="mt-2 text-base wrap-anywhere">
          {rate.text}{' '}
          <span className="inline-block rounded-full border px-2 text-xs text-muted-foreground">
            Estimate
          </span>
        </p>
      )}
    </section>
  );
}

// A Condition's chart with the captions under it: the series and window, the
// scale and limits, and the rule behind a load limit. Home's attention card
// draws it shorter and in the Condition's level `color`.
export function ChartSection({
  chart,
  className = 'mt-5',
  color,
  height,
}: {
  chart: NonNullable<ConditionDetailView['chart']>;
  className?: string;
  color?: string | undefined;
  height?: number | undefined;
}) {
  const { left, right, rule } = chart.captions;
  return (
    <section className={cn('min-w-0', className)}>
      <ConditionChart chart={chart} color={color} height={height} />
      <p className="mt-1 flex min-w-0 flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span className="min-w-0 wrap-anywhere">{left}</span>
        <span className="min-w-0 wrap-anywhere">{right}</span>
      </p>
      {rule !== undefined && (
        <p className="mt-1 min-w-0 text-xs text-muted-foreground wrap-anywhere">{rule}</p>
      )}
    </section>
  );
}

// The packages a source has pending: their versions, whether each is a
// security update, and how long a security update has waited.
function PackageTable({ packages }: { packages: NonNullable<ConditionDetailView['packages']> }) {
  return (
    <section className="mt-6 min-w-0">
      <h2 className="mb-1 text-base font-semibold">Packages</h2>
      {packages.length === 0 ? (
        <p className="text-base">No updates pending.</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              {['Package', 'Version', 'Security', 'Waiting'].map((title) => (
                <th className="pr-2 pb-1 font-normal" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {packages.map((item) => (
              <tr className="border-b align-top" key={item.name}>
                <td className="py-1 pr-2 wrap-anywhere" title={item.name}>
                  {item.label}
                  {item.cask && <span className="ml-1.5 text-xs text-muted-foreground">cask</span>}
                </td>
                <td className="py-1 pr-2 wrap-anywhere">{item.versions}</td>
                <td className="py-1 pr-2">{item.security}</td>
                <td className="py-1 pr-2">{item.pending ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// One transition: the level it reached, when, and what the Hub said.
function HistoryItem({ now, row }: { now: number; row: HistoryRow }) {
  return (
    <li className="flex min-w-0 items-start gap-2.5 py-1.5">
      <ConditionGlyph className="mt-1.5" kind={row.level === 'cleared' ? 'cleared' : row.level} />
      <div className="min-w-0">
        <p className="font-semibold wrap-anywhere">{row.label}</p>
        <p className="text-sm text-muted-foreground">
          <DateTime at={row.at} format="when" now={now} />
          {row.backfilled && ', Backfilled level'}
        </p>
        {row.reason !== undefined && (
          <p className="text-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere">
            {row.reason}
          </p>
        )}
      </div>
    </li>
  );
}

function NextStep({ nextStep }: { nextStep: NonNullable<ConditionDetailView['nextStep']> }) {
  const { clears, steps } = nextStep;
  return (
    <section className="mt-6 min-w-0 text-base">
      {steps.map((step, index) => (
        <div className={index === 0 ? '' : 'mt-3'} key={step.title}>
          <p className="wrap-anywhere">
            <b className="font-semibold">{steps.length > 1 ? `${step.title}.` : 'Next step.'}</b>{' '}
            {step.text}
          </p>
          {step.commands.map((command) => (
            <CommandLiteral key={command}>{command}</CommandLiteral>
          ))}
        </div>
      ))}
      {clears !== undefined && <p className="mt-3 wrap-anywhere">{clears}</p>}
    </section>
  );
}

// An opened Condition: what it is, what it reads, how it got here, what became
// of its alerts, and what to do. Phone-first: one column that wraps instead of
// scrolling sideways.
export function ConditionDetailPanel({
  delivery,
  now,
  view,
}: {
  delivery?: ConditionDetail['delivery'] | undefined;
  now: number;
  view: ConditionDetailView;
}) {
  return (
    <article className="min-w-0 py-4">
      <Heading view={view} />
      <Hero view={view} />
      {view.jobRuns !== undefined && (
        <Link
          className="mt-2 inline-flex min-h-11 items-center text-[13px] font-medium text-primary hover:underline"
          {...jobRunsLink(view.jobRuns)}
        >
          View runs ›
        </Link>
      )}
      {view.chart !== undefined && <ChartSection chart={view.chart} />}
      {view.vitals !== undefined && (
        <div className="mt-6 min-w-0">
          <VitalsWindowCard
            shade={view.vitals.shade}
            tone={view.level}
            title="Vitals while it was open, with 30 minutes either side"
            vitals={view.vitals.window}
          />
        </div>
      )}
      {view.packages !== undefined && <PackageTable packages={view.packages} />}
      {view.memoryHolders !== undefined && (
        <div className="mt-6 min-w-0">
          <MemoryHolders holders={view.memoryHolders} />
        </div>
      )}
      <section className="mt-6 min-w-0">
        <h2 className="mb-1 text-base font-semibold">How it got here</h2>
        <ol className="border-l-2 pl-3">
          {view.history.map((row, index) => (
            // The Hub's recording order distinguishes transitions at the same time.
            // oxlint-disable-next-line react/no-array-index-key
            <HistoryItem key={index} now={now} row={row} />
          ))}
        </ol>
      </section>
      {delivery !== undefined && (
        <ConditionDelivery delivery={delivery} now={now} system={view.system} />
      )}
      {view.nextStep !== undefined && <NextStep nextStep={view.nextStep} />}
      {view.evidenceNote !== undefined && (
        <p className="mt-4 text-sm text-muted-foreground wrap-anywhere">
          <PhraseText phrase={view.evidenceNote} />
        </p>
      )}
      {view.provenance !== '' && (
        <p className="mt-4 text-xs text-muted-foreground wrap-anywhere">{view.provenance}</p>
      )}
    </article>
  );
}
