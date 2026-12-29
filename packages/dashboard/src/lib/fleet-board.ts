// What the desktop Fleet page says of its read: the counts that lead it, each
// against its whole, an exception's words and where its evidence is, and the
// words in a System's row. The same counts as phone Home's, from the same
// snapshot; missing evidence is named, never counted as zero or as healthy.

import type { PeriodTotals } from '../server/agents-overview-types.ts';
import type {
  FleetException,
  FleetSummary,
  JobFigures,
  ServiceFigures,
} from '../server/fleet-board-types.ts';
import { anchorOf } from './attention.ts';
import { itemTitle } from './home.ts';
import { jobRunsLink } from './job-runs.ts';
import { whenAt } from './phrase.ts';
import type { Phrase } from './phrase.ts';
import { amountText, pricingOf } from './pricing.ts';
import { formatSpan } from './time.ts';

const plural = (count: number, one: string, many = `${one}s`) =>
  `${String(count)} ${count === 1 ? one : many}`;

// The parts that apply, as one comma-separated clause.
const clause = (parts: readonly (string | false)[]) =>
  parts.filter((part): part is string => part !== false).join(', ');

// "5 of 6 Systems reporting, 1 asleep": reporting means heard from within the
// quiet limit; the rest are asleep, quiet without sleeping, or never heard from.
const systemsCount = ({ asleep, neverSeen, paired, reporting, stale }: FleetSummary['systems']) => {
  if (paired === 0) {
    return 'No System is paired';
  }
  return clause([
    reporting === paired && paired > 1
      ? `All ${String(paired)} Systems reporting`
      : `${String(reporting)} of ${plural(paired, 'System')} reporting`,
    asleep > 0 && `${String(asleep)} asleep`,
    stale > 0 && `${String(stale)} not heard from`,
    neverSeen > 0 && `${String(neverSeen)} without a Report`,
  ]);
};

// "1 of 24 Services down" or "22 of 24 Services up, 2 unknown". Up counts held
// checks of a sleeping System, which are named as last known.
const servicesCount = ({ down, lastKnown, total, unknown, up }: ServiceFigures) => {
  if (total === 0) {
    return 'No Service recorded';
  }
  let lead = `${String(up)} of ${plural(total, 'Service')} up`;
  if (down > 0) {
    lead = `${String(down)} of ${plural(total, 'Service')} down`;
  } else if (up === total && total > 1) {
    lead = `All ${String(total)} Services up`;
  }
  return clause([
    lead,
    unknown > 0 && `${String(unknown)} unknown`,
    lastKnown > 0 && `${String(lastKnown)} last known`,
  ]);
};

// "1 of 9 jobs failing, 1 overdue", "All 9 jobs passed", or "8 of 9 jobs
// passed, 1 not run yet". Passed means the newest run the Hub can name succeeded.
// A job with no Condition open counts as unknown when that run is an earlier one
// that failed, or when the Hub can name none.
const jobsCount = ({ due, failing, ok, overdue, total, unknown }: JobFigures) => {
  if (total === 0) {
    return 'No job recorded';
  }
  if (failing > 0) {
    return clause([
      `${String(failing)} of ${plural(total, 'job')} failing`,
      overdue > 0 && `${String(overdue)} overdue`,
    ]);
  }
  if (overdue > 0) {
    return `${String(overdue)} of ${plural(total, 'job')} overdue`;
  }
  return clause([
    ok === total && total > 1
      ? `All ${String(total)} jobs passed`
      : `${String(ok)} of ${plural(total, 'job')} passed`,
    due > 0 && `${String(due)} not run yet`,
    unknown > 0 && `${String(unknown)} unknown`,
  ]);
};

// The counts the page leads with, each in context: Systems, Services, jobs,
// and, once the viewer's time zone is known, the Sessions running.
export const fleetCounts = (summary: FleetSummary): string[] => [
  systemsCount(summary.systems),
  servicesCount(summary.services),
  jobsCount(summary.jobs),
  ...(summary.running === undefined
    ? []
    : [
        summary.running === 0
          ? 'No Session running'
          : `${plural(summary.running, 'Session')} running`,
      ]),
];

// Where an exception's evidence is: a job's runs, a down Service's checks, or
// the Condition itself.
export type ExceptionLink =
  | ReturnType<typeof jobRunsLink>
  | { params: { name: string; service: string }; to: '/systems/$name/services/$service' }
  | { params: { id: string; name: string }; to: '/systems/$name/conditions/$id' }
  | { hash: string; params: { name: string }; to: '/systems/$name' };

export type ExceptionView = {
  action: 'View checks' | 'View Condition' | 'View runs' | 'View System';
  level: 'alert' | 'warning';
  link: ExceptionLink;
  title: string;
  when: Phrase;
};

