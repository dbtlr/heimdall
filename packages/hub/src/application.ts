import {
  DELIVERY_LOCKS,
  LIMIT_FIELDS,
  overrideField,
  readDisplayName,
  readOverrideField,
  RECORD_NAME,
  RETENTION_FIELDS,
  SOURCE_NAME,
  SYSTEM_NAME,
} from '@heimdall/schema';
import { listenHostCheck, listenPortCheck, serviceCommand } from '@heimdall/service';
import { Application, Command } from '@loomcli/core';
import { configInput } from '@loomcli/plugins/config/extension';
import { help } from '@loomcli/plugins/help';
import { verbose } from '@loomcli/plugins/verbose';
import { version } from '@loomcli/plugins/version';
import { createValidator, date, integer, text, url } from '@loomcli/validators';

import {
  accessApproveAction,
  accessClientsAction,
  accessDevicesAction,
  accessRevokeAction,
  accessRevokeClientAction,
} from './access-commands.ts';
import { configPlugin, configValues, SERVE_INPUTS } from './configuration.ts';
import { deliverySetAction, deliveryTestAction } from './delivery-commands.ts';
import { duration } from './duration.ts';
import { INSIGHT_READER_ROLE } from './insight-reader.ts';
import { pairAction, unpairAction } from './pair-commands.ts';
import { pricesOverrideAction, pricesSourceAction, pricesUpdateAction } from './price-commands.ts';
import { purgeServiceAction, purgeSystemAction } from './purge-commands.ts';
import { serveAction } from './serve.ts';
import {
  settingsApplyAction,
  settingsExportAction,
  settingsReleaseAction,
  settingsSetAction,
  settingsShowAction,
} from './settings-commands.ts';
import { silenceAction } from './silence-commands.ts';
import { deleteTranscriptsAction, showTranscriptAction } from './transcript-commands.ts';
import { HUB_VERSION, versionPostfix } from './version.ts';

// SIGTERM from systemd and SIGINT from a terminal cancel `serve`, and it gets
// this long to finish its running jobs, stop listening, and close its database
// connections before the signal ends the process. Loom's default of 500 ms can
// cut that short.
const shutdown = { timeout: 10_000 };

// The database every command opens, from its flag, then its variable, then
// `[database] url` in the configuration file, where Fleet's secret path reaches it.
const database = {
  description: 'PostgreSQL connection URL.',
  env: SERVE_INPUTS.database.env,
  extensions: [configInput({ path: SERVE_INPUTS.database.file })],
  required: true,
  type: 'string',
  validate: url({ protocols: ['postgres', 'postgresql'] }),
} as const;

// The price overrides file and the price source, which only the Hub's first start
// imports. After that they stay accepted and have no effect, whatever they hold, so
// nothing here checks them (price-settings.ts).
const priceOverrides = {
  description:
    'JSON file of dated model prices, which the Hub imports once as its stored overrides.',
  env: SERVE_INPUTS['price-overrides'].env,
  extensions: [configInput({ path: SERVE_INPUTS['price-overrides'].file })],
  type: 'string',
} as const;
const priceSource = {
  description:
    'URL of the price list to fetch from, or off, which the Hub imports once as its stored price source.',
  env: SERVE_INPUTS['price-source'].env,
  extensions: [configInput({ path: SERVE_INPUTS['price-source'].file })],
  type: 'string',
} as const;

