import type { Outcome } from '../components/patterns/outcome-line.tsx';
import type { Silence } from '../server/silences-types.ts';
import { formatClock, formatDate, formatDateYear, localDayNumber } from './time.ts';

// What the System page says of a silence, and of a task about one that somebody
// else, or the clock, overtook. Every time is epoch milliseconds, by the
// dashboard's server.

// The ends offered first, as the CLI spells them. A week has no letter there.
export const SILENCE_PRESETS = [
  { label: '30m', value: '30m' },
  { label: '2h', value: '2h' },
  { label: '8h', value: '8h' },
  { label: '1d', value: '1d' },
  { label: '1w', value: '7d' },
] as const;

const DAY_WORDS = new Map([
  [-1, 'yesterday'],
  [0, 'today'],
  [1, 'tomorrow'],
]);

// "today at 16:28", "tomorrow at 09:00", else "on 4 Jan at 09:00", with the year
// when it is not this one: a silence can last 365 days.
export const dayAndClock = (t: number, now: number, timeZone: string): string => {
  const near = DAY_WORDS.get(localDayNumber(t, timeZone) - localDayNumber(now, timeZone));
  const year = (at: number) => formatDateYear(at, timeZone).slice(-4);
  const date = year(t) === year(now) ? formatDate(t, timeZone) : formatDateYear(t, timeZone);
  return `${near ?? `on ${date}`} at ${formatClock(t, timeZone)}`;
};

const setterName = ({ setBy: { kind, name } }: Silence): string | undefined => {
  switch (kind) {
    case 'cli': {
      return 'the command line';
    }
    case 'client': {
      return `the client ${name ?? ''}`.trimEnd();
    }
    case 'device': {
      return name ?? undefined;
    }
    default: {
      return undefined;
    }
  }
};

// Who set the end that holds now, and when, as the two parts of one sentence for
// every browser. Alerts may have been held since before that, under an earlier end.
export const setParts = (
  silence: Silence,
  now: number,
  timeZone: string,
): { at: string; by: string } => {
  const at = `${dayAndClock(silence.setAt, now, timeZone).replace(/^today /u, '')}.`;
  const setter = setterName(silence);
  if (setter === undefined) {
    return { at: `${at} The Hub did not record who set it.`, by: 'Set' };
  }
  return { at, by: `Set ${silence.setBy.kind === 'cli' ? 'from' : 'by'} ${setter}` };
};

export const setLine = (silence: Silence, now: number, timeZone: string): string => {
  const { at, by } = setParts(silence, now, timeZone);
  return `${by} ${at}`;
};

// Whether two reads show one silence. A replacement has its own id.
export const isSameSilence = (a: Silence | undefined, b: Silence | undefined): boolean =>
  a?.id === b?.id && a?.until === b?.until;

type Now = {
  current: Silence | undefined;
  now: number;
  paired: boolean;
  system: string;
  timeZone: string;
};

// What ends with a silence. The Hub sends nothing for an unpaired System.
export const resumedText = ({ name, paired }: { name: string; paired: boolean }): string =>
  paired ? ` Alerts for ${name} can send again.` : '';

// What became of `was` when it no longer holds: it ended, it is gone, or
// another took its place.
export const overtakenLine = (was: Silence | undefined, shown: Now): string => {
  const { current, now, paired, system, timeZone } = shown;
  if (current !== undefined) {
    // A sentence starts with a capital, but a device's name stays as it is written.
    const who = (setterName(current) ?? 'Somebody').replace(
      /^the (?=client |command line$)/u,
      'The ',
    );
    const until = dayAndClock(current.until, now, timeZone);
    return was === undefined
      ? `${who} silenced ${system} meanwhile. That silence ends ${until}.`
      : `${who} replaced the silence meanwhile. It now ends ${until}.`;
  }
  const resumed = resumedText({ name: system, paired });
  return was !== undefined && was.until <= now
    ? `The silence ended ${dayAndClock(was.until, now, timeZone).replace(/^today /u, '')}.${resumed}`
    : `That silence no longer holds.${resumed}`;
};

// What to say of a silence whose request got no usable answer.
export const unconfirmedOutcome = ({ current, now, timeZone }: Now): Outcome => ({
  detail:
    current === undefined
      ? 'This page shows no silence. Alert messages that are still being sent can delay one, so wait a minute before you try again.'
      : `This page shows alerts silenced until ${dayAndClock(current.until, now, timeZone).replace(/^today at /u, '')}.`,
  kind: 'unknown',
  text: 'The Hub did not confirm this, so the silence may or may not be set.',
});
