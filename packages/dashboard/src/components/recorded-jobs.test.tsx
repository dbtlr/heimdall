import { expect, test } from 'bun:test';

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Recorded, RecordedJob } from '../server/system-detail-types.ts';
import { RecordedPanel } from './recorded-panel.tsx';
import { RailJobs } from './system-rail.tsx';

const NOW = Date.UTC(2026, 11, 14, 14);
const HOUR = 3_600_000;

const job = (name: string, more: Partial<RecordedJob> = {}): RecordedJob => ({
  latestRun: undefined,
  name,
  nextRunAt: undefined,
  open: [],
  schedule: [{ hour: 3, minute: 0 }],
  ...more,
});

// A job overdue before its first run, one not yet due, and one whose earlier
// run succeeded before it missed a deadline.
const RECORDED: Recorded = {
  applications: [],
  files: [],
  jobs: [
    job('first-backup', { open: ['job_overdue'] }),
    job('new-report'),
    job('nightly-backup', {
      latestRun: { exitStatus: 0, finished: NOW - 35 * HOUR + 120_000, started: NOW - 35 * HOUR },
      open: ['job_overdue'],
    }),
  ],
  services: [],
};

// Each job row's round dot and its visible words, from a rendered
// presentation.
const rows = (element: ReactElement) =>
  renderToStaticMarkup(element)
    .split('<li')
    .slice(1)
    .map((part) => ({
      dot: /class="([^"]*rounded-full[^"]*)"/u.exec(part)?.[1] ?? '',
      text: part.replaceAll(/<[^>]+>/gu, '').replace(/^[^>]*>/u, ''),
    }));

const PRESENTATIONS = {
  'Jobs rail card': <RailJobs now={NOW} recorded={RECORDED} />,
  'Records panel': <RecordedPanel now={NOW} recorded={RECORDED} system="server-1" />,
};

for (const [presentation, element] of Object.entries(PRESENTATIONS)) {
  test(`the ${presentation} warns about an overdue job before its first run and says no run is recorded`, () => {
    const [first, fresh, earlier] = rows(element);
    expect(first?.dot).toContain('bg-status-warning');
    expect(first?.text).toContain('first-backup');
    expect(first?.text).toContain('Daily at 03:00. No run recorded yet. Overdue.');

    expect(fresh?.dot).toContain('border-muted-foreground');
    expect(fresh?.text).toContain('Daily at 03:00. No run recorded yet.');
    expect(fresh?.text).not.toContain('Overdue');

    // Its words hold a time, which renders only once the browser's zone is
    // known, so the server markup shows only its mark.
    expect(earlier?.dot).toContain('bg-status-warning');
  });
}
