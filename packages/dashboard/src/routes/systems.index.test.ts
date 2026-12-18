import { expect, test } from 'bun:test';

import { isRedirect } from '@tanstack/react-router';

import { toFleet } from './systems.index.tsx';

// The redirect TanStack Router throws carries what it was built with on options.
type RedirectOptions = { options: { search: unknown; to: unknown } };

const redirectOf = (search: Record<string, unknown>): unknown => {
  try {
    toFleet({ search });
  } catch (error) {
    return error;
  }
  return undefined;
};

test('a /systems bookmark opens the landing page, keeping unpaired history when it asked for it', () => {
  for (const [search, expected] of [
    [{}, {}],
    [{ unpaired: true }, { unpaired: true }],
    [{ unpaired: '' }, { unpaired: true }],
    [{ unpaired: 'false' }, {}],
  ] as const) {
    const thrown = redirectOf(search);
    expect(isRedirect(thrown)).toBe(true);
    expect((thrown as RedirectOptions).options).toMatchObject({ to: '/' });
    expect((thrown as RedirectOptions).options.search).toEqual(expected);
  }
});
