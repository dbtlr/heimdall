import type { CollectorsRead } from '../server/collectors-types.ts';

// Asking the Hub to end one pairing, and what came of it. `nothing` is a request
// that ended none: the Hub does not say why, so the page reads the System again.
// `unknown` is one the Hub did not answer, which its question says until a read shows
// that the System is unpaired.
export type Unpairing = {
  outcome: 'asked' | 'done' | 'nothing' | 'unknown';
  pairingId: string;
  system: string;
};

// What to say of it beside what `read` shows now, or undefined while the Hub is
// asked, or once a later pairing makes it old news. `failed` stands with a
// System still paired.
export const unpairingText = (
  { outcome, pairingId, system }: Unpairing,
  read: CollectorsRead,
): { kind: 'done' | 'failed' | 'unknown'; text: string } | undefined => {
  if (outcome === 'asked') {
    return undefined;
  }
  const row = read.collectors.find(({ name }) => name === system);
  const isOther = row?.pairingId !== undefined && row.pairingId !== pairingId;
  if (outcome === 'unknown') {
    return {
      kind: 'unknown',
      text: `The Hub did not answer, so this may or may not have unpaired ${system}. It is unpaired now.`,
    };
  }
  if (outcome === 'done') {
    if (isOther) {
      return undefined;
    }
    return {
      kind: 'done',
      text:
        row === undefined
          ? `${system} is unpaired. The Hub keeps ${read.purged.some(({ name }) => name === system) ? 'the transcripts it has under that name' : 'no history of it'}.`
          : `${system} is unpaired. Its history stays.`,
    };
  }
  if (isOther) {
    return {
      kind: 'failed',
      text: `Not unpaired: ${system} was paired again since. This is its new pairing.`,
    };
  }
  return {
    kind: 'done',
    text: `${system} was already unpaired, so nothing changed.`,
  };
};
