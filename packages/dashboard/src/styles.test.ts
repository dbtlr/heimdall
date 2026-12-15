import { describe, expect, test } from 'bun:test';

// The stylesheet's solid token values, read as the browser cascades them: Dusk
// on the root, Daylight on `html.light`, and the header's own ink on the plum
// bar whichever theme the page uses.
const css = (await Bun.file(new URL('styles.css', import.meta.url)).text()).replaceAll(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

const block = (selector: string): Record<string, string> => {
  for (const [, head = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    // The selector follows the last statement or block before it.
    if (head.split(';').at(-1)?.replaceAll(/\s+/gu, ' ').trim() === selector) {
      return Object.fromEntries(
        [...body.matchAll(/--([\w-]+):\s*([^;]+);/gu)].map(([, name = '', value = '']) => [
          name,
          value.trim(),
        ]),
      );
    }
  }
  throw new Error(`styles.css has no block for ${selector}`);
};

const dusk = block(':root, .bar-ink, .dark .tab-bar-ink');
const themes = {
  daylight: { ...dusk, ...block(':root.light') },
  dusk,
  header: { ...dusk, ...block('.bar-ink, .dark .tab-bar-ink') },
};
type Tokens = Record<string, string>;

// A token's solid color, following references to other tokens.
const hex = (tokens: Tokens, name: string): string => {
  const value = tokens[name];
  const reference = /^var\(--([\w-]+)\)$/u.exec(value ?? '')?.[1];
  if (reference !== undefined) {
    return hex(tokens, reference);
  }
  if (value === undefined || !/^#[\da-f]{6}$/iu.test(value)) {
    throw new Error(`--${name} is ${String(value)}, not a solid six-digit color`);
  }
  return value;
};

const luminance = (color: string) =>
  [1, 3, 5]
    .map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, index) => sum + [0.2126, 0.7152, 0.0722][index]! * v, 0);

const contrast = (tokens: Tokens, front: string, back: string) => {
  const [a, b] = [luminance(hex(tokens, front)), luminance(hex(tokens, back))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

// Every pair below `minimum`, named so a failure says which one.
const failing = (tokens: Tokens, fronts: string[], backs: string[], minimum: number) =>
  fronts.flatMap((front) =>
    backs
      .map((back) => ({ back, ratio: contrast(tokens, front, back) }))
      .filter(({ ratio }) => ratio < minimum)
      .map(({ back, ratio }) => `${front} on ${back}: ${ratio.toFixed(2)}:1`),
  );

const apart = (tokens: Tokens, a: string, b: string) => hex(tokens, a) !== hex(tokens, b);

const LEVELS = ['good', 'warning', 'serious', 'critical'];
const TEXT = ['foreground', 'muted-foreground', 'link', ...LEVELS.map((l) => `status-${l}-text`)];
const MARKS = [
  'plot',
  'hover-mark',
  'select',
  'ring',
  'chart-1',
  'chart-2',
  'chart-3',
  'harness-other',
  'chart-other',
  'series-1',
  'series-2',
  'series-3',
  'series-4',
  'series-5',
  'role-delegated',
  'review-1',
  'review-2',
  'review-3',
  'review-other',
  ...LEVELS.map((l) => `status-${l}`),
];
const SURFACES = ['background', 'card', 'popover'];

describe.each(['dusk', 'daylight'] as const)('%s', (theme) => {
  const tokens = themes[theme];

  test('ordinary text reaches 4.5:1 on every page surface', () => {
    expect(failing(tokens, TEXT, SURFACES, 4.5)).toEqual([]);
    expect(failing(tokens, ['foreground', 'muted-foreground'], ['secondary'], 4.5)).toEqual([]);
  });

  test('marks, plots, and focus reach 3:1 on every page surface', () => {
    expect(failing(tokens, MARKS, SURFACES, 3)).toEqual([]);
  });

  test('a label on a Harness fill reaches 4.5:1', () => {
    expect(
      failing(tokens, ['on-fill'], ['chart-1', 'chart-2', 'chart-3', 'harness-other'], 4.5),
    ).toEqual([]);
  });

  test('colors that must not be confused are distinct', () => {
    expect(apart(tokens, 'chart-3', 'harness-other')).toBe(true);
    expect(apart(tokens, 'series-2', 'review-1')).toBe(true);
    // The pin and Fable request ticks are both 1 px wide. The two palettes
    // separate them by 1.49:1 or more, in addition to the pin's halo.
    expect(contrast(tokens, 'select', 'series-2')).toBeGreaterThanOrEqual(1.49);
    expect(apart(tokens, 'role-delegated', 'series-1')).toBe(true);
    expect(apart(tokens, 'chart-3', 'muted-foreground')).toBe(true);
  });
});

test('the plum header keeps its own ink, the same in both themes', () => {
  const header = themes.header;
  const bar = ['bar', 'bar-end'];
  expect(failing(header, ['bar-wordmark', ...TEXT], bar, 4.5)).toEqual([]);
  expect(failing(header, ['foreground'], ['secondary'], 4.5)).toEqual([]);
  expect(failing(header, ['foreground', 'dim'], ['background'], 4.5)).toEqual([]);
  expect(failing(header, ['foreground', 'muted-foreground'], ['popover', 'accent'], 4.5)).toEqual(
    [],
  );
  expect(failing(header, ['ring', 'input', ...LEVELS.map((l) => `status-${l}`)], bar, 3)).toEqual(
    [],
  );
  // The plum header keeps its colors in both themes.
  for (const name of ['bar', 'bar-end', 'bar-wordmark']) {
    expect(hex(themes.daylight, name)).toBe(hex(themes.dusk, name));
  }
});

test('the hatch for an unknown review seat is drawn from shared tokens', () => {
  expect(dusk['review-unknown']).toContain('var(--review-hatch-stripe)');
  expect(dusk['review-unknown']).toContain('var(--review-hatch-gap)');
  for (const tokens of [themes.dusk, themes.daylight]) {
    expect(contrast(tokens, 'review-hatch-stripe', 'review-hatch-gap')).toBeGreaterThanOrEqual(3);
  }
});

test('the installed app’s chrome matches the plum header, and its splash the default theme', async () => {
  const manifest = (await Bun.file(
    new URL('../public/manifest.webmanifest', import.meta.url),
  ).json()) as { background_color: string; theme_color: string };
  expect(manifest.theme_color).toBe(hex(themes.dusk, 'bar'));
  expect(manifest.theme_color).toBe(hex(themes.daylight, 'bar'));
  // Dusk opens until More offers the choice (HMD-404).
  expect(manifest.background_color).toBe(hex(themes.dusk, 'background'));
});

test('the phone Services badge count has readable ink against its fill', () => {
  for (const tokens of [themes.daylight, themes.header]) {
    expect(contrast(tokens, 'primary-foreground', 'primary')).toBeGreaterThanOrEqual(4.5);
  }
});
