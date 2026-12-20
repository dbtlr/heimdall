import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { StatusLabel, statusInk } from './status-label.tsx';

test('a status shows its shared mark beside a visible word', () => {
  const html = renderToStaticMarkup(<StatusLabel mark="alert">Down 2 h</StatusLabel>);
  expect(html).toContain('<rect');
  expect(html).toContain('Down 2 h');
  expect(html).not.toContain('sr-only');
});

test('each level has readable ink, and evidence without a level stays muted', () => {
  expect(statusInk('alert')).toBe('text-status-critical-text');
  expect(statusInk('warning')).toBe('text-status-serious-text');
  expect(statusInk('note')).toBe('text-status-warning-text');
  expect(statusInk('cleared')).toBe('text-status-good-text');
  expect(statusInk('up')).toBe('text-status-good-text');
  expect(statusInk('unknown')).toBe('text-muted-foreground');
});

test('the word takes the given ink, so a quiet fact can stay muted beside a colored mark', () => {
  const html = renderToStaticMarkup(
    <StatusLabel className="text-muted-foreground" mark="note">
      Restarted
    </StatusLabel>,
  );
  expect(html).toContain('fill-status-warning');
  expect(html).toMatch(/class="[^"]*text-muted-foreground[^"]*"/u);
  expect(html).not.toContain('text-status-warning-text');
});

test('expected sleep shows the moon and an unpaired System a dashed ring, each with muted words', () => {
  const asleep = renderToStaticMarkup(<StatusLabel mark="asleep">Quiet since 07:12</StatusLabel>);
  expect(asleep).toContain('lucide-moon');
  expect(asleep).toContain('Quiet since 07:12');
  const unpaired = renderToStaticMarkup(<StatusLabel mark="unpaired">Unpaired</StatusLabel>);
  expect(unpaired).toContain('stroke-dasharray');
  expect(statusInk('asleep')).toBe('text-muted-foreground');
  expect(statusInk('unpaired')).toBe('text-muted-foreground');
});
