import { createServerFn } from '@tanstack/react-start';

import type { ChangeCursor } from './access-types.ts';
import { readAccess } from './access.ts';
import { database } from './database.ts';
import { field } from './hub-rows.ts';

// Where the page of change records a request asks for starts; anything but a
// record's id and time is the first page.
export const parseAccessInput = (input: unknown): { after: ChangeCursor | undefined } => {
  const after = field(input, 'after');
  const [id, lastAt] = [field(after, 'id'), field(after, 'lastAt')];
  const known =
    typeof id === 'string' &&
    /^[1-9]\d{0,17}$/u.test(id) &&
    typeof lastAt === 'number' &&
    !Number.isNaN(new Date(lastAt).getTime());
  return { after: known ? { id, lastAt } : undefined };
};

// Who may change Hub state and what they changed, read at the server's clock.
export const getAccess = createServerFn({ method: 'GET' })
  .validator(parseAccessInput)
  .handler(async ({ data }) => readAccess(await database(), { ...data, now: Date.now() }));
