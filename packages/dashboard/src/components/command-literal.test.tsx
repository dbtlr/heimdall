import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { CommandLiteral } from './command-literal.tsx';

test('a command is a monospace literal that wraps between words, not inside them', () => {
  const html = renderToStaticMarkup(
    <CommandLiteral>journalctl -u nightly-backup.service -n 50</CommandLiteral>,
  );
  expect(html).toMatch(/^<code class="[^"]*font-mono/u);
  expect(html).toContain('whitespace-pre-wrap');
  expect(html).toContain('wrap-break-word');
  expect(html).not.toContain('break-all');
  expect(html).toContain('journalctl -u nightly-backup.service -n 50');
});
