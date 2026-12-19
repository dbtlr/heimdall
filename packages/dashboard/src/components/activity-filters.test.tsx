import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { ActiveActivityFilters, SystemSelect } from './activity-filters.tsx';

test('each filter in force has its own remove button, and two add Clear all', () => {
  const html = renderToStaticMarkup(
    <ActiveActivityFilters kind="stop" onChange={() => undefined} system="server-1" />,
  );

  expect(html).toContain('aria-label="Remove Service stops filter"');
  expect(html).toContain('aria-label="Remove System server-1 filter"');
  expect(html).toContain('Clear all');
});

test('the System selector is named on screen and keeps a System with nothing to show readable', () => {
  const html = renderToStaticMarkup(
    <SystemSelect
      counts={{ 'server-1': 3 }}
      current={undefined}
      onChange={() => undefined}
      systems={['laptop-1', 'server-1']}
      unpaired={new Set(['laptop-1'])}
    />,
  );

  expect(html).toMatch(/<label[^>]*><span class="[^"]*">System<\/span>/u);
  expect(html).not.toContain('sr-only');
  expect(html).toContain('laptop-1, unpaired (0)');
});
