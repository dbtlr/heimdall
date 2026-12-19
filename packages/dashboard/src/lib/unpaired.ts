// Whether the overview shows the unpaired Systems, kept in the URL as the
// `unpaired` search parameter so a link shares it and a refresh keeps it.

// Whether a URL's search asks for the unpaired Systems: any value but false,
// so a bare `?unpaired` counts.
export const unpairedFromSearch = (search: Record<string, unknown>): boolean =>
  search.unpaired !== undefined && search.unpaired !== false && search.unpaired !== 'false';

// The link that shows or hides the unpaired Systems: "Show 2 unpaired Systems".
// Shown with none to list, as a URL can ask, it leads back instead.
export const unpairedLinkText = (count: number, shown: boolean): string => {
  if (shown && count === 0) {
    return 'Back to Home';
  }
  return `${shown ? 'Hide' : 'Show'} ${String(count)} unpaired System${count === 1 ? '' : 's'}`;
};

// What the overview has to show when it has no readings: no System paired
// and no history kept, which is first setup; no System paired but history kept
// from unpaired ones; or paired Systems that have yet to send a first Report,
// named so the page can point to them. Undefined once any paired System has
// been heard from.
export type EmptyFleet =
  | { kind: 'history' }
  | { kind: 'setup' }
  | { kind: 'waiting'; names: string[] };

export const emptyFleet = (
  lanes: readonly { lastSeenAt: number | undefined; name: string }[],
  unpairedCount: number,
): EmptyFleet | undefined => {
  if (lanes.length === 0) {
    return { kind: unpairedCount === 0 ? 'setup' : 'history' };
  }
  return lanes.every(({ lastSeenAt }) => lastSeenAt === undefined)
    ? { kind: 'waiting', names: lanes.map(({ name }) => name) }
    : undefined;
};
