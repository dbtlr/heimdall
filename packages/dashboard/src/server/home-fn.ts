import { createServerFn } from '@tanstack/react-start';

import { validZone } from '../lib/agents-search.ts';
import { database } from './database.ts';
import { parseGlanceInput } from './fleet-overview.ts';
import { readHome } from './home.ts';

// What Home asks for: the unpaired Systems or not, and the viewer's time zone
// once it is known, which agent work is counted in.
const parseHomeInput = (input: unknown) => ({
  ...parseGlanceInput(input),
  timeZone:
    typeof input === 'object' && input !== null && 'timeZone' in input
      ? validZone(input.timeZone)
      : undefined,
});

// Home, with the unpaired Systems when asked for, read at the server's clock.
export const getHome = createServerFn({ method: 'GET' })
  .validator(parseHomeInput)
  .handler(async ({ data }) => readHome(await database(), { ...data, now: Date.now() }));