// Each `serve` setting comes from its flag, then its variable, then the
// configuration file.
export const serve = new Command('serve', {
  description: 'Accept Reports and transcripts from Collectors.',
  uses: [configValues],
})
  .option('database', database)
  .option('host', {
    default: '127.0.0.1',
    description: 'Address to listen on.',
    env: SERVE_INPUTS.host.env,
    extensions: [configInput({ path: SERVE_INPUTS.host.file })],
    type: 'string',
    validate: listenHostCheck,
  })
  .option('port', {
    default: '8080',
    description: 'TCP port to listen on; 0 picks a free one.',
    env: SERVE_INPUTS.port.env,
    extensions: [configInput({ path: SERVE_INPUTS.port.file })],
    type: 'string',
    validate: listenPortCheck,
  })
  .option('price-overrides', priceOverrides)
  .option('price-source', priceSource)
  // The role the provisioner creates to read the insight views, and nothing
  // else. Unset, serve grants no role anything.
  .option('insight-reader', {
    description:
      'PostgreSQL role to let read the insight views as serve starts. The provisioner creates it.',
    env: SERVE_INPUTS['insight-reader'].env,
    extensions: [configInput({ path: SERVE_INPUTS['insight-reader'].file })],
    type: 'string',
    validate: text({
      message: 'Use a lowercase PostgreSQL role name, such as heimdall_insight.',
      pattern: INSIGHT_READER_ROLE,
    }),
  })
  .action(serveAction);

// The System a `pair`, `unpair`, `silence`, or `purge` names, by Fleet's System name rule.
const system = {
  description: 'The Fleet System name, such as laptop-1.',
  required: true,
  validate: text({ message: 'Use a Fleet System name, such as laptop-1.', pattern: SYSTEM_NAME }),
} as const;

export const pair = new Command('pair', {
  description:
    'Issue a Pairing code for a System. On that System, heimdall-collector pair <code> redeems it. With --withdraw, withdraw the code it has waiting.',
})
  .argument('system', system)
  .option('withdraw', {
    description:
      'Withdraw the Pairing code the System has waiting. A paired System keeps its token.',
    type: 'boolean',
  })
  .option('database', database)
  .action(pairAction);

export const unpair = new Command('unpair', {
  description: "Revoke a System's token and any pending Pairing code. Its history stays.",
})
  .argument('system', system)
  .option('database', database)
  .action(unpairAction);

export const silence = new Command('silence', {
  description:
    'Hold alert delivery for a System for a time, such as --for 2h. Its Conditions stay on the dashboard. With no System, list the silences; with --clear, end one.',
})
  .argument('system', { ...system, required: false })
  .option('for', {
    description: 'How long to hold delivery: days, hours, and minutes, such as 30m, 2h, or 1d12h.',
    type: 'string',
    validate: duration(),
  })
  .option('clear', {
    description: "End the System's silence, so delivery resumes.",
    type: 'boolean',
  })
  .option('database', database)
  .action(silenceAction);

export const purgeSystem = new Command('system', {
  description:
    'Delete everything the Hub holds for an unpaired System. Its transcripts stay unless --transcripts.',
})
  .argument('system', system)
  .option('transcripts', {
    description: "Delete the System's transcripts and the Session insight derived from them too.",
    type: 'boolean',
  })
  .option('database', database)
  .action(purgeSystemAction);

export const purgeService = new Command('service', {
  description:
    "Delete a forgotten Service's stops and Conditions with their Timeline from one System. The System must no longer record it.",
})
  .argument('system', system)
  .argument('service', {
    description: 'The Service, as its record names it, such as web.',
    required: true,
    validate: text({ message: 'Use a record name, such as web.', pattern: RECORD_NAME }),
  })
  .option('database', database)
  .action(purgeServiceAction);

const purge = new Command('purge', {
  description: 'Delete what the Hub holds for something retired.',
})
  .command(purgeSystem)
  .command(purgeService);

export const deleteTranscripts = new Command('delete', {
  description:
    'Delete whole generations of transcripts that match every filter given. A path whose every generation is deleted is refused from then on.',
})
  .option('system', {
    description: 'Only the transcripts of this System.',
    type: 'string',
    validate: text({ message: 'Use a Fleet System name, such as laptop-1.', pattern: SYSTEM_NAME }),
  })
  .option('source', {
    description: 'Only the transcripts of this source, such as claude-code, on any System.',
    type: 'string',
    validate: text({ message: 'Use a source name, such as claude-code.', pattern: SOURCE_NAME }),
  })
  .option('before', {
    description:
      'Only generations last uploaded before the start of this day in UTC, such as 2026-01-01.',
    type: 'string',
    validate: date(),
  })
  .option('dry-run', {
    description: 'Say what would be deleted, and delete nothing.',
    type: 'boolean',
  })
  .option('database', database)
  .action(deleteTranscriptsAction);

