import type { StatusMark } from '../components/patterns/status-label.tsx';
import type {
  CollectorRow,
  CollectorsRead,
  FirstReport,
  NewSystemCode,
  PurgedSystem,
} from '../server/collectors-types.ts';
import { QUIET_AFTER_MS } from '../server/fleet-overview-types.ts';
import { isAsleep } from './fleet.ts';
import { agoText } from './hub-passes.ts';
import { joinPhrases, listNames, whenAt } from './phrase.ts';
import type { Moment, Phrase } from './phrase.ts';
import { sizeText } from './size.ts';
import { formatSpanShort } from './time.ts';

// How the Collectors page sorts each System, first match wins:
// - unpaired: no token, history kept;
// - stale: the Hub's Stale System Condition is open, whatever else holds;
// - awaiting: paired, and no Report accepted since the pairing began;
// - rejected: the Hub's Reports rejected Condition is open;
// - asleep: inferred, as Fleet infers it, from a System that sleeps and has
//   gone quiet;
// - reporting: a Report accepted within the quiet limit;
// - quiet: none accepted since, and the Hub has not judged the System stale,
//   as within its limit or while it holds judgment after an outage.
// Last seen alone never counts as an accepted Report.
export type CollectorState =
  | 'unpaired'
  | 'stale'
  | 'awaiting'
  | 'rejected'
  | 'asleep'
  | 'reporting'
  | 'quiet';

export const collectorState = (row: CollectorRow, now: number): CollectorState => {
  if (row.pairedAt === undefined) {
    return 'unpaired';
  }
  if (row.stale !== undefined) {
    return 'stale';
  }
  if (row.firstReport?.kind === 'pending') {
    return 'awaiting';
  }
  if (row.rejected !== undefined) {
    return 'rejected';
  }
  if (isAsleep({ lastSeenAt: row.lastSeenAt, sleeps: row.sleeps }, now)) {
    return 'asleep';
  }
  return row.lastReportAt !== undefined && now - row.lastReportAt <= QUIET_AFTER_MS
    ? 'reporting'
    : 'quiet';
};

export type CollectorGroup =
  | { key: 'attention' | 'reporting' | 'asleep' | 'unpaired'; title: string; rows: CollectorRow[] }
  | { key: 'codes'; title: string; codes: NewSystemCode[] }
  | { key: 'purged'; title: string; systems: PurgedSystem[] };

const GROUP_OF: Record<CollectorState, 'attention' | 'reporting' | 'asleep' | 'unpaired'> = {
  asleep: 'asleep',
  awaiting: 'attention',
  quiet: 'reporting',
  rejected: 'attention',
  reporting: 'reporting',
  stale: 'attention',
  unpaired: 'unpaired',
};

// Within Needs a look: stale first, then awaiting, then rejected.
const ATTENTION_RANK: Partial<Record<CollectorState, number>> = {
  awaiting: 1,
  rejected: 2,
  stale: 0,
};

// The page's groups in order, each only when it holds something. A
// replacement code stays with the System it replaces, and a System with history
// that waits on a code is listed once, with the codes.
export const collectorGroups = (read: CollectorsRead): CollectorGroup[] => {
  const waits = new Set(read.newSystemCodes.map((code) => code.system));
  const rowsOf = (key: 'attention' | 'reporting' | 'asleep' | 'unpaired') =>
    read.collectors.filter(
      (row) => GROUP_OF[collectorState(row, read.now)] === key && !waits.has(row.name),
    );
  const attention = rowsOf('attention').toSorted(
    (a, b) =>
      (ATTENTION_RANK[collectorState(a, read.now)] ?? 0) -
      (ATTENTION_RANK[collectorState(b, read.now)] ?? 0),
  );
  const groups: CollectorGroup[] = [
    { key: 'attention', rows: attention, title: 'Needs a look' },
    { codes: read.newSystemCodes, key: 'codes', title: 'Pairing codes for new Systems' },
    { key: 'reporting', rows: rowsOf('reporting'), title: 'Reporting' },
    { key: 'asleep', rows: rowsOf('asleep'), title: 'Likely asleep' },
    { key: 'unpaired', rows: rowsOf('unpaired'), title: 'Unpaired, history kept' },
    {
      key: 'purged',
      systems: read.purged.filter(({ name }) => !waits.has(name)),
      title: 'Purged, transcripts kept',
    },
  ];
  return groups.filter((group) => namesIn(group).length > 0);
};

