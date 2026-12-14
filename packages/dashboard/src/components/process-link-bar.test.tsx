import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { ProcessLinkBar } from './process-link-bar.tsx';

const stretch = { candidates: 1, endedAt: 600_000, processId: 7, requests: 4, startedAt: 0 };

test('a linked stretch labels its Harness fill in the theme’s on-fill ink', () => {
  const html = renderToStaticMarkup(
    <ProcessLinkBar
      harness="claude-code"
      stretches={[{ ...stretch, link: 'linked', pid: 4242 }]}
      window={{ from: 0, to: 600_000 }}
    />,
  );
  expect(html).toMatch(/class="[^"]*text-on-fill[^"]*">pid 4242</u);
  expect(html).not.toContain('text-white');
});