export const showTranscript = new Command('show', {
  description:
    "Print raw JSONL transcript lines: a Session's with --session, a request's with --request, or a generation's or the line at a locator with --generation.",
})
  .option('system', {
    description: 'The System the transcript is from. A Session or a request needs it.',
    type: 'string',
    validate: text({ message: 'Use a Fleet System name, such as laptop-1.', pattern: SYSTEM_NAME }),
  })
  .option('source', {
    description:
      'The source the transcript is from, such as claude-code. A Session or a request needs it.',
    type: 'string',
    validate: text({ message: 'Use a source name, such as claude-code.', pattern: SOURCE_NAME }),
  })
  .option('session', {
    description: "The Session's id, as the insight views name it. Prints its main conversation.",
    type: 'string',
    validate: text({ minLength: 1 }),
  })
  .option('agent', {
    description: "With --session, prints this subagent's transcript instead.",
    type: 'string',
    validate: text({ minLength: 1 }),
  })
  .option('request', {
    description:
      "A request's id, as the insight views name it. Prints every line of it, as its Harness's parser reads them.",
    type: 'string',
    validate: text({ minLength: 1 }),
  })
  .option('path', {
    description: 'With --generation, the path within the source the generation must be of.',
    type: 'string',
    validate: text({ minLength: 1 }),
  })
  .option('generation', {
    description: 'The generation a locator names. Alone, prints the whole generation.',
    type: 'string',
    validate: integer({ min: 1 }),
  })
  .option('offset', {
    description: "With --generation, the locator's byte offset. Prints the line that starts there.",
    type: 'string',
    validate: integer({ min: 0 }),
  })
  .option('database', database)
  .action(showTranscriptAction);

const transcripts = new Command('transcripts', {
  description: 'Manage the archive of agent Session transcripts.',
})
  .command(showTranscript)
  .command(deleteTranscripts);

export const deliveryTest = new Command('test', {
  description:
    "Send one low-priority test message through the stored delivery channel, to check that alerts can reach a phone. A message that gets through ends the dashboard's delivery failing status.",
  uses: [configValues],
})
  .option('database', database)
  .action(deliveryTestAction);

// Where a command reads a secret from. A secret is never an argument, which other
// processes on the System can see.
const secretFrom = (what: string) =>
  ({
    description: `Read the ${what} from this file once and store it sealed. - asks for it, or reads standard input.`,
    type: 'string',
    validate: text({ minLength: 1 }),
  }) as const;

export const deliverySet = new Command('set', {
  description:
    'Change how the Hub delivers alerts: the ntfy server, topic, and access token, the dashboard address in each message, and whether delivery is on. What you leave out stays. The running Hub uses it within seconds.',
  uses: [configValues],
})
  .option('server', {
    description:
      'The ntfy server, such as https://ntfy.example. A new one needs the topic again, and the token if one is set.',
    type: 'string',
  })
  .option('topic-from', secretFrom('topic'))
  .option('token-from', secretFrom('access token'))
  .option('topic-local-file', {
    description:
      'Take the topic from the file that topic_file under [delivery_secrets] names, each time the Hub sends.',
    type: 'boolean',
  })
  .option('token-local-file', {
    description:
      'Take the access token from the file that token_file under [delivery_secrets] names, each time the Hub sends.',
    type: 'boolean',
  })
  .option('remove-token', { description: 'Remove the access token.', type: 'boolean' })
  .option('dashboard', {
    description: 'The dashboard address that each message links to.',
    type: 'string',
  })
  .option('on', { description: 'Turn delivery on.', type: 'boolean' })
  .option('off', {
    description: 'Turn delivery off. The channel stays stored.',
    type: 'boolean',
  })
  .option('database', database)
  .action(deliverySetAction);

