import type { PairingCodeIssued } from '@heimdall/schema';

import type { CodeExpiry } from '../components/patterns/shown-once.tsx';
import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { selection } from './collectors.ts';
import { purgeOf } from './purging.ts';

// What the Collectors page remembers of Pairing codes between reads, so it can
// say what became of one: the code issued here, whose value only this page ever
// had, and the one waiting for the System on screen. Leaving the page drops it.

// A code that waits, or did in the last read.
export type WatchedCode = {
  expiresAt: number;
  id: string;
  // A pairing that began after this came from this code or a later one. The
  // Hub's clock.
  pairedBefore: number;
  // Whether the System held a token already, which the code replaces.
  replaces: boolean;
  // Whether a read has listed it. One just issued can be missing from a read
  // that began before it.
  seen: boolean;
  // The code itself and its countdown, only where it was issued from this page.
  shown?: { expiry: CodeExpiry; value: string };
};

// What became of a code. `over` is all the page knows until the next read.
export type CodeFate = 'expired' | 'over' | 'replaced' | 'used' | 'withdrawn';

export type EndedCode = {
  fate: CodeFate;
  id: string;
  replaces: boolean;
  // For a code that was used, whether a read has shown the pairing it made.
  isPaired?: true;
  // Set where this page asked to withdraw it: whether the Hub did.
  asked?: 'done' | 'late';
};

export type CodeNotes = { ended?: EndedCode; waiting?: WatchedCode };
export type CodeWatch = ReadonlyMap<string, CodeNotes>;

export const NO_CODES: CodeWatch = new Map();

// The Hub numbers codes as it issues them.
const isLater = (id: string, other: string | undefined) =>
  other === undefined || BigInt(id) > BigInt(other);

const rowOf = (read: CollectorsRead, system: string) =>
  read.collectors.find((row) => row.name === system);

// The code `read` lists as waiting for `system`, whether it holds a token or not.
export const listedCode = (
  read: CollectorsRead,
  system: string,
): { expiresAt: number; id: string } | undefined => {
  const row = rowOf(read, system);
  return row?.replacementId !== undefined && row.replacementExpiresAt !== undefined
    ? { expiresAt: row.replacementExpiresAt, id: row.replacementId }
    : read.newSystemCodes.find((code) => code.system === system);
};

// What `read` says became of `code`, or undefined while it waits, or while the
// read can be older than the code.
const fateOf = (
  code: WatchedCode,
  { read, system }: { read: CollectorsRead; system: string },
): CodeFate | undefined => {
  const listed = listedCode(read, system);
  if (listed?.id === code.id) {
    return undefined;
  }
  const pairedAt = rowOf(read, system)?.pairedAt;
  if (pairedAt !== undefined && pairedAt > code.pairedBefore) {
    return 'used';
  }
  if (listed !== undefined && isLater(listed.id, code.id)) {
    return 'replaced';
  }
  if (read.now >= code.expiresAt) {
    return 'expired';
  }
  return code.seen ? 'withdrawn' : undefined;
};

const notesOf = (ended: EndedCode | undefined, waiting: WatchedCode | undefined): CodeNotes => ({
  ...(ended === undefined ? {} : { ended }),
  ...(waiting === undefined ? {} : { waiting }),
});

const nextNotes = (notes: CodeNotes, read: CollectorsRead, system: string): CodeNotes => {
  let { ended, waiting } = notes;
  const fate = waiting === undefined ? undefined : fateOf(waiting, { read, system });
  if (waiting !== undefined && fate !== undefined) {
    const asked = ended?.id === waiting.id ? ended.asked : undefined;
    const { id, replaces } = waiting;
    ended = { fate, id, replaces, ...(asked === undefined ? {} : { asked }) };
    waiting = undefined;
  }
  if (ended?.fate === 'used') {
    // Once its pairing has ended too, there is nothing left to say of the code.
    if (rowOf(read, system)?.pairedAt !== undefined) {
      ended = ended.isPaired ? ended : { ...ended, isPaired: true };
    } else if (ended.isPaired) {
      ended = undefined;
    }
  }
  const listed = listedCode(read, system);
  if (waiting === undefined) {
    if (listed !== undefined && isLater(listed.id, ended?.id)) {
      const pairedAt = rowOf(read, system)?.pairedAt;
      waiting = {
        expiresAt: listed.expiresAt,
        id: listed.id,
        pairedBefore: pairedAt ?? 0,
        replaces: pairedAt !== undefined,
        seen: true,
      };
    }
  } else if (listed?.id === waiting.id && !waiting.seen) {
    waiting = { ...waiting, seen: true };
  }
  return ended === notes.ended && waiting === notes.waiting ? notes : notesOf(ended, waiting);
};

