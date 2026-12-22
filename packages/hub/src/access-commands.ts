import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';
import type { SQL } from 'bun';

import type { accessApprove, accessDevices, accessRevoke } from './application.ts';
import { approvedDevices, issueApprovalCode, lockApprovals, revokeDevice } from './approvals.ts';
import type { ApprovedDevice } from './approvals.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { showCode } from './pairing.ts';

// `heimdall-hub access`: approves and revokes browsers straight on the
// database, so it works while the Hub and the dashboard are stopped. It
// records each change as the operator API does, made by the local CLI.

// Runs `work` in a change's transaction, holding devices and codes.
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

const deviceLine = ({ approvedAt, id, issuer, lastUsedAt, name }: ApprovedDevice) =>
  [
    `${id}  ${name}`,
    `approved ${approvedAt.toISOString()} by ${issuer ?? 'the local CLI'}`,
    lastUsedAt === null ? 'never used' : `last used ${lastUsedAt.toISOString()}`,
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

// `heimdall-hub access revoke <id>`: revokes the device and withdraws the code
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
    const name = style.escape(escapeControlCharacters(change.target?.name ?? ''));
    await out.print(`Revoked ${name}. The Hub refuses its next request.`);
  }
};