const delivery = new Command('delivery', {
  description: 'Set up and check how the Hub delivers alerts.',
})
  .command(deliverySet)
  .command(deliveryTest);

export const accessApprove = new Command('approve', {
  description:
    'Issue an approval code. A browser that enters it on the dashboard can change Hub state until it is revoked.',
})
  .option('database', database)
  .action(accessApproveAction);

export const accessDevices = new Command('devices', {
  description: 'List the approved devices by id and name.',
})
  .option('database', database)
  .action(accessDevicesAction);

export const accessRevoke = new Command('revoke', {
  description: 'Revoke an approved device. The Hub refuses its next request.',
})
  .argument('id', {
    description: "The device's id, as access devices lists it.",
    required: true,
    validate: integer({ min: 1 }),
  })
  .option('database', database)
  .action(accessRevokeAction);

export const accessClients = new Command('clients', {
  description: 'List the clients by id and name, with the changes each is granted.',
})
  .option('database', database)
  .action(accessClientsAction);

export const accessRevokeClient = new Command('revoke-client', {
  description: 'Revoke a client. The Hub refuses its next request.',
})
  .argument('id', {
    description: "The client's id, as access clients lists it.",
    required: true,
    validate: integer({ min: 1 }),
  })
  .option('database', database)
  .action(accessRevokeClientAction);

const access = new Command('access', {
  description: 'Approve and revoke the browsers that can change Hub state, and revoke clients.',
})
  .command(accessApprove)
  .command(accessDevices)
  .command(accessRevoke)
  .command(accessClients)
  .command(accessRevokeClient);

export const pricesUpdate = new Command('update', {
  description:
    'Load the bundled prices and the stored overrides, as the running Hub does, then fetch the stored price list and add the prices it changes.',
  uses: [configValues],
})
  .option('database', database)
  .option('price-overrides', priceOverrides)
  .option('price-source', priceSource)
  .action(pricesUpdateAction);

export const pricesSource = new Command('source', {
  description:
    'Store where the Hub fetches list prices from. The running Hub fetches from it within seconds. Off keeps the prices already fetched.',
})
  .argument('source', {
    description:
      "litellm for LiteLLM's public list, the http or https address of another list in its format, or off.",
    required: true,
    validate: text({ minLength: 1 }),
  })
  .option('database', database)
  .action(pricesSourceAction);

const dollars = (what: string) =>
  ({
    description: `Price of ${what}, in dollars per million tokens.`,
    type: 'string',
    validate: createValidator({
      parse: (raw) => {
        const value = raw.trim() === '' ? Number.NaN : Number(raw);
        return Number.isFinite(value)
          ? { value }
          : { issues: [{ message: 'Use a number of dollars, such as 2.5.' }] };
      },
    }),
  }) as const;

export const pricesOverride = new Command('override', {
  description:
    'Store a dated price for one model, which wins over fetched and bundled prices of its prompt tier, or with --remove take it away. It replaces the override of the same day and tier. The running Hub uses it within seconds.',
})
  .argument('model', {
    description: 'The exact model id, without a -YYYYMMDD suffix.',
    required: true,
    validate: text({ minLength: 1 }),
  })
  .option('from', {
    description: 'The first UTC day it applies, such as 2026-07-01.',
    required: true,
    type: 'string',
    validate: text({ minLength: 1 }),
  })
  .option('over', {
    description:
      'Applies only to prompts over this many tokens, such as 200000. Without it, to every prompt.',
    type: 'string',
    validate: integer({ min: 1 }),
  })
  .option('input', dollars('input'))
  .option('output', dollars('output'))
  .option('cache-read', dollars('cache reads'))
  .option('cache-write-5m', dollars('5-minute cache writes, or ones that give no time'))
  .option('cache-write-1h', dollars('1-hour cache writes'))
  .option('context-window', {
    description: "The model's context window, in tokens.",
    type: 'string',
    validate: integer({ min: 1 }),
  })
  .option('remove', {
    description: 'Remove the override of that day and tier.',
    type: 'boolean',
  })
  .option('database', database)
  .action(pricesOverrideAction);

