import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { HubTableSection } from './hub-status.tsx';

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
