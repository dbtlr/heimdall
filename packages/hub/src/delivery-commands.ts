import { readFile } from 'node:fs/promises';

import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';
import { secret } from '@loomcli/prompts';
import type { SQL } from 'bun';

import type { deliverySet, deliveryTest } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { deliveryEdits, unreadableText } from './delivery-settings.ts';
import type { OpenedDelivery } from './delivery-settings.ts';
import {
  finishDeliveryTest,
  lockDeliveryTest,
  sendTest,
  startDeliveryTest,
} from './delivery-test.ts';
import { describeError } from './errors.ts';
import {
  deliveryFor,
  deliveryImportedText,
  LOCKED_ADVICE,
  requireStartupValues,
} from './settings-commands.ts';
import { changeSettings, readNewestSettings, readSettingsVersion } from './stored-settings.ts';

// Why the stored settings have no channel to send a test through.
const noChannel = (opened: Exclude<OpenedDelivery, { kind: 'ready' }>, version: number): string => {
  switch (opened.kind) {
    case 'off': {
      return `Delivery is off in version ${String(version)} of the stored settings, so nothing was sent. Turn it on with heimdall-hub delivery set --on.`;
    }
    case 'not_set_up': {
      return 'Delivery is not set up, so nothing was sent. Set it up with heimdall-hub delivery set.';
    }
    case 'unreadable': {
      return `Nothing was sent. ${unreadableText(opened.secrets)} Run this command from the account that runs the Hub, whose key file seals them.`;
    }
    default: {
      const _exhaustive: never = opened;
      return _exhaustive;
    }
  }
};