// The watch after `read`, with `system` on screen. Of the other Systems it
// keeps only the codes issued here. The same watch when nothing changed.
export const watchCodes = (
  watch: CodeWatch,
  { read, system }: { read: CollectorsRead; system: string | undefined },
): CodeWatch => {
  const next = new Map<string, CodeNotes>();
  for (const [name, notes] of watch) {
    if (name !== system && notes.waiting?.shown !== undefined) {
      next.set(name, notes.ended === undefined ? notes : { waiting: notes.waiting });
    }
  }
  if (system !== undefined) {
    const notes = nextNotes(watch.get(system) ?? {}, read, system);
    if (notes.ended !== undefined || notes.waiting !== undefined) {
      next.set(system, notes);
    }
  }
  const isSame =
    next.size === watch.size && [...next].every(([name, notes]) => watch.get(name) === notes);
  return isSame ? watch : next;
};

// The watch once the Hub issued a code from this page.
export const withIssued = (
  watch: CodeWatch,
  { answer: { change, pairingCode }, expiry }: { answer: PairingCodeIssued; expiry: CodeExpiry },
): CodeWatch =>
  new Map(watch).set(pairingCode.system, {
    waiting: {
      expiresAt: Date.parse(pairingCode.expiresAt),
      id: pairingCode.id,
      pairedBefore: Date.parse(change.at),
      replaces: pairingCode.paired,
      seen: false,
      shown: { expiry, value: pairingCode.code },
    },
  });

// The watch once the Hub answered a request to withdraw `id`. `over` leaves the
// code watched, so the next read can say what became of it.
export const withWithdrawal = (
  watch: CodeWatch,
  { fate, id, system }: { fate: 'over' | 'used' | 'withdrawn'; id: string; system: string },
): CodeWatch => {
  const waiting = watch.get(system)?.waiting;
  const keeps = waiting !== undefined && (fate === 'over' || waiting.id !== id);
  const ended: EndedCode = {
    asked: fate === 'withdrawn' ? 'done' : 'late',
    fate,
    id,
    replaces: waiting?.id === id && waiting.replaces,
  };
  return new Map(watch).set(system, notesOf(ended, keeps ? waiting : undefined));
};

// The System the page shows: the one the address names, also when only the
// page's own notes know it, else the one the page selects. `unpaired` is the
// one it unpaired last, which leaves the read when it had no history. One that a purge
// left nothing of stays on screen for as long as the page speaks of that purge.
export const shownSystem = (
  read: CollectorsRead,
  {
    selected,
    unpaired,
    watch,
  }: { selected: string | undefined; unpaired?: string | undefined; watch: CodeWatch },
): string | undefined => {
  const chosen = selection(read, selected)?.name;
  return selected !== undefined &&
    chosen !== selected &&
    (watch.has(selected) || unpaired === selected || purgeOf(read, selected) !== undefined)
    ? selected
    : chosen;
};

// What a new code for `system` would do, before it is issued.
export type CodeKind = 'again' | 'new' | 'replacement';

export const codeKind = (row: CollectorRow | undefined): CodeKind => {
  if (row === undefined) {
    return 'new';
  }
  return row.pairedAt === undefined ? 'again' : 'replacement';
};

// What became of a code, in words that also stand over the page. `isPaired` is whether the System holds a
// token now.
export const endedText = (
  { asked, fate, replaces }: EndedCode,
  { isPaired, system }: { isPaired: boolean; system: string },
): string => {
  const tokenStays = isPaired ? ' The token it has still works.' : '';
  switch (fate) {
    case 'used': {
      return asked === 'late'
        ? `Not withdrawn: a Collector had already used the code for ${system}.`
        : `A Collector used the code, so ${system} is paired${replaces ? ' with a new token' : ''}.`;
    }
    case 'replaced': {
      return asked === 'late'
        ? `Not withdrawn: a newer code for ${system} had already replaced that one.`
        : `A newer code for ${system} replaced that one, which no longer works.`;
    }
    case 'expired': {
      return `The code for ${system} expired unused.${tokenStays}`;
    }
    case 'withdrawn': {
      return asked === 'late'
        ? `The code for ${system} was already withdrawn.${tokenStays}`
        : `The code for ${system} is withdrawn.${tokenStays}`;
    }
    case 'over': {
      return `The code for ${system} was no longer waiting.`;
    }
    default: {
      const exhaustive: never = fate;
      return exhaustive;
    }
  }
};
