import { isNotFound, isRedirect } from '@tanstack/react-router';

// What a page keeps when a refresh fails: the readings it already shows. A
// route's loader wrapped in `keepReadings` returns the data of the page on
// screen when a refresh of that same page fails, so the page stays as it was,
// mounted, with its focus and open panels, and the next refresh that succeeds
// replaces it. Each failure is recorded with when the page last read its data,
// for the line that says so. A page opened anew whose read fails still fails,
// and so does another address on the same route: another System or range is
// not the page on screen, though the router calls its load a stay.
//
// Only the browser keeps readings: its one router registers here. A server
// render always reads afresh.

type ShownMatch = {
  id: string;
  loaderData?: unknown;
  loaderDeps?: unknown;
  params: Readonly<Record<string, unknown>>;
  routeId: string;
  updatedAt: number;
};
type ShowingRouter = { state: { matches: readonly ShownMatch[] } };

let shownBy: ShowingRouter | undefined;

// Registers the browser's router, whose matches are the pages on screen.
export const keepReadingsOf = (router: ShowingRouter): void => {
  shownBy = router;
};

// The pages whose latest refresh failed, by match, with their route, the
// address each reads for, and when each last read its data. Replaced, never
// changed, so a snapshot compares by identity.
type Failure = { address: string; routeId: string; updatedAt: number };
let failures: ReadonlyMap<string, Failure> = new Map();
const listeners = new Set<() => void>();

const publish = (next: ReadonlyMap<string, Failure>) => {
  failures = next;
  for (const listener of listeners) {
    listener();
  }
};

export const refreshFailures = {
  snapshot: (): ReadonlyMap<string, Failure> => failures,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

// What a loader needs to know of its call: whether it refreshes the page on
// screen, and which route and address it reads for.
type LoaderCall = {
  abortController: AbortController;
  cause: 'enter' | 'preload' | 'stay';
  deps?: unknown;
  params: Readonly<Record<string, unknown>>;
  route: { fullPath: string; id: string };
};

// Whether the match on screen is the page this call reads: the same route,
// the same values for the params its own path names, and the same search it
// reads by. Every match carries the whole address's params, so the layout
// stays the page on screen while its pages change beneath it.
const pathParams = (call: LoaderCall) => call.route.fullPath.match(/(?<=\$)\w+/gu) ?? [];

const isShownAddress = (match: ShownMatch, call: LoaderCall) =>
  match.routeId === call.route.id &&
  pathParams(call).every((name) => match.params[name] === call.params[name]) &&
  JSON.stringify(match.loaderDeps) === JSON.stringify(call.deps);

// The address a call reads for, as isShownAddress compares it: the params its
// own path names and the search it reads by.
const addressOf = (call: LoaderCall) =>
  JSON.stringify([pathParams(call).map((name) => call.params[name]), call.deps]);

// Whether a route's readings on screen are kept from a failed refresh.
export const readingsKept = (routeId: string): boolean =>
  [...failures.values()].some((failure) => failure.routeId === routeId);

// A read that succeeds ends the failures recorded for its address, looked up
// by route and address rather than by the matches on screen: a page opened
// again reads before it is shown, under the match id its failure was recorded
// with. Another System or range on the same route keeps its own failure, so
// Back to it during an outage still dates its readings from when they were read.
const forget = (call: LoaderCall) => {
  const address = addressOf(call);
  const ended = ([, failure]: [string, Failure]) =>
    failure.routeId === call.route.id && failure.address === address;
  if ([...failures].some(ended)) {
    publish(new Map([...failures].filter((entry) => !ended(entry))));
  }
};

export const keepReadings =
  <Call, Data>(load: (call: Call) => Data | Promise<Data>) =>
  async (call: Call & LoaderCall): Promise<Data> => {
    try {
      const data = await load(call);
      forget(call);
      return data;
    } catch (error) {
      const shown =
        call.cause === 'stay' &&
        !call.abortController.signal.aborted &&
        !isNotFound(error) &&
        !isRedirect(error)
          ? shownBy?.state.matches.find((match) => isShownAddress(match, call))
          : undefined;
      if (shown === undefined || !('loaderData' in shown)) {
        throw error;
      }
      if (!failures.has(shown.id)) {
        publish(
          new Map([
            ...failures,
            [
              shown.id,
              { address: addressOf(call), routeId: shown.routeId, updatedAt: shown.updatedAt },
            ],
          ]),
        );
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the match on screen is this route's, so its data is what this loader returns.
      return shown.loaderData as Data;
    }
  };
