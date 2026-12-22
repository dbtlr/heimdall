import { configuration } from '@loomcli/plugins/config';
import { toml } from '@loomcli/plugins/config/toml';
import { z } from 'zod';

// The keys of hub.toml. The scalar ones feed options through `configInput`
// links; the sections stay `unknown`. `conditions` and `delivery` are imported
// once into the stored Hub settings and have no effect after that, so their keys
// stay accepted (stored-settings.ts). `delivery_secrets` names files on this
// System, and `parseLocalSecrets` refuses a bad one without its values.
const hubFile = z.object({
  conditions: z.unknown().optional(),
  database: z
    .object({ insight_reader: z.string().optional(), url: z.string().optional() })
    .optional(),
  delivery: z.unknown().optional(),
  delivery_secrets: z.unknown().optional(),
  host: z.string().optional(),
  port: z.union([z.string(), z.number()]).optional(),
  prices: z.object({ overrides: z.string().optional(), source: z.string().optional() }).optional(),
});

// `strict` stops the binary with exit code 2, naming the key, on a key the
// schema does not declare or a value it rejects, instead of running on the
// default. A file that is not valid TOML stops it too.
// `plugin` goes in the Application; a Command that reads the file's sections
// declares `uses: [values]` and reads them as `provided.config`.
export const { plugin: configPlugin, values: configValues } = configuration({
  file: '.config/heimdall/hub.{toml,json}',
  formats: [toml],
  schema: hubFile,
  strict: true,
});

// Where each `serve` option is read from besides its flag: its environment
// variable and its key in hub.toml. `application.ts` declares the options
// with these, and `applied-settings.ts` reads them to record which one a
// value came from.
export const SERVE_INPUTS = {
  database: { env: 'HEIMDALL_DATABASE_URL', file: 'database.url', flag: 'database' },
  host: { env: 'HEIMDALL_HOST', file: 'host', flag: 'host' },
  'insight-reader': {
    env: 'HEIMDALL_INSIGHT_READER',
    file: 'database.insight_reader',
    flag: 'insight-reader',
  },
  port: { env: 'HEIMDALL_PORT', file: 'port', flag: 'port' },
  'price-overrides': {
    env: 'HEIMDALL_PRICE_OVERRIDES',
    file: 'prices.overrides',
    flag: 'price-overrides',
  },
  'price-source': { env: 'HEIMDALL_PRICE_SOURCE', file: 'prices.source', flag: 'price-source' },
} as const;

export type ServeInput = { readonly env: string; readonly file: string; readonly flag: string };
