import { z } from 'zod';

import { ConditionLimitSetSchema } from './conditions.ts';
import { DeliveryDocumentSchema } from './delivery-settings.ts';
import { overrideField, PricesDocumentSchema } from './prices.ts';
import { SYSTEM_NAME } from './report.ts';
import { RetentionDocumentSchema } from './retention-windows.ts';

// A configuration document: the Hub settings a provisioner wants
// (docs/reference/configuration.md#configuration-document). Each part holds one
// section for each area of Hub settings. Condition limits are written as hub.toml
// writes them.

const { clock, cpu, disk, memory, process, updates } = ConditionLimitSetSchema.shape;
const LimitTablesSchema = z.strictObject({
  clock: clock.partial().optional(),
  cpu: cpu.partial().optional(),
  disk: disk.partial().optional(),
  memory: memory.partial().optional(),
  process: process.partial().optional(),
  updates: updates.partial().optional(),
});
const SystemNameSchema = z.string().regex(SYSTEM_NAME);
const ConditionsSchema = LimitTablesSchema.extend({
  systems: z.record(SystemNameSchema, LimitTablesSchema).optional(),
});
const PartSchema = z.strictObject({
  conditions: ConditionsSchema.optional(),
  delivery: DeliveryDocumentSchema.optional(),
  prices: PricesDocumentSchema.optional(),
  retention: RetentionDocumentSchema.optional(),
});

// The key of every value below `value`, such as `conditions.disk.alert`.
const keysIn = (part: object = {}, path: readonly string[] = []): string[] =>
  Object.entries(part).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null
      ? keysIn(value, [...path, key])
      : [[...path, key].join('.')],
  );

// The settings a part names, each by its key. A price override is one setting, by
// what identifies it and not by its place in the list.
const settingsIn = ({ prices, ...part }: z.infer<typeof PartSchema> = {}): string[] => [
  ...keysIn(part),
  ...(prices?.source === undefined ? [] : ['prices.source']),
  ...(prices?.overrides ?? []).map((entry) => `prices.${overrideField(entry)}`),
];

export const ConfigurationDocumentSchema = z
  .strictObject({
    initial: PartSchema.optional().describe(
      'Starting values. Each applies where nothing was ever stored, or over an initial value of the same manager that nobody edited.',
    ),
    managed: PartSchema.optional().describe(
      'Every value this manager locks. A setting it locked before and leaves out here is released.',
    ),
  })
  .superRefine(({ initial, managed }, context) => {
    // An empty file is a mistake more often than a wish to release every lock.
    if (initial === undefined && managed === undefined) {
      context.addIssue({
        code: 'custom',
        message:
          'Give an initial part, a managed part, or both. An empty managed part locks nothing.',
      });
    }
    const locked = new Set(settingsIn(managed));
    for (const key of settingsIn(initial).filter((each) => locked.has(each))) {
      context.addIssue({
        code: 'custom',
        message: `Give ${key} in one part, not both.`,
      });
    }
  });
export type ConfigurationDocument = z.infer<typeof ConfigurationDocumentSchema>;
