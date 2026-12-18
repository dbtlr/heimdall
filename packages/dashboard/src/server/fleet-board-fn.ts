import { createServerFn } from '@tanstack/react-start';

import { validZone } from '../lib/agents-search.ts';
import { database } from './database.ts';
import { readFleetBoard } from './fleet-board.ts';
import { parseGlanceInput } from './fleet-overview.ts';

// What the Fleet page asks for: the unpaired Systems or not, and the viewer's
// time zone once known, which agent work is counted in.
const parseFleetInput = (input: unknown) => ({
  ...parseGlanceInput(input),
  timeZone:
    typeof input === 'object' && input !== null && 'timeZone' in input
      ? validZone(input.timeZone)
      : undefined,
});

// The Fleet page's read at the server's clock.
export const getFleetBoard = createServerFn({ method: 'GET' })
  .validator(parseFleetInput)
  .handler(async ({ data }) => readFleetBoard(await database(), { ...data, now: Date.now() }));
