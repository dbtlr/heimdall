import type { SystemPurgePreview } from '@heimdall/schema';

import type { ChangedBy, CollectorsRead, SystemPurge } from '../server/collectors-types.ts';
import { sizeText } from './size.ts';
import { formatCost } from './time.ts';

// The purge of an unpaired System as the Collectors page tells it.

const DAY_MS = 86_400_000;

// The latest purge of `system`, while it runs and for a day after it was asked for.
export const purgeOf = (read: CollectorsRead, system: string): SystemPurge | undefined =>
  read.purges.find(
    (purge) =>
      purge.system === system && (purge.outcome === 'running' || read.now - purge.at < DAY_MS),
  );

// Whether the page should say that `system` is being purged: `read` says so, or is older
// than the purge `startedId` that this page asked for. The Hub numbers records as it
// makes them, and a purge of any age counts, since a page can stay open for days.
export const isPurging = (
  read: CollectorsRead,
  { startedId, system }: { startedId: string | undefined; system: string },
): boolean => {
  const latest = read.purges.find((purge) => purge.system === system);
  return (
    latest?.outcome === 'running' ||
    (startedId !== undefined && (latest === undefined || BigInt(latest.id) < BigInt(startedId)))
  );
};

const number = (n: number) => n.toLocaleString('en-US');
export const countOf = (n: number, one: string, many = `${one}s`) =>
  `${number(n)} ${n === 1 ? one : many}`;

// After "14 Nov 13:40": "by desk browser", or where the local CLI runs.
export const byText = ({ kind, name }: ChangedBy): string =>
  kind === 'cli' ? 'on the Hub’s System' : `by ${name ?? `a ${kind}`}`;

// "318 transcripts, 402 MiB"
export const filesText = ({ bytes, files }: { bytes: number; files: number }): string =>
  `${countOf(files, 'transcript')}, ${sizeText(bytes)}`;

type Transcripts = NonNullable<SystemPurgePreview['transcripts']>;
type Monitoring = NonNullable<SystemPurgePreview['monitoring']>;

// "96 Sessions and their $214.80 list-price cost". The priced part alone is a least.
export const sessionsText = ({ costUsd, sessions, unpricedRequests }: Transcripts): string => {
  const whose = sessions === 1 ? 'its' : 'their';
  const counted = countOf(sessions, 'Session');
  if (unpricedRequests === 0) {
    return `${counted} and ${whose} ${formatCost(costUsd)} list-price cost`;
  }
  return costUsd > 0
    ? `${counted} and ${whose} list-price cost, at least ${formatCost(costUsd)}`
    : `${counted}, without a list price`;
};

// What goes with the monitoring history, without the Vitals, whose dates need the
// viewer's zone.
export const historyTexts = ({
  conditions,
  harnessProcesses,
  jobRuns,
  records,
  serviceStops,
  settings,
}: Monitoring): string[] => {
  const managers = [...new Set(settings.flatMap(({ manager }) => manager ?? []))];
  const limits =
    settings.length === 0
      ? undefined
      : `${countOf(settings.length, 'Condition limit')} of its own${managers.length === 0 ? '' : `, with the lock of ${managers.join(' and ')}`}`;
  const own = [records === 0 ? undefined : 'records', limits].filter((part) => part !== undefined);
  const happened = [
    jobRuns === 0 ? undefined : countOf(jobRuns, 'job run'),
    serviceStops === 0 ? undefined : countOf(serviceStops, 'Service stop'),
  ].filter((part) => part !== undefined);
  return [
    ...(conditions === 0
      ? []
      : [`${countOf(conditions, 'Condition')} and ${conditions === 1 ? 'its' : 'their'} history`]),
    ...(happened.length === 0 ? [] : [happened.join(' and ')]),
    ...(harnessProcesses === 0
      ? []
      : [
          `${countOf(harnessProcesses, 'Harness process', 'Harness processes')} and what they used`,
        ]),
    ...(own.length === 0 ? [] : [records === 0 ? own.join('') : `Its ${own.join(' and ')}`]),
  ];
};

export const vitalsRows = ({ rawVitals, rollups }: Monitoring): number =>
  rawVitals.samples + rollups.vitals + rollups.disk;
