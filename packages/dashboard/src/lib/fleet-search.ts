// The Fleet page's address: which capped lists it shows whole, whether it
// lists the unpaired Systems, the viewer's zone, and the Systems section's
// view with Trends' pinned moment.

import { isFleetView } from '../server/fleet-board-types.ts';
import { pinFromSearch } from './activity-moment.ts';
import { validZone } from './agents-search.ts';
import { unpairedFromSearch } from './unpaired.ts';

const all = (value: unknown) => (value === 'all' ? ('all' as const) : undefined);

// `unpaired` is true or absent. `zone` is the viewer's time zone, which the
// page adds once the browser tells it, as the Agents page does; agent work is
// counted in it. `exceptions` and `disks` are `all` when Fleet lists that list
// whole. `view` is `trends` for Trends, else absent for the Systems rows, so
// an unknown view opens the default. `pin` and `pinOn` are Trends' pinned
// moment, as on Activity; the Systems rows keep none. The page has no range,
// so an older link that names one opens it as it is.
export const fleetSearch = (search: Record<string, unknown>) => {
  const view = isFleetView(search.view) && search.view !== 'systems' ? search.view : undefined;
  const pin = view === undefined ? undefined : pinFromSearch(search);
  return {
    disks: all(search.disks),
    exceptions: all(search.exceptions),
    pin: pin?.at,
    pinOn: pin?.system,
    unpaired: unpairedFromSearch(search) || undefined,
    view,
    zone: validZone(search.zone),
  };
};