// `heimdall-hub delivery test`: sends one low-priority message through the newest
// stored delivery channel, and says whether ntfy took it and which version it
// was. That version can still be pending. It leaves the change record the operator
// API does, made by the local CLI. The topic and the token are never printed.
export const deliveryTestAction: ActionHandler<typeof deliveryTest> = async ({
  host,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const context = { out, signal, style };
  const { attempt, imported, opened, running, version } = await withDatabase(
    options.database,
    context,
    async (sql) => {
      const { area, open, section } = deliveryFor(host.home, provided.config);
      await requireStartupValues(sql, area, section);
      const newest = await readNewestSettings(sql, area, { now: Date.now(), section });
      const found = await open(area.read(newest.settings));
      return {
        attempt: found.kind === 'ready' ? await startTest(sql) : undefined,
        imported: newest.imported,
        opened: found,
        running: (await readSettingsVersion(sql, area.name)).running,
        version: newest.version,
      };
    },
  );
  if (imported) {
    await out.warn(deliveryImportedText(provided.config.delivery));
  }
  if (opened.kind !== 'ready') {
    return out.fatal(clean(noChannel(opened, version)));
  }
  if (attempt?.kind !== 'started') {
    return out.fatal('Another test message is being sent. Try again when it has finished.');
  }
  const result = await sendTest(opened);
  const which = `version ${String(version)} of the stored delivery settings`;
  // Said before the database is touched again, so a failure there cannot read
  // as a broken channel.
  if (result.outcome === 'applied') {
    await out.print(clean(`Sent a test message through ${opened.host}, by ${which}.`));
    if (running?.version !== version) {
      await out.print('The Hub has not recorded that it uses that version yet.');
    }
  }
  const unrecorded = await withDatabase(
    options.database,
    {
      ...context,
      out: {
        ...out,
        fatal: (message: string): never => {
          throw new Error(message);
        },
        print: (message: string) => out.print(message),
        warn: (message: string) => out.warn(message),
      },
    },
    (sql) => finishDeliveryTest(sql, attempt.change, result),
  ).then(
    () => undefined,
    (error: unknown) => {
      if (signal.aborted) {
        throw error;
      }
      return `Could not record the test. ${describeError(error)}`;
    },
  );
  if (result.outcome !== 'applied') {
    if (unrecorded !== undefined) {
      await out.warn(unrecorded);
    }
    return out.fatal(clean(`Could not send the test message, by ${which}: ${result.error}`));
  }
  return unrecorded === undefined ? undefined : out.fatal(unrecorded);
};

const startTest = (sql: SQL) =>
  sql.begin(async (tx) => {
    await lockDeliveryTest(tx);
    return startDeliveryTest(tx, { actor: CLI_ACTOR, now: Date.now() });
  });

// An import stands even when the change after it does not.
const nothingText = (imported: boolean | undefined) =>
  imported === true ? 'Nothing else changed.' : 'Nothing changed.';

const MAX_SECRET_BYTES = 4096;

// A secret from a file, or for `-` from the operator, who types it unseen, or from
// standard input. An error names neither it nor what the file holds, and starts with
// `nothing`.
const readSecret = async (
  context: Parameters<ActionHandler<typeof deliverySet>>[0],
  { from, nothing, what }: { from: string; nothing: string; what: string },
): Promise<string> => {
  const { host, out } = context;
  if (from === '-' && host.terminal.stdin.isTTY) {
    return secret(context, { message: `The ${what}` });
  }
  let text = '';
  if (from === '-') {
    for await (const chunk of host.stdin) {
      text += String(chunk);
      if (text.length > MAX_SECRET_BYTES) {
        return out.fatal(`${nothing} The ${what} on standard input is too long.`);
      }
    }
  } else {
    // The path is not repeated: a secret may have been typed in its place.
    text = await readFile(from, 'utf8').catch(() =>
      out.fatal(
        `${nothing} Could not read the file for the ${what}. Give the path of a file that holds it, or - to type it.`,
      ),
    );
  }
  return text.trim();
};

// `heimdall-hub delivery set`: changes the stored delivery settings that its
// options name, under the rules of the operator API. The running Hub picks it up.
export const deliverySetAction: ActionHandler<typeof deliverySet> = async (context) => {
  const { host, options, out, provided, signal, style } = context;
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const given = {
    token: [
      options['token-from'] !== undefined,

      options['token-local-file'],

      options['remove-token'],
    ].filter(Boolean).length,
    topic: [options['topic-from'] !== undefined, options['topic-local-file']].filter(Boolean)
      .length,
  };
  if (given.topic > 1 || given.token > 1 || (options.on && options.off)) {
    out.fatal(
      'Nothing changed. Give one option for the topic, one for the token, and --on or --off.',
    );
  }
  if (
    options['topic-from'] === '-' &&
    options['token-from'] === '-' &&
    !host.terminal.stdin.isTTY
  ) {
    out.fatal('Nothing changed. Standard input holds one secret. Give the other in a file.');
  }
  // A secret is for the server that is stored when it is asked for, so that version is
  // read first, and a newer one refuses the change.
  const asked =
    options['topic-from'] === undefined && options['token-from'] === undefined
      ? undefined
      : await withDatabase(options.database, { out, signal, style }, async (sql) => {
          const delivery = deliveryFor(host.home, provided.config);
          const { area, section } = delivery;
          await requireStartupValues(sql, area, section);
          const newest = await readNewestSettings(sql, area, { now: Date.now(), section });
          return { delivery, imported: newest.imported, version: newest.version };
        });
  if (asked?.imported === true) {
    await out.warn(deliveryImportedText(provided.config.delivery));
  }
  const typed = async (name: 'token' | 'topic', what: string) => {
    const from = options[`${name}-from`];
    if (from !== undefined) {
      return readSecret(context, { from, nothing: nothingText(asked?.imported), what });
    }
    return options[`${name}-local-file`] ? { localFile: true as const } : undefined;
  };
  const topic = await typed('topic', 'topic');
  const token = options['remove-token'] ? null : await typed('token', 'access token');
  const edits = deliveryEdits({
    channel: { server: options.server, token, topic },
    dashboard: options.dashboard,
    ...(options.on && { on: true }),
    ...(options.off && { on: false }),
  });
  if (edits.length === 0) {
    out.fatal('Nothing changed. Name what to change, such as --server or --off.');
  }
  const { imported, madeKey, result } = await withDatabase(
    options.database,
    { out, signal, style },
    async (sql) => {
      const {
        area,
        madeKey: keyMade,
        section,
      } = asked?.delivery ?? deliveryFor(host.home, provided.config);
      const outcome = await sql.begin(async (tx) => ({
        imported: await requireStartupValues(tx, area, section),
        result: await changeSettings(tx, area, {
          actor: CLI_ACTOR,
          edits,
          now: Date.now(),
          operation: 'change_delivery_settings',
          readVersion: asked?.version,
          section,
        }),
      }));
      return { ...outcome, madeKey: await keyMade() };
    },
  );
  // The import stands even when the change is refused, so it is said first.
  if (imported) {
    await out.warn(deliveryImportedText(provided.config.delivery));
  }
  if (madeKey !== undefined) {
    await out.warn(clean(madeKey));
  }
  const nothing = nothingText(imported || asked?.imported);
  switch (result.kind) {
    case 'invalid': {
      return out.fatal(clean(`${nothing} ${result.reason}`));
    }
    case 'withheld': {
      return out.fatal(`${nothing} ${result.reason}`);
    }
    case 'locked': {
      return out.fatal(clean(`${nothing} ${result.reason} ${LOCKED_ADVICE}`));
    }
    case 'stale': {
      return out.fatal(
        'Nothing was stored, because the delivery settings changed meanwhile. Check them with heimdall-hub settings show, then run the command again.',
      );
    }
    default: {
      return out.print(
        result.change === null
          ? `${nothing} Delivery is already set like that.`
          : `Stored version ${String(result.version)} of the delivery settings. A running Hub uses it within seconds. Check it with heimdall-hub delivery test.`,
      );
    }
  }
};
