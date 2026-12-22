import { expect, test } from 'bun:test';

import { duration } from './duration.ts';

test('the validator accepts what parses, keeping the token, and rejects the rest with an example', () => {
  const schema = duration()['~standard'];

  expect(schema.validate('1h30m')).toEqual({ value: '1h30m' });
  const rejected = schema.validate('soon');
  expect(rejected).toEqual({
    issues: [expect.objectContaining({ message: expect.stringContaining('2h') })],
  });
});