// What the page says of one alert or warning: its Condition, subject and
// System, then, for a job, its latest success, that none was recorded, or that
// the Hub cannot say, and otherwise how long it has been open, with the evidence it leads to.
export const exceptionView = (
  { item, lastSuccess }: FleetException,
  now: number,
): ExceptionView => {
  const base = { level: item.level, title: itemTitle(item) };
  const open = [`Open ${formatSpan(Math.max(0, now - item.firstDetected))}`];
  if (item.kind === 'job_failing' || item.kind === 'job_overdue') {
    let when: Phrase = ['Last success unavailable'];
    if (lastSuccess?.kind === 'at') {
      when = ['Last success ', whenAt(lastSuccess.at, now)];
    } else if (lastSuccess?.kind === 'never') {
      when = ['No successful run recorded'];
    }
    return {
      ...base,
      action: 'View runs',
      link: jobRunsLink({ name: item.subject, system: item.system }),
      when,
    };
  }
  if (item.kind === 'service_down') {
    return {
      ...base,
      action: 'View checks',
      link: {
        params: { name: item.system, service: item.subject },
        to: '/systems/$name/services/$service',
      },
      when: open,
    };
  }
  if (item.conditionId === undefined) {
    return {
      ...base,
      action: 'View System',
      link: { hash: anchorOf(item), params: { name: item.system }, to: '/systems/$name' },
      when: open,
    };
  }
  return {
    ...base,
    action: 'View Condition',
    link: {
      params: { id: item.conditionId, name: item.system },
      to: '/systems/$name/conditions/$id',
    },
    when: open,
  };
};

// A System's status mark and words, on its Fleet row and its Home tile: its
// worst open alert or warning, counted, then whether it reports. Healthy needs
// a current Report and every Service known; sleep is a moon.
export const rowStatus = (row: {
  asleep: boolean;
  lastSeenAt: number | undefined;
  latest: { current: boolean } | undefined;
  open: { alert: number; warning: number };
  services: { unknown: number };
}): { mark: 'alert' | 'asleep' | 'unknown' | 'up' | 'warning'; words: string } => {
  const { alert, warning } = row.open;
  if (alert > 0 || warning > 0) {
    return {
      mark: alert > 0 ? 'alert' : 'warning',
      words: clause([
        alert > 0 && plural(alert, 'alert'),
        warning > 0 && plural(warning, 'warning'),
      ]),
    };
  }
  if (row.lastSeenAt === undefined) {
    return { mark: 'unknown', words: 'No Report yet' };
  }
  if (row.asleep) {
    return { mark: 'asleep', words: 'Asleep' };
  }
  if (row.latest?.current !== true) {
    return { mark: 'unknown', words: 'Not reporting' };
  }
  return row.services.unknown > 0
    ? { mark: 'unknown', words: `${plural(row.services.unknown, 'Service')} unknown` }
    : { mark: 'up', words: 'Healthy' };
};

// One part of a count cell, with the level whose ink it takes when it is a
// failure or a deadline missed.
export type CellPart = { level?: 'alert' | 'warning'; text: string };

const parts = (candidates: readonly (CellPart | false)[]): CellPart[] => {
  const kept = candidates.filter((part): part is CellPart => part !== false);
  return kept.length === 0 ? [{ text: 'None' }] : kept;
};

// A row's Services by state, down first. A restart is an annotation that
// changes no count; held checks of a sleeping System are last known.
export const servicesCell = ({ down, lastKnown, unknown, up }: ServiceFigures): CellPart[] =>
  parts([
    down > 0 && { level: 'alert', text: `${String(down)} down` },
    unknown > 0 && { text: `${String(unknown)} unknown` },
    up - lastKnown > 0 && { text: `${String(up - lastKnown)} up` },
    lastKnown > 0 && { text: `${String(lastKnown)} last known up` },
  ]);

// A row's jobs by state, failures first.
export const jobsCell = ({ due, failing, ok, overdue, unknown }: JobFigures): CellPart[] =>
  parts([
    failing > 0 && { level: 'alert', text: `${String(failing)} failed` },
    overdue > 0 && { level: 'warning', text: `${String(overdue)} overdue` },
    ok > 0 && { text: `${String(ok)} ok` },
    due > 0 && { text: `${String(due)} not run yet` },
    unknown > 0 && { text: `${String(unknown)} unknown` },
  ]);

// A list-price amount: "At least" the priced subtotal when some requests have
// no price, and "No list price" when none has.
export const costWords = (totals: PeriodTotals): string =>
  `${pricingOf(totals) === 'at-least' ? 'At least ' : ''}${amountText(totals)}`;
