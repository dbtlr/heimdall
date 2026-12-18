import { expect, test } from 'bun:test';

import { REVIEW_HATCH } from './review-hatch.tsx';

test('the SVG hatch for an unknown review seat has the stylesheet hatch’s colors, stripe and period', async () => {
  const css = await Bun.file(new URL('../styles.css', import.meta.url)).text();
  const hatches = [...css.matchAll(/--review-unknown:\s*repeating-linear-gradient\(([^;]+)\);/gu)];
  expect(hatches.length).toBeGreaterThan(0);
  const { angleDeg, periodPx, stripePx } = REVIEW_HATCH;
  for (const [, gradient] of hatches) {
    expect(gradient?.replaceAll(/\s+/gu, ' ').trim()).toBe(
      `${String(angleDeg + 90)}deg, var(--review-hatch-stripe) 0 ${String(stripePx)}px, var(--review-hatch-gap) ${String(stripePx)}px ${String(periodPx)}px`,
    );
  }
});