const prices = new Command('prices', {
  description: 'Keep the list prices Session insight costs requests at.',
})
  .command(pricesUpdate)
  .command(pricesSource)
  .command(pricesOverride);

export const settingsShow = new Command('show', {
  description:
    'Show the stored Condition limits, delivery settings, prices, and retention windows, where each came from, and whether the Hub that started last recorded that it uses them. A topic or token is only set or not.',
  uses: [configValues],
})
  .option('database', database)
  .action(settingsShowAction);

export const settingsExport = new Command('export', {
  description:
    'Print the stored settings as the [conditions], [delivery], and [prices] tables of hub.toml, which an older Hub reads. The topic, the token, and the retention windows are left out.',
  uses: [configValues],
})
  .option('overrides', {
    description:
      'Print the stored price overrides alone, as the JSON file that overrides under [prices] names.',
    type: 'boolean',
  })
  .option('database', database)
  .action(settingsExportAction);

// The names of the two retention windows on the command line.
const RETENTION_NAMES = RETENTION_FIELDS.map((field) => `retention.${field}`);
const retentionField = (raw: string) =>
  RETENTION_FIELDS.find((each) => raw === `retention.${each}`);

// One Condition limit or retention window, as `settings set` takes it.
const settable = {
  description:
    'The limit, as its kind and field, such as disk.alert, or a retention window, such as retention.rawVitalsDays.',
  required: true,
  validate: createValidator({
    parse: (raw) => {
      const field = retentionField(raw);
      if (field !== undefined) {
        return { value: { area: 'retention' as const, field } };
      }
      return LIMIT_FIELDS.includes(raw)
        ? { value: { area: 'conditions' as const, field: raw } }
        : {
            issues: [
              { message: `Use one of ${[...LIMIT_FIELDS, ...RETENTION_NAMES].join(', ')}.` },
            ],
          };
    },
  }),
} as const;

export const settingsSet = new Command('set', {
  description:
    'Store one Condition limit, such as disk.alert 92, for the fleet or with --system for one System, or one retention window in days, such as retention.rawVitalsDays 30. The running Hub uses it within seconds. A shorter window deletes history, so it shows what goes and asks first.',
  uses: [configValues],
})
  .argument('setting', settable)
  .argument('value', {
    description: 'The new value, in the unit of the limit, or whole days for a retention window.',
    required: false,
    validate: createValidator({
      parse: (raw) => {
        const value = raw.trim() === '' ? Number.NaN : Number(raw);
        return Number.isFinite(value)
          ? { value }
          : { issues: [{ message: 'Use a number, such as 92 or 0.75.' }] };
      },
    }),
  })
  .option('system', {
    description: "Set this System's own limit instead of the fleet default.",
    type: 'string',
    validate: text({ message: 'Use a Fleet System name, such as laptop-1.', pattern: SYSTEM_NAME }),
  })
  .option('clear', {
    description:
      'Clear it, so a System inherits the fleet default, and the fleet default or a retention window is the built-in one.',
    type: 'boolean',
  })
  .option('yes', {
    description: 'Shorten a retention window without asking, for use in a script.',
    type: 'boolean',
  })
  .option('database', database)
  .action(settingsSetAction);

