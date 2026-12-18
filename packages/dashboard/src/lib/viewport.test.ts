import { expect, test } from 'bun:test';

import { DESKTOP_MEDIA, landingReads } from './viewport.ts';

test('the landing page reads Fleet from 1024 px, Home below it, and both while the width is unknown', () => {
  expect(landingReads(true)).toEqual({ board: true, home: false });
  expect(landingReads(false)).toEqual({ board: false, home: true });
  expect(landingReads(undefined)).toEqual({ board: true, home: true });
});

// The reads and the CSS must switch at the same width under every browser font
// size, so the query uses Tailwind's own `lg` value, which is in rem.
test("the layout query switches where Tailwind's lg does, in the same unit", async () => {
  const theme = await Bun.file(
    new URL('../../node_modules/tailwindcss/theme.css', import.meta.url),
  ).text();
  const lg = /--breakpoint-lg:\s*([^;]+);/u.exec(theme)?.[1];
  expect(lg).toBeDefined();
  expect(DESKTOP_MEDIA).toBe(`(width >= ${String(lg)})`);
});