// The Systems of one group, in the order it lists them.
export const namesIn = (group: CollectorGroup): string[] => {
  switch (group.key) {
    case 'codes': {
      return group.codes.map(({ system }) => system);
    }
    case 'purged': {
      return group.systems.map(({ name }) => name);
    }
    default: {
      return group.rows.map(({ name }) => name);
    }
  }
};

// One System on the page: its Collector's row, the code waiting for it while it
// holds no token, or both for one that waits on a code with its history kept. `purged`
// is what a purge kept of one that has no row.
export type Selection = {
  code: NewSystemCode | undefined;
  name: string;
  purged: PurgedSystem | undefined;
  row: CollectorRow | undefined;
};

export const systemNamed = (read: CollectorsRead, name: string): Selection => ({
  code: read.newSystemCodes.find((code) => code.system === name),
  name,
  purged: read.purged.find((system) => system.name === name),
  row: read.collectors.find((row) => row.name === name),
});

// The System the address selects, else the first row of the first group with
// Collectors, else the first code waiting, else the first purged.
export const selection = (
  read: CollectorsRead,
  selected: string | undefined,
): Selection | undefined => {
  const chosen = selected === undefined ? undefined : systemNamed(read, selected);
  if (chosen?.row !== undefined || chosen?.code !== undefined || chosen?.purged !== undefined) {
    return chosen;
  }
  const groups = collectorGroups(read);
  const withRows = groups.find(({ key }) => key !== 'codes' && key !== 'purged') ?? groups[0];
  const first = withRows && namesIn(withRows)[0];
  return first === undefined ? undefined : systemNamed(read, first);
};

const ago = (at: number, now: number) => agoText(at, now);
const dated = (at: number, now: number): Moment => ({ at, format: 'dated', now });

