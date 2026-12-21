import { createServerFn } from '@tanstack/react-start';

import { validZone } from '../lib/agents-search.ts';
import { readCollectorsPage } from './collectors.ts';
import { database } from './database.ts';
import { isRange } from './fleet-overview-types.ts';
import type { Range } from './fleet-overview-types.ts';
import { field } from './hub-rows.ts';

// The selection, range, and viewer's zone a Collectors request asks for; the
// Collector process chart opens on 12 hours, and anything else reads as none.
export const parseCollectorsInput = (
  input: unknown,
): { range: Range; system: string | undefined; timeZone: string | undefined } => {
  const [system, range] = [field(input, 'system'), field(input, 'range')];
  return {
    range: isRange(range) ? range : '12h',
    system: typeof system === 'string' && system !== '' ? system : undefined,
    timeZone: validZone(field(input, 'timeZone')),
  };
};

// Every Collector and the selected one's own use, read at the server's clock.
export const getCollectors = createServerFn({ method: 'GET' })
  .validator(parseCollectorsInput)
  .handler(async ({ data }) => readCollectorsPage(await database(), { ...data, now: Date.now() }));
