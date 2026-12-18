import { notFound } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';

import { database } from './database.ts';
import { parseSessionPageInput, readSessionPage } from './session-period.ts';

// One agent Session with the Vitals of its System over its span, and its share
// of the Agents period the page was opened from, when the address names one.
// Not found for a Session the Hub does not hold.
export const getSessionView = createServerFn({ method: 'GET' })
  .validator(parseSessionPageInput)
  .handler(async ({ data }) => {
    const page = await readSessionPage(await database(), { ...data, now: Date.now() });
    if (page === undefined) {
      throw notFound();
    }
    return page;
  });
