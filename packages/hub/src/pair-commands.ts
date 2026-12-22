import type { ActionHandler } from '@loomcli/core';

import type { pair, unpair } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { CLI_DELIVERY_WAIT_MS, withDatabase } from './commands.ts';
import { lockTimeoutOption } from './migration-wait.ts';
import { holdWaitingCode, issueCode, showCode, unpairSystem, withdrawCode } from './pairing.ts';
import { lockDelivery } from './silences.ts';
import { whenPaired } from './tokens.ts';

// `heimdall-hub pair <system>`: issues a Pairing code for the System, replacing
// any code it held, and says how to redeem it. With `--withdraw`, withdraws the
// code the System has waiting instead and leaves its pairing alone. It records
// each change as the operator API does, made by the local CLI.
export const pairAction: ActionHandler<typeof pair> = async ({
  args,
  host,
  options,
  out,
  signal,
  style,
}) => {
  const { system } = args;
  const context = { ...lockTimeoutOption(host.env), out, signal, style };
  if (options.withdraw) {
    const withdrawn = await withDatabase(options.database, context, (sql) =>
      sql.begin(async (tx) => {
        const now = Date.now();
        const id = await holdWaitingCode(tx, system, now);
        if (id === undefined) {
          return undefined;
        }
        await withdrawCode(tx, { actor: CLI_ACTOR, id, now });
        return { paired: (await whenPaired(tx, system)) !== undefined };
      }),
    );
    if (withdrawn === undefined) {
      // A mistyped name must not pass for a withdrawal.
      out.fatal(`${system} has no Pairing code waiting.`);
    } else {
      await out.print(`Withdrew the Pairing code for ${system}.`);
      if (withdrawn.paired) {
        await out.print(`${system} stays paired. Its token still works.`);
      }
    }
    return;
  }
  const issued = await withDatabase(options.database, context, (sql) =>
    sql.begin((tx) => issueCode(tx, { actor: CLI_ACTOR, now: Date.now(), system })),
  );
  const shown = showCode(issued.code);
  await out.print(`Pairing code for ${system}: ${shown}`);
  await out.print(`It redeems once and expires at ${new Date(issued.expiresAt).toISOString()}.`);
  if (issued.paired) {
    await out.print(`${system} is paired already. Its token works until this code is redeemed.`);
  }
  await out.print(`On ${system}, run: heimdall-collector pair ${shown}`);
};

// `heimdall-hub unpair <system>`: ends the System's token, waiting code,
// silence, and open deliveries. Its history stays. A System with neither a token
// nor a code is an error, so a mistyped name does not pass for a revocation. It
// records the change as the operator API does, made by the local CLI.
export const unpairAction: ActionHandler<typeof unpair> = async ({
  args,
  options,
  out,
  signal,
  style,
}) => {
  const { system } = args;
  const { kind } = await withDatabase(options.database, { out, signal, style }, (sql) =>
    sql.begin(async (tx) => {
      await lockDelivery(tx, CLI_DELIVERY_WAIT_MS);
      // A stop during that wait ends the command before it unpairs anything.
      signal.throwIfAborted();
      return unpairSystem(tx, { actor: CLI_ACTOR, now: Date.now(), system });
    }),
  );
  if (kind === 'unpaired') {
    await out.print(
      `Unpaired ${system}. Its token no longer authenticates Reports; its history stays.`,
    );
  } else if (kind === 'withdrawn') {
    await out.print(`${system} was not paired. Withdrew its pending Pairing code.`);
  } else {
    out.fatal(`${system} is not paired.`);
  }
};
