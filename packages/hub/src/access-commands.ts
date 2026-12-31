import { WithdrawnCodesSchema } from '@heimdall/schema';
import type { ChangeRecord } from '@heimdall/schema';
import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';
import type { SQL } from 'bun';

import type {
  accessApprove,
  accessClients,
  accessDevices,
  accessRevoke,
  accessRevokeClient,
} from './application.ts';
import { approvedDevices, issueApprovalCode, lockApprovals, revokeDevice } from './approvals.ts';
import type { ApprovedDevice } from './approvals.ts';
import { CLI_ACTOR } from './change-records.ts';
import { listClients, revokeClient } from './clients.ts';
import type { ListedClient } from './clients.ts';
import { withDatabase } from './commands.ts';
import { showCode } from './pairing.ts';

// `heimdall-hub access`: approves and revokes browsers, and revokes clients,
// straight on the database, so it works while the Hub and the dashboard are
// stopped. It records each change as the operator API does, made by the local
// CLI. Creating a client and setting its grants is left to approved devices.

// Runs `work` in a change's transaction, holding devices, codes, and clients.
const changing = <T>(sql: SQL, work: (tx: SQL) => Promise<T>): Promise<T> =>
  sql.begin(async (tx) => {
    await lockApprovals(tx);
    return work(tx);
  });

// `heimdall-hub access approve`: issues an approval code, replacing the one
// the CLI had waiting.
export const accessApproveAction: ActionHandler<typeof accessApprove> = async ({
  options,
  out,
  signal,
  style,
}) => {
  const issued = await withDatabase(options.database, { out, signal, style }, (sql) =>
    changing(sql, (tx) => issueApprovalCode(tx, { actor: CLI_ACTOR, now: Date.now() })),
  );
  await out.print(`Approval code: ${showCode(issued.code)}`);
  await out.print(`It works once and expires at ${new Date(issued.expiresAt).toISOString()}.`);
  await out.print('Enter it on the dashboard, in the browser to approve.');
};

const lastUse = (at: Date | null) => (at === null ? 'never used' : `last used ${at.toISOString()}`);

const deviceLine = ({ approvedAt, id, issuer, lastUsedAt, name }: ApprovedDevice) =>
  [
    `${id}  ${name}`,
    `approved ${approvedAt.toISOString()} by ${issuer ?? 'the local CLI'}`,
    lastUse(lastUsedAt),
  ].join(', ');

// `heimdall-hub access devices`: every approved device by id and name.
export const accessDevicesAction: ActionHandler<typeof accessDevices> = async ({
  options,
  out,
  signal,
  style,
}) => {
  const devices = await withDatabase(options.database, { out, signal, style }, approvedDevices);
  const clean = (text: string) => style.escape(escapeControlCharacters(text));
  if (devices.length === 0) {
    await out.print('No approved devices.');
  }
  for (const device of devices) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(clean(deviceLine(device)));
  }
};

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });

// What a revocation did: whom it revoked, and the Pairing codes that ended with it.
const revokedLines = ({ detail, target }: ChangeRecord): string[] => {
  const { pairingCodes } = WithdrawnCodesSchema.parse(detail);
  const systems = LIST.format(pairingCodes.map(({ system }) => system));
  return [
    `Revoked ${target?.name ?? ''}. The Hub refuses its next request.`,
    ...(pairingCodes.length === 0
      ? []
      : [
          `Withdrew the Pairing code${pairingCodes.length === 1 ? '' : 's'} it issued for ${systems}.`,
        ]),
  ];
};

// `heimdall-hub access revoke <id>`: revokes the device and withdraws the codes
// it has waiting. An id no device has is an error, so a mistyped one does not
// pass for a revocation.
export const accessRevokeAction: ActionHandler<typeof accessRevoke> = async ({
  args,
  options,
  out,
  signal,
  style,
}) => {
  const id = String(args.id);
  const change = await withDatabase(options.database, { out, signal, style }, (sql) =>
    changing(sql, (tx) => revokeDevice(tx, { actor: CLI_ACTOR, id, now: Date.now() })),
  );
  if (change === undefined) {
    out.fatal(`No approved device has the id ${id}. List them: heimdall-hub access devices.`);
  } else {
    for (const line of revokedLines(change)) {
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.print(style.escape(escapeControlCharacters(line)));
    }
  }
};

const clientLine = ({ createdAt, creator, grants, id, lastUsedAt, name }: ListedClient) =>
  [
    `${id}  ${name}`,
    grants.length === 0 ? 'read-only' : `granted ${grants.join(' ')}`,
    `created ${createdAt.toISOString()} by ${creator}`,
    lastUse(lastUsedAt),
  ].join(', ');

// `heimdall-hub access clients`: every client by id and name.
export const accessClientsAction: ActionHandler<typeof accessClients> = async ({
  options,
  out,
  signal,
  style,
}) => {
  const clients = await withDatabase(options.database, { out, signal, style }, listClients);
  const clean = (text: string) => style.escape(escapeControlCharacters(text));
  if (clients.length === 0) {
    await out.print('No clients.');
  }
  for (const client of clients) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(clean(clientLine(client)));
  }
};

// `heimdall-hub access revoke-client <id>`: revokes the client. It has a
// command of its own because a device can have the same id.
export const accessRevokeClientAction: ActionHandler<typeof accessRevokeClient> = async ({
  args,
  options,
  out,
  signal,
  style,
}) => {
  const id = String(args.id);
  const change = await withDatabase(options.database, { out, signal, style }, (sql) =>
    changing(sql, (tx) => revokeClient(tx, { actor: CLI_ACTOR, id, now: Date.now() })),
  );
  if (change === undefined) {
    out.fatal(`No client has the id ${id}. List them: heimdall-hub access clients.`);
  } else {
    for (const line of revokedLines(change)) {
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.print(style.escape(escapeControlCharacters(line)));
    }
  }
};
