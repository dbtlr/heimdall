import { createServerFn } from '@tanstack/react-start';

import { database } from './database.ts';
import { jobsSearch } from './jobs-types.ts';
import { readJobs } from './jobs.ts';

// The Jobs page, read at the server's clock, with the selected job's runs
// when the request names a System and a job.
export const getJobs = createServerFn({ method: 'GET' })
  .validator((input: { job?: unknown; system?: unknown }) => {
    const { job, system } = jobsSearch(input);
    return { selection: job === undefined || system === undefined ? undefined : { job, system } };
  })
  .handler(async ({ data: { selection } }) =>
    readJobs(await database(), { now: Date.now(), selection }),
  );
