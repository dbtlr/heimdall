import { createServerFn } from '@tanstack/react-start';

import { database } from './database.ts';
import { scaleSearch } from './scale-types.ts';
import { readScale } from './scale.ts';

export const getScale = createServerFn({ method: 'GET' })
  .validator(scaleSearch)
  .handler(async ({ data }) => readScale(await database(), { ...data, now: Date.now() }));
