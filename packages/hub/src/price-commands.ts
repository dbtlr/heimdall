import { overrideField, readPriceSource, shownPriceSource } from '@heimdall/schema';
import type { ChangePricesInput, OverrideIdentity } from '@heimdall/schema';
import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';

import type { pricesOverride, pricesSource, pricesUpdate } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { describeAdded, describeSuspect, updateFetchedPrices } from './fetched-prices.ts';
import { lockTimeoutOption } from './migration-wait.ts';
import { priceEdits, priceSettingName, PRICES_AREA, readPriceInputs } from './price-settings.ts';
import type { PutPrices } from './price-settings.ts';
import { LOCKED_ADVICE, requireStartupValues } from './settings-commands.ts';
import { changeSettings, loadNewest } from './stored-settings.ts';
import { count } from './transcript-commands.ts';

type Context = Pick<Parameters<ActionHandler<typeof pricesUpdate>>[0], 'out' | 'signal' | 'style'>;

// `heimdall-hub prices update`: loads the bundled prices and the newest stored
// overrides, as the running Hub does, then fetches the stored price list and adds
// the entries it calls for. It prints a line for each model it adds
// entries for, or that prices are up to date, then how many models it
// skipped. A fetch that started before one already applied, such as an
// overlapping `serve` pass's, applies nothing, and prices are up to date. A
// failed fetch prints why and exits 1, leaving the loaded prices loaded. With
// the source off, it only loads. The price inputs it was started with have no
// effect, and it warns when they differ from the ones the Hub imported.
export const pricesUpdateAction: ActionHandler<typeof pricesUpdate> = async ({
  host,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const section = await readPriceInputs({
    argv: host.argv,
    config: provided.config,
    env: host.env,
  });
  const applied = await withDatabase(
    options.database,
    { ...lockTimeoutOption(host.env), out, signal, style },
    async (sql) => {
      await requireStartupValues(sql, PRICES_AREA, undefined);
      const { startupIgnored, value } = await loadNewest(sql, PRICES_AREA, {
        now: Date.now(),
        section,
      });
      if (startupIgnored) {
        await out.warn(
          'The [prices] settings have no effect, and differ from what the Hub imported. Change the stored prices instead.',
        );
      }
      return value.source.kind === 'off'
        ? undefined
        : updateFetchedPrices({ fetch, signal, source: value.source.url, sql });
    },
  );
  if (applied === undefined) {
    await out.print(
      'Fetching prices is off, so only the bundled prices and overrides were loaded.',
    );
    return;
  }
  if (applied.sourceChanged === true) {
    out.fatal('The price source changed meanwhile, so nothing was added. Run the command again.');
  }
  for (const suspect of applied.skipped.filter(({ kind }) => kind === 'suspect')) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.warn(clean(describeSuspect(suspect)));
  }
  if (applied.added.length === 0) {
    await out.print('Prices are up to date.');
  }
  for (const added of applied.added) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(clean(describeAdded(added)));
  }
  await out.print(`Skipped ${count(applied.skipped.length, 'model')}.`);
};

// Stores a change of prices under the rules of the operator API, and says `done`
// of it. The running Hub picks it up.
const changePrices = async (
  { out, signal, style }: Context,
  {
    change,
    database,
    done,
    same,
  }: {
    change: Omit<ChangePricesInput, 'version'> & PutPrices;
    database: URL;
    done: string;
    // What to say when the prices are like that already.
    same: string;
  },
) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const result = await withDatabase(database, { out, signal, style }, (sql) =>
    sql.begin(async (tx) => {
      await requireStartupValues(tx, PRICES_AREA, undefined);
      return changeSettings(tx, PRICES_AREA, {
        ...priceEdits(change),
        actor: CLI_ACTOR,
        now: Date.now(),
        operation: 'change_prices',
        section: undefined,
      });
    }),
  );
  if (result.kind === 'invalid' || result.kind === 'withheld') {
    out.fatal(clean(`Nothing changed. ${result.reason}`));
  } else if (result.kind === 'locked') {
    out.fatal(clean(`Nothing changed. ${result.reason} ${LOCKED_ADVICE}`));
  } else if (result.kind === 'stored' && result.change === null) {
    await out.print(clean(`Nothing changed. ${same}`));
  } else {
    await out.print(
      clean(
        `${done} Stored version ${String(result.version)} of the prices. A running Hub uses it within seconds, and then recalculates stored Session totals.`,
      ),
    );
  }
};

// `heimdall-hub prices source <source>`: where the Hub fetches list prices from.
export const pricesSourceAction: ActionHandler<typeof pricesSource> = (context) => {
  const { args, options } = context;
  const source = readPriceSource(args.source) ?? args.source;
  return changePrices(context, {
    change: { source: args.source },
    database: options.database,
    done:
      source === 'off'
        ? 'The Hub fetches no prices, and keeps the ones it has.'
        : `The Hub fetches prices from ${shownPriceSource(source)}.`,
    same: 'The price source is already that one.',
  });
};

// `heimdall-hub prices override <model>`: adds a dated override, replaces the one
// of that day and prompt tier, or removes it.
export const pricesOverrideAction: ActionHandler<typeof pricesOverride> = (context) => {
  const { args, options, out } = context;
  const identity: OverrideIdentity = {
    model: args.model,
    ...(options.over !== undefined && { promptOver: options.over }),
    validFrom: options.from,
  };
  const name = priceSettingName(overrideField(identity));
  const { input, output } = options;
  const contextWindow = options['context-window'];
  const optional = {
    cacheRead: options['cache-read'],
    cacheWrite1h: options['cache-write-1h'],
    cacheWrite5m: options['cache-write-5m'],
  };
  const given = [input, output, contextWindow, ...Object.values(optional)].filter(
    (each) => each !== undefined,
  );
  if (options.remove) {
    if (given.length > 0) {
      out.fatal('Nothing changed. Give the prices of an override, or --remove, not both.');
    }
    return changePrices(context, {
      change: { remove: [identity] },
      database: options.database,
      done: `Removed. ${name} no longer applies.`,
      same: '',
    });
  }
  if (input === undefined || output === undefined || contextWindow === undefined) {
    return out.fatal('Nothing changed. Give --input, --output, and --context-window, or --remove.');
  }
  return changePrices(context, {
    change: { put: [{ ...identity, ...optional, contextWindow, input, output }] },
    database: options.database,
    done: `${name} is stored.`,
    same: `${name} already has those prices.`,
  });
};
