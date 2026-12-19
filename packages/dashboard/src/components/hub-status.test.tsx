import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { HubStatusContent, HubTableSection } from './hub-status.tsx';

// Inter's tabular hyphen spreads a name such as server-1, so the first column,
// which names the row, keeps proportional figures; readings align.
test('only the reading columns use tabular figures', () => {
  const html = renderToStaticMarkup(
    <HubTableSection
      table={{
        columns: ['System', 'Load evaluated through'],
        notes: [],
        rows: [[['server-1'], ['04:15']]],
        title: 'Evaluation',
      }}
    />,
  );
  const cells = [...html.matchAll(/<td class="([^"]*)"/gu)].map(([, className]) => className);
  expect(cells).toHaveLength(2);
  expect(cells[0]).not.toContain('tabular-nums');
  expect(cells[1]).toContain('tabular-nums');
  expect(html).not.toMatch(/<tbody[^>]*tabular-nums/u);
});

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, ' ').replaceAll(/\s+/gu, ' ');

// Each part's state and the page's verdict read in words beside the shared
// marks, so they read without color.
test('each Hub part and the verdict state their status in words beside its mark', () => {
  const html = renderToStaticMarkup(
    <HubStatusContent
      status={{
        checks: [
          { detail: [], part: 'Intake', state: 'ok', text: ['Reports arrive.'] },
          { detail: [], part: 'Alert delivery', state: 'warning', text: ['Failing.'] },
          { detail: [], part: 'Storage', state: 'unknown', text: ['Not measured yet.'] },
        ],
        details: [],
        down: undefined,
        runtime: 'recorded',
        tables: [],
        version: '1.0.0',
      }}
    />,
  );
  const checklist = /aria-label="Hub health checklist"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  expect(text(checklist)).toContain('Intake Current');
  expect(text(checklist)).toContain('Alert delivery Needs a look');
  expect(text(checklist)).toContain('Storage Unknown');
  expect(checklist).toContain('fill-status-serious');
  expect(checklist).toContain('stroke-muted-foreground');
  expect(checklist).not.toMatch(/<span[^>]*aria-label="(?:ok|warning|unknown)"/u);
  // The verdict carries the warning mark beside its words.
  const header = html.slice(0, html.indexOf('Hub health checklist'));
  expect(header).toMatch(/fill-status-serious[\s\S]*1 needs a look/u);
});
