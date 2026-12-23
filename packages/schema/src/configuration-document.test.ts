import { expect, test } from 'bun:test';

import { ConfigurationDocumentSchema } from './configuration-document.ts';

const problems = (document: unknown) =>
  ConfigurationDocumentSchema.safeParse(document).error?.issues.map(({ message }) => message);

test('a document takes the tables of [conditions] in either part, for the fleet and a System', () => {
  const document = {
    initial: {
      conditions: { disk: { alert: 90 }, systems: { 'laptop-1': { disk: { alert: 95 } } } },
    },
    managed: { conditions: { cpu: { percent: 85 } } },
  };
  expect(ConfigurationDocumentSchema.parse(document)).toEqual(document);
  expect(ConfigurationDocumentSchema.parse({ managed: {} })).toEqual({ managed: {} });
});

test('a document with neither part, or with one setting in both, is refused with what is wrong', () => {
  expect(problems({})).toEqual([
    'Give an initial part, a managed part, or both. An empty managed part locks nothing.',
  ]);
  const both = { conditions: { disk: { alert: 90, note: 60 } } };
  expect(problems({ initial: both, managed: { conditions: { disk: { alert: 91 } } } })).toEqual([
    'Give conditions.disk.alert in one part, not both.',
  ]);
});

test.each([
  ['a part it does not know', { defaults: {}, managed: {} }],
  ['an area it does not know', { managed: { colours: {} } }],
  ['a limit it does not know', { managed: { conditions: { disk: { colour: 1 } } } }],
  ['a value that is not a number', { managed: { conditions: { disk: { alert: null } } } }],
  ['a name no System can have', { initial: { conditions: { systems: { 'bad.name': {} } } } }],
])('a document with %s is refused', (_, document) => {
  expect(problems(document)).toHaveLength(1);
});

test('a price override is one setting by its model, day and tier, whatever its place in a list', () => {
  const entry = { contextWindow: 1, input: 1, model: 'm', output: 1, validFrom: '2026-01-01' };
  const initial = { prices: { overrides: [entry] } };
  const tier = { prices: { overrides: [{ ...entry, promptOver: 200_000 }] } };
  expect(problems({ initial, managed: tier })).toBeUndefined();
  expect(
    problems({ initial, managed: { prices: { overrides: [...tier.prices.overrides, entry] } } }),
  ).toEqual(['Give prices.override.m@2026-01-01 in one part, not both.']);
});
