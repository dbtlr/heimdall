import { PURGE_SCOPES } from '@heimdall/schema';
import type { ActionHandler } from '@loomcli/core';

import type { purgeService, purgeSystem } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { purgeSystem as purge } from './purge-run.ts';
import { purgeService as purgeOneService } from './purge.ts';
import { count } from './transcript-commands.ts';

// `heimdall-hub purge system <system>`: deletes everything the Hub holds for a
// System that is no longer paired, keeping its transcripts unless
// --transcripts, and leaves a change record. A paired System, a waiting Pairing code,
// and a name the Hub holds nothing for are errors, so a purge never follows a
// mistyped name.
export const purgeSystemAction: ActionHandler<typeof purgeSystem> = async ({
  args,
  options,
  out,
  signal,
  style,
}) => {
  const { system } = args;
  const purged = await withDatabase(options.database, { out, signal, style }, async (sql) => {
    let failure: unknown;
    const ended = await purge(sql, {
      actor: CLI_ACTOR,
      now: Date.now(),
      onError: (error) => {
        failure = error;
      },
      scope: options.transcripts ? PURGE_SCOPES : ['monitoring'],
      signal,
      system,
    });
    if (failure !== undefined) {
      throw failure;
    }
    return ended;
  });
  switch (purged.kind) {
    case 'paired': {
      return out.fatal(`${system} is paired. Run heimdall-hub unpair ${system} first.`);
    }
    case 'code_waiting': {
      return out.fatal(
        `${system} has a pending Pairing code. Run heimdall-hub unpair ${system} to withdraw it first.`,
      );
    }
    case 'nothing': {
      return out.fatal(`The Hub holds nothing for ${system}.`);
    }
    case 'transcripts_only': {
      return out.fatal(
        `The Hub holds only transcripts for ${system}. Add --transcripts to delete them.`,
      );
    }
    case 'busy': {
      return out.fatal(`Another purge is still running, so ${system} was not purged.`);
    }
    case 'stale': {
      return out.fatal(`The history of ${system} changed, so nothing was deleted. Try again.`);
    }
    case 'failed': {
      return out.fatal(`Could not purge ${system}. ${purged.change.reason ?? ''}`);
    }
    default: {
      if (purged.transcripts === undefined) {
        return out.print(
          `Purged ${system}. Its transcripts stay; add --transcripts to delete them too.`,
        );
      }
      const { bytes, generations } = purged.transcripts;
      return out.print(
        `Purged ${system} and ${count(generations, 'generation')} of its transcripts, ${count(bytes, 'gzipped byte')}.`,
      );
    }
  }
};

// `heimdall-hub purge service <system> <service>`: deletes a forgotten
// Service's stops and Conditions, their Timeline, and their deliveries. A Service its
// System still records, and one the Hub holds nothing for, are errors.
export const purgeServiceAction: ActionHandler<typeof purgeService> = async ({
  args,
  options,
  out,
  signal,
  style,
}) => {
  const { service, system } = args;
  const purged = await withDatabase(options.database, { out, signal, style }, (sql) =>
    purgeOneService(sql, { service, system }),
  );
  if (purged.kind === 'recorded') {
    out.fatal(
      `${system} still records the Service ${service}. Run heimdall-collector forget service ${service} on ${system} first.`,
    );
  } else if (purged.kind === 'nothing') {
    out.fatal(`The Hub holds nothing for the Service ${service} on ${system}.`);
  } else {
    await out.print(`Purged the Service ${service} from ${system}.`);
  }
};