// The row's status: the shared mark and its words.
export const rowStatus = (row: CollectorRow, now: number): { mark: StatusMark; words: Phrase } => {
  const state = collectorState(row, now);
  switch (state) {
    case 'unpaired': {
      return { mark: 'unpaired', words: ['Unpaired'] };
    }
    case 'stale': {
      const { level, raisedAt } = row.stale ?? { level: 'alert', raisedAt: now };
      return { mark: level, words: [`Stale for ${formatSpanShort(Math.max(0, now - raisedAt))}`] };
    }
    case 'awaiting': {
      return { mark: 'unknown', words: ['Awaiting first Report'] };
    }
    case 'rejected': {
      return { mark: row.rejected?.level ?? 'alert', words: ['Reports rejected'] };
    }
    case 'asleep':
    case 'quiet': {
      const since = row.lastReportAt ?? row.lastSeenAt;
      return {
        mark: state === 'asleep' ? 'asleep' : 'unknown',
        words: since === undefined ? ['Quiet'] : ['Quiet since ', whenAt(since, now)],
      };
    }
    case 'reporting': {
      return { mark: 'up', words: ['Reporting'] };
    }
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
};

const lastReportPhrase = (row: CollectorRow, now: number): Phrase =>
  row.lastReportAt === undefined
    ? ['No accepted Report since pairing']
    : [`Last accepted Report ${ago(row.lastReportAt, now)}`];

const spoolPhrase = (row: CollectorRow): Phrase =>
  row.spool !== undefined && row.spool.bytes > 0
    ? [`${sizeText(row.spool.bytes)} transcripts waiting`]
    : [];

const rejectedPhrase = (row: CollectorRow, now: number): Phrase =>
  row.rejected === undefined ? [] : [`Report rejected ${ago(row.rejected.latestAt, now)}`];

// The line under the row's name: the evidence behind its status.
export const rowDetail = (row: CollectorRow, now: number): Phrase => {
  const state = collectorState(row, now);
  const replacement: Phrase =
    row.replacementExpiresAt === undefined ? [] : ['Replacement code waiting'];
  switch (state) {
    case 'unpaired': {
      return row.lastReportAt === undefined
        ? ['No accepted Report recorded']
        : ['Last accepted Report ', dated(row.lastReportAt, now)];
    }
    case 'stale': {
      return joinPhrases([lastReportPhrase(row, now), replacement], ' · ');
    }
    case 'awaiting': {
      return joinPhrases(
        [
          row.pairedAt === undefined ? [] : [`Paired ${ago(row.pairedAt, now)}`],
          rejectedPhrase(row, now),
        ],
        ' · ',
      );
    }
    case 'rejected': {
      return joinPhrases([rejectedPhrase(row, now), lastReportPhrase(row, now)], ' · ');
    }
    case 'asleep': {
      return joinPhrases([['Inferred: it sleeps'], spoolPhrase(row), replacement], ' · ');
    }
    case 'reporting':
    case 'quiet': {
      return joinPhrases(
        [
          state === 'quiet' ? ['Not judged stale by the Hub'] : [],
          row.lastReportAt === undefined ? [] : [`Reported ${ago(row.lastReportAt, now)}`],
          replacement,
          spoolPhrase(row),
        ],
        ' · ',
      );
    }
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
};

// Why a System needs a look, in a sentence, when it does: the rejection's
// reason, the stale Condition's, or that no Report has been accepted.
export const leadReason = (row: CollectorRow, now: number): Phrase | undefined => {
  const state = collectorState(row, now);
  if (row.rejected !== undefined && (state === 'awaiting' || state === 'rejected')) {
    return [
      `Report rejected ${ago(row.rejected.latestAt, now)}: ${row.rejected.reason.replace(/\.$/u, '')}.`,
    ];
  }
  if (state === 'stale') {
    return [row.stale?.reason ?? ''];
  }
  if (state === 'awaiting') {
    return ['No Report has been accepted since pairing.'];
  }
  return undefined;
};

export const firstReportText = (first: FirstReport, now: number): Phrase => {
  switch (first.kind) {
    case 'at': {
      return [dated(first.at, now)];
    }
    case 'pending': {
      return ['None yet'];
    }
    case 'unknown': {
      return ['Unknown: paired before the Hub recorded it'];
    }
    default: {
      const exhaustive: never = first;
      return exhaustive;
    }
  }
};

const count = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;

const STATE_WORDS: [CollectorState, string][] = [
  ['reporting', 'reporting'],
  ['quiet', 'quiet'],
  ['asleep', 'likely asleep'],
  ['stale', 'stale'],
  ['rejected', 'with Reports rejected'],
];

// The page's summary in prose: paired Systems by state, Pairing codes by
// kind, and unpaired history.
export const collectorsSummary = (read: CollectorsRead): string => {
  const paired = read.collectors.filter((row) => row.pairedAt !== undefined);
  const states = paired.map((row) => collectorState(row, read.now));
  const tally = (state: CollectorState) => states.filter((s) => s === state).length;
  const parts = STATE_WORDS.filter(([state]) => tally(state) > 0).map(
    ([state, words]) => `${String(tally(state))} ${words}`,
  );
  const awaiting = tally('awaiting');
  if (awaiting > 0) {
    parts.push(`${String(awaiting)} awaiting ${awaiting === 1 ? 'its' : 'their'} first Report`);
  }
  const replacing = paired.filter((row) => row.replacementExpiresAt !== undefined);
  const fresh = read.newSystemCodes.length;
  const codes = fresh + replacing.length;
  const sentences: string[] = [];
  if (paired.length === 0 && codes === 0) {
    sentences.push('No Systems paired and no Pairing codes waiting.');
  } else {
    sentences.push(
      paired.length === 0
        ? 'No Systems paired.'
        : `${String(paired.length)} paired: ${listNames(parts)}.`,
    );
  }
  if (codes > 0) {
    const kinds = [
      fresh === 0 ? '' : `${String(fresh)} for ${fresh === 1 ? 'a new System' : 'new Systems'}`,
      replacing.length === 0
        ? ''
        : `${String(replacing.length)} replacing ${replacing.length === 1 ? `${replacing[0]?.name ?? ''}’s pairing` : 'current pairings'}`,
    ].filter(Boolean);
    sentences.push(
      `${count(codes, 'Pairing code')} ${codes === 1 ? 'is' : 'are'} waiting: ${kinds.join(' and ')}.`,
    );
  }
  const unpaired = read.collectors.length - paired.length;
  if (unpaired > 0) {
    sentences.push(
      `${count(unpaired, 'System')} ${unpaired === 1 ? 'is' : 'are'} unpaired with ${unpaired === 1 ? 'its' : 'their'} history kept.`,
    );
  }
  const { length: purged } = read.purged;
  if (purged > 0) {
    sentences.push(
      `${count(purged, 'System')} ${purged === 1 ? 'is' : 'are'} purged with ${purged === 1 ? 'its' : 'their'} transcripts kept.`,
    );
  }
  return sentences.join(' ');
};
