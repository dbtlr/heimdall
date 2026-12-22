import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';
import type { SQL } from 'bun';

import type { deliveryTest } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { parseDeliveryChannel } from './delivery-config.ts';
import {
  finishDeliveryTest,
  lockDeliveryTest,
  sendTest,
  startDeliveryTest,
} from './delivery-test.ts';
import { describeError } from './errors.ts';

// `heimdall-hub delivery test`: sends one low-priority message through the
// `[delivery]` channel, as `serve` would, and says whether ntfy took it. It
// leaves the change record the operator API does, made by the local CLI. A
// database that cannot take the record does not stop the test, so a broken
// database never reads as a broken channel. The topic and the token are never
// printed.
export const deliveryTestAction: ActionHandler<typeof deliveryTest> = async ({
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  // What `work` answers, or why the database could not do it, ready to print.
  // An interrupt still ends the command.
  const store = async <T>(
    work: (sql: SQL) => Promise<T>,
  ): Promise<{ kind: 'stored'; value: T } | { kind: 'unstored'; why: string }> => {
    const context = {
      out: {
        fatal: (message: string): never => {
          throw new Error(message);
        },
        print: (message: string) => out.print(message),
        warn: (message: string) => out.warn(message),
      },
      signal,
      style,
    };
    try {
      return { kind: 'stored', value: await withDatabase(options.database, context, work) };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return { kind: 'unstored', why: describeError(error) };
    }
  };

  const channel =
    (await Promise.resolve(provided.config.delivery)
      .then(parseDeliveryChannel)
      .catch((error: unknown) =>
        out.fatal(clean(`Invalid Hub delivery settings: ${describeError(error)}`)),
      )) ??
    out.fatal('The Hub configuration has no [delivery] section, so alerts are not delivered.');
  const started = await store((sql) =>
    sql.begin(async (tx) => {
      await lockDeliveryTest(tx);
      return startDeliveryTest(tx, { actor: CLI_ACTOR, now: Date.now() });
    }),
  );
  const attempt = started.kind === 'stored' ? started.value : undefined;
  if (attempt?.kind === 'busy') {
    out.fatal('Another test message is being sent. Try again when it has finished.');
  }
  const result = await sendTest(channel);
  // Said before the database is touched again, so a failure there cannot read
  // as a broken channel.
  if (result.outcome === 'applied') {
    await out.print(`Sent a test message through ${channel.url.host}.`);
  }
  const finished =
    attempt?.kind === 'started'
      ? await store((sql) => finishDeliveryTest(sql, attempt.change, result))
      : started;
  if (result.outcome === 'applied') {
    if (finished.kind === 'unstored') {
      out.fatal(`Could not record the test. ${finished.why}`);
    }
  } else {
    if (finished.kind === 'unstored') {
      await out.warn(`Could not record the test. ${finished.why}`);
    }
    out.fatal(clean(`Could not send the test message: ${result.error}`));
  }
};
