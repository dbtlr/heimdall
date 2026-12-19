import { createServerFn } from '@tanstack/react-start';

import { validZone } from '../lib/agents-search.ts';
import { database } from './database.ts';
import { isFleetView } from './fleet-board-types.ts';
import { readFleetBoard } from './fleet-board.ts';
import { parseGlanceInput } from './fleet-overview.ts';
import { field } from './hub-rows.ts';

// What the Fleet page asks for: the unpaired Systems or not, the viewer's time
// zone once known, which agent work is counted in, and whether to list every
// exception or disk outlook rather than the first few, and the Systems
// section's view, which is the Systems rows unless it names Trends.
export const parseFleetInput = (input: unknown) => {
  const all = field(input, 'all');
  const view = field(input, 'view');
  return {
    ...parseGlanceInput(input),
    all: { disks: field(all, 'disks') === true, exceptions: field(all, 'exceptions') === true },
    timeZone: validZone(field(input, 'timeZone')),
    view: isFleetView(view) ? view : ('systems' as const),
  };
};

// The Fleet page's read at the server's clock.
export const getFleetBoard = createServerFn({ method: 'GET' })
  .validator(parseFleetInput)
  .handler(async ({ data }) => readFleetBoard(await database(), { ...data, now: Date.now() }));
