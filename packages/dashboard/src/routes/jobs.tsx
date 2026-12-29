import { createFileRoute, Link } from '@tanstack/react-router';
import type { SearchSchemaInput } from '@tanstack/react-router';

import { MissingJob, SelectedJob } from '../components/job-runs.tsx';
import { jobKey, JobsList } from '../components/jobs-list.tsx';
import { jobsSummary } from '../lib/jobs.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';
import { useOpenedPage } from '../lib/use-opened-page.ts';
import { getJobs } from '../server/jobs-fn.ts';
import { jobsSearch } from '../server/jobs-types.ts';

export const Route = createFileRoute('/jobs')({
  component: JobsPage,
  head: titled('Jobs'),
  // Annotated, because Router infers `deps` only from a `loaderDeps` written first, which key order forbids.
  loader: keepReadings(({ deps }: { deps: ReturnType<typeof jobsSearch> }) =>
    getJobs({ data: deps }),
  ),
  loaderDeps: ({ search }) => search,
  validateSearch: (search: { job?: unknown; system?: unknown } & SearchSchemaInput) =>
    jobsSearch(search),
});

// Every job a paired System's provisioner recorded, failing first, then
// overdue, with its last runs and when it is next due. With a job selected,
// as View runs opens it, that job's runs lead and the other jobs follow.
function JobsPage() {
  const { jobs, now, selection } = Route.useLoaderData();
  const selected =
    selection?.found === true
      ? jobs.find(({ name, system }) => system === selection.system && name === selection.job)
      : undefined;
  const opened = useOpenedPage(
    selection === undefined ? false : jobKey({ name: selection.job, system: selection.system }),
  );
  const others = selected === undefined ? jobs : jobs.filter((job) => job !== selected);
  return (
    <main className={`${contentFrame('wide')} pb-8`}>
      <header className="flex flex-wrap items-end justify-between gap-x-4 pt-5 pb-4 sm:pt-6">
        <div>
          <h1 className="text-2xl font-semibold">Jobs</h1>
          <p className="text-sm text-muted-foreground">{jobsSummary(jobs)}</p>
        </div>
        {selection !== undefined && (
          <Link
            activeOptions={{ exact: true }}
            className="inline-flex min-h-11 items-center text-[13px] font-medium text-primary hover:underline"
            // The focus goes to the job's link, and the page scrolls only as far as that.
            resetScroll={false}
            search={{}}
            to="/jobs"
          >
            Show all jobs
          </Link>
        )}
      </header>
      {selection !== undefined && (
        <div {...opened.page} className="mb-6">
          {selected !== undefined && selection.found ? (
            <SelectedJob job={selected} key={jobKey(selected)} now={now} runs={selection.runs} />
          ) : (
            <MissingJob jobs={jobs} selection={selection} />
          )}
        </div>
      )}
      {selected !== undefined && others.length > 0 && (
        <h2 className="mb-2 text-base font-semibold">Other jobs</h2>
      )}
      {jobs.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          No job is recorded on a paired System.
        </p>
      ) : (
        others.length > 0 && (
          <div {...opened.list}>
            <JobsList jobs={others} legend={selected === undefined} now={now} />
          </div>
        )
      )}
    </main>
  );
}
