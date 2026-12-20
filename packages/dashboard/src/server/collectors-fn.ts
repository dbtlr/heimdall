import { createServerFn } from '@tanstack/react-start';

import { readCollectors } from './collectors.ts';
import { database } from './database.ts';

export const getCollectors = createServerFn({ method: 'GET' }).handler(async () =>
  readCollectors(await database(), Date.now()),
);