export const settingsApply = new Command('apply', {
  description:
    'Apply a configuration document: initial values that give way to edits, and managed values that stay locked. All of it applies, or none. The running Hub uses it within seconds.',
  uses: [configValues],
})
  .argument('file', {
    description: 'The document, as TOML, or as JSON when its name ends in .json.',
    required: true,
    validate: text({ minLength: 1 }),
  })
  .option('manager', {
    description:
      'The name to apply it under, which holds the locks. A client of that name is the same manager.',
    required: true,
    type: 'string',
    validate: createValidator({
      parse: (raw) => {
        const name = readDisplayName(raw);
        return name === undefined
          ? { issues: [{ message: 'Use a name of 1 to 40 characters, such as fleet-1.' }] }
          : { value: name };
      },
    }),
  })
  .option('shorten-retention', {
    description:
      'Let the document shorten a retention window, which deletes history. Without it, such a document is refused.',
    type: 'boolean',
  })
  .option('database', database)
  .action(settingsApplyAction);

// What `settings release` takes: a limit, or a setting of delivery, prices, or retention
// by its area, as `settings show` names it.
const OVERRIDE_EXAMPLE = `prices.${overrideField({ model: 'example-model', validFrom: '2026-07-01' })}`;
const lockable = {
  description: `The setting, such as disk.alert, ${DELIVERY_LOCKS.map((field) => `delivery.${field}`).join(', ')}, prices.source, ${RETENTION_NAMES.join(', ')}, or ${OVERRIDE_EXAMPLE}.`,
  required: true,
  validate: createValidator({
    parse: (raw) => {
      const field = DELIVERY_LOCKS.find((each) => raw === `delivery.${each}`);
      if (field !== undefined) {
        return { value: { area: 'delivery' as const, field } };
      }
      const price = raw.startsWith('prices.') ? raw.slice('prices.'.length) : '';
      if (price === 'source' || readOverrideField(price) !== undefined) {
        return { value: { area: 'prices' as const, field: price } };
      }
      const window = retentionField(raw);
      if (window !== undefined) {
        return { value: { area: 'retention' as const, field: window } };
      }
      return LIMIT_FIELDS.includes(raw)
        ? { value: { area: 'conditions' as const, field: raw } }
        : {
            issues: [
              {
                message: `Use a limit such as disk.alert, one of ${DELIVERY_LOCKS.map((each) => `delivery.${each}`).join(', ')}, prices.source, ${RETENTION_NAMES.join(', ')}, or an override such as ${OVERRIDE_EXAMPLE}.`,
              },
            ],
          };
    },
  }),
} as const;

export const settingsRelease = new Command('release', {
  description:
    "End a manager's lock on one setting: a Condition limit, for the fleet or with --system for one System, the delivery channel, a price, or a retention window. The setting keeps its value, and anyone with permission can change it again.",
  uses: [configValues],
})
  .argument('setting', lockable)
  .option('system', {
    description: "Release this System's own limit instead of the fleet default.",
    type: 'string',
    validate: text({ message: 'Use a Fleet System name, such as laptop-1.', pattern: SYSTEM_NAME }),
  })
  .option('yes', {
    description: 'Release it without asking, for use in a script.',
    type: 'boolean',
  })
  .option('database', database)
  .action(settingsReleaseAction);

const settings = new Command('settings', {
  description: 'Show, export, and change the settings the Hub keeps in its database.',
})
  .command(settingsShow)
  .command(settingsExport)
  .command(settingsSet)
  .command(settingsApply)
  .command(settingsRelease);

// The `heimdall-hub` command line. `main.ts` runs it against the process.
export const app = new Application('heimdall-hub', {
  description: 'Store Reports from every System and serve the dashboard.',
  // `verbose` gives -v, at which Loom names the configuration file it read.
  plugins: [help(), version({ postfix: versionPostfix }), verbose(), configPlugin],
  shutdown,
  version: HUB_VERSION,
})
  .command(serve)
  .command(pair)
  .command(unpair)
  .command(access)
  .command(silence)
  .command(purge)
  .command(transcripts)
  .command(delivery)
  .command(prices)
  .command(settings)
  .command(serviceCommand({ binary: 'hub', version: HUB_VERSION }));
