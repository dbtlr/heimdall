import { DeviceChangedSchema, RemovedSchema } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  formatSince,
  issuerName,
  lastUsed,
  lastUsedText,
  revokedNotice,
  revokingWithdraws,
} from '../lib/access.ts';
import { controlState } from '../lib/operator.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import type { AccessDevice, AccessRead, WaitingApproval } from '../server/access-types.ts';
import { AccessCard, ROW_BUTTON, useRowTask } from './access-card.tsx';
import type { RowTask } from './access-card.tsx';
import { ApprovalCodeDialog, ApproveAnother, useApprovalCode } from './approve-another.tsx';
import { CommandLiteral } from './command-literal.tsx';
import { DateTime, InZone } from './date-time.tsx';
import { FormFoot } from './form-foot.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation } from './patterns/confirmation.tsx';
import { notify } from './patterns/notice.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const useIsThisDevice = () => {
  const { access } = useOperator();
  return (device: AccessDevice) => access.kind === 'approved' && access.device.id === device.id;
};

function ThisDevice() {
  return (
    <span className="inline-flex flex-none items-center rounded-full border px-2 text-xs leading-5">
      This device
    </span>
  );
}

// A date that can be years old. `isInline` is one inside a sentence.
export function Since({
  at,
  isInline = false,
  now,
}: {
  at: number;
  isInline?: boolean;
  now: number;
}) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      <InZone>
        {(timeZone) => {
          const text = formatSince(at, now, timeZone);
          return isInline ? text.replace(/^Today/u, 'today') : text;
        }}
      </InZone>
    </time>
  );
}

// Renames a device. What was typed stays through a refusal, and Save works only once
// the name differs.
export function RenameDevice({
  heading,
  task: { asked, subject: device },
}: {
  heading: RefObject<HTMLElement | null>;
  task: RowTask<AccessDevice>;
}) {
  const change = useHubChange();
  const canRename = controlState(useOperator().access, 'rename_device') === 'usable';
  const form = useId();
  const [draft, setDraft] = useState(device?.name ?? '');
  const [isPending, setPending] = useState(false);
  const [told, setTold] = useState<{ field?: string; outcome?: Outcome | undefined }>({});
  const isSame = draft === device?.name;
  const save = async () => {
    if (device === undefined || isPending || isSame || !canRename) {
      return;
    }
    setPending(true);
    setTold({});
    const sent = await change({
      answers: DeviceChangedSchema,
      body: { name: draft },
      method: 'PUT',
      path: `/devices/${device.id}/name`,
    });
    setPending(false);
    if (sent.kind === 'done') {
      asked.close();
      notify({ kind: 'done', text: `${device.name} is now ${sent.answer.device.name}.` });
    } else if (
      sent.kind === 'refused' &&
      (sent.code === 'invalid_name' || sent.code === 'name_taken')
    ) {
      setTold({ field: sent.error });
    } else {
      setTold({ outcome: outcomeOf(sent) });
    }
  };
  return (
    <TaskDialog
      foot={
        <FormFoot
          form={form}
          isHeld={isSame}
          isPending={isPending}
          onClose={asked.close}
          operation="rename_device"
          outcome={isPending ? { kind: 'working', text: 'Saving the name…' } : told.outcome}
          send="Save name"
        />
      }
      isHeld={isPending}
      isOpen={asked.isOpen}
      onClose={asked.close}
      returnTo={[asked.trigger.ref, heading]}
      title={`Rename ${device?.name ?? ''}`}
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextField
          autoComplete="off"
          error={told.field}
          hint="Shown here and beside each change it makes."
          label="Name"
          onChange={(next) => {
            setDraft(next);
            setTold({});
          }}
          value={draft}
        />
      </form>
    </TaskDialog>
  );
}

// A device to revoke, as it stood when the question was asked: revoking this browser
// changes who is asking.
export type Revoking = { device: AccessDevice; isLast: boolean; isThis: boolean };

// Asks before it revokes a device, in words that fit this browser and the last
// device left. `onGone` moves to a page that outlives the device.
export function RevokeDevice({
  heading,
  onGone,
  task: { asked, subject },
}: {
  heading: RefObject<HTMLElement | null>;
  onGone: () => Promise<void>;
  task: RowTask<Revoking>;
}) {
  const change = useHubChange();
  const { device, isLast = false, isThis = false } = subject ?? {};
  const name = device?.name ?? '';
  return (
    <Confirmation
      asked={asked}
      confirm="Revoke device"
      onConfirm={async () => {
        const sent = await change({
          answers: RemovedSchema,
          method: 'DELETE',
          path: `/devices/${device?.id ?? ''}`,
        });
        if (sent.kind === 'done') {
          await onGone();
        }
        return sent;
      }}
      onDone={({ change: made }) => notify(revokedNotice(name, made))}
      operation="revoke_device"
      returnTo={heading}
      title={isThis ? 'Revoke this device?' : `Revoke ${name}?`}
    >
      <p>
        {isThis ? 'This browser' : 'It'} goes back to read only at once. To change anything from it
        again, approve it with a new code. The devices it approved and the clients it added stay.{' '}
        {revokingWithdraws(device?.pairingCodes ?? [])}
      </p>
      {isLast && (
        <p className="mt-2">
          It is the only approved device. After this, only the Hub’s command line can approve
          another.
        </p>
      )}
    </Confirmation>
  );
}

// What a page can do to a device, each from the button that was pressed.
export type DeviceCommands = {
  rename: (device: AccessDevice, button: HTMLButtonElement) => void;
  revoke: (revoking: Revoking, button: HTMLButtonElement) => void;
};

const isOnly = (read: AccessRead) => read.devices.length === 1;

function DeviceRow({
  commands,
  device,
  isLast,
  now,
}: {
  commands: DeviceCommands;
  device: AccessDevice;
  isLast: boolean;
  now: number;
}) {
  const isThis = useIsThisDevice()(device);
  return (
    <li className="col-span-full grid grid-cols-subgrid border-t">
      <Link
        className="col-span-full flex min-h-[53px] items-center justify-between gap-3 px-4 py-2 hover:text-link lg:hidden"
        params={{ deviceId: device.id }}
        search={(previous) => previous}
        to="/access/devices/$deviceId"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="min-w-0 wrap-anywhere">{device.name}</span>
            {isThis && <ThisDevice />}
          </span>
          <span className="block text-xs text-muted-foreground">
            {isThis ? 'Used now' : lastUsedText(device.lastUsedAt, now)} · Approved{' '}
            <Since at={device.approvedAt} isInline now={now} />
          </span>
        </span>
        <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
      </Link>
      <div className="col-span-full hidden min-h-[53px] grid-cols-subgrid items-center py-1 pr-4 pl-4 text-sm lg:grid">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="min-w-0 wrap-anywhere">{device.name}</span>
          {isThis && <ThisDevice />}
        </span>
        <span className="tabular-nums">
          <span className="sr-only">Approved </span>
          <Since at={device.approvedAt} now={now} />
        </span>
        <span className="min-w-0 wrap-anywhere">
          <span className="sr-only">by </span>
          {issuerName(device.issuer)}
        </span>
        <span className="tabular-nums">
          <span className="sr-only">Last used </span>
          {isThis ? 'Now' : lastUsed(device.lastUsedAt, now)}
        </span>
        <span className="flex justify-end gap-2">
          <OperatorControl operation="rename_device">
            {(blocked) => (
              <button
                aria-haspopup="dialog"
                aria-label={`Rename ${device.name}`}
                className={ROW_BUTTON}
                disabled={blocked !== undefined}
                onClick={({ currentTarget }) => commands.rename(device, currentTarget)}
                type="button"
              >
                Rename
              </button>
            )}
          </OperatorControl>
          <OperatorControl operation="revoke_device">
            {(blocked) => (
              <button
                aria-haspopup="dialog"
                aria-label={`Revoke ${device.name}`}
                className={ROW_BUTTON}
                disabled={blocked !== undefined}
                onClick={({ currentTarget }) =>
                  commands.revoke({ device, isLast, isThis }, currentTarget)
                }
                type="button"
              >
                Revoke
              </button>
            )}
          </OperatorControl>
        </span>
      </div>
    </li>
  );
}

const issuerOf = ({ issuer }: WaitingApproval) =>
  issuer.kind === 'cli' ? `the ${issuerName(issuer)}` : issuerName(issuer);

// An approval code nobody has used yet, by who issued it. Only the page that issued it
// holds the code itself, and offers to show it again.
function WaitingRow({
  onShow,
  onWithdraw,
  waiting,
}: {
  onShow: ((button: HTMLButtonElement) => void) | undefined;
  onWithdraw: (button: HTMLButtonElement) => void;
  waiting: WaitingApproval;
}) {
  return (
    <li className="col-span-full flex min-h-[53px] items-center justify-between gap-x-3 border-t px-4 py-1">
      <span className="min-w-0 py-1">
        <span className="block text-sm">Approval code waiting</span>
        <span className="block text-xs wrap-anywhere text-muted-foreground">
          From {issuerOf(waiting)}. Expires at <DateTime at={waiting.expiresAt} format="clock" />.
        </span>
      </span>
      <span className="flex flex-none gap-2">
        {onShow !== undefined && (
          <button
            aria-haspopup="dialog"
            className={ROW_BUTTON}
            onClick={({ currentTarget }) => onShow(currentTarget)}
            type="button"
          >
            Show code
          </button>
        )}
        <OperatorControl operation="withdraw_approval_code">
          {(blocked) => (
            <button
              aria-haspopup="dialog"
              className={ROW_BUTTON}
              disabled={blocked !== undefined}
              onClick={({ currentTarget }) => onWithdraw(currentTarget)}
              type="button"
            >
              Withdraw
            </button>
          )}
        </OperatorControl>
      </span>
    </li>
  );
}

function WithdrawCode({
  heading,
  task: { asked, subject: waiting },
}: {
  heading: RefObject<HTMLElement | null>;
  task: RowTask<WaitingApproval>;
}) {
  const change = useHubChange();
  return (
    <Confirmation
      asked={asked}
      confirm="Withdraw code"
      onConfirm={() =>
        change({
          answers: RemovedSchema,
          method: 'DELETE',
          path: `/approval-codes/${waiting?.id ?? ''}`,
        })
      }
      onDone={() => notify({ kind: 'done', text: 'Approval code withdrawn.' })}
      operation="withdraw_approval_code"
      returnTo={heading}
      title={`Withdraw the code from ${waiting === undefined ? '' : issuerOf(waiting)}?`}
    >
      It stops working at once. You can issue another.
    </Confirmation>
  );
}

function ColumnHeadings() {
  return (
    <li
      aria-hidden="true"
      className="col-span-full hidden grid-cols-subgrid border-t px-4 py-1.5 text-[13px] text-muted-foreground lg:grid"
    >
      <span>Name</span>
      <span>Approved</span>
      <span>Approved by</span>
      <span>Last used</span>
    </li>
  );
}

// Every approved device and waiting code, with what this browser can do to
// each. On a phone a device opens its own page.
export function DevicesCard({
  className,
  commands,
  heading,
  read,
}: {
  className?: string;
  commands: DeviceCommands;
  heading: RefObject<HTMLHeadingElement | null>;
  read: AccessRead;
}) {
  const { access } = useOperator();
  const code = useApprovalCode();
  const withdrawing = useRowTask<WaitingApproval>();
  const more = read.omitted.devices;
  let aside: ReactNode;
  if (access.kind === 'reader') {
    aside = (
      <Link className="flex min-h-11 items-center text-sm text-link" to="/access/approve">
        Approve this device
      </Link>
    );
  } else {
    aside = <ApproveAnother code={code} />;
  }
  return (
    <AccessCard
      aside={aside}
      heading={heading}
      section="devices"
      {...(className !== undefined && { className })}
    >
      {read.devices.length === 0 && (
        <div className="border-t px-4 py-3 text-sm">
          <p>No approved devices. To approve the first, get a code on the Hub’s System:</p>
          <CommandLiteral>heimdall-hub access approve</CommandLiteral>
          <p className="mt-2 text-muted-foreground">
            Then open More › Changes › Approve in the browser that should make changes.
          </p>
        </div>
      )}
      <ul className="grid grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))_auto] gap-x-4">
        {read.devices.length > 0 && <ColumnHeadings />}
        {read.devices.map((device) => (
          <DeviceRow
            commands={commands}
            device={device}
            isLast={isOnly(read)}
            key={device.id}
            now={read.now}
          />
        ))}
        {read.waiting.map((waiting) => (
          <WaitingRow
            key={waiting.id}
            onShow={waiting.id === code.heldId ? code.show : undefined}
            onWithdraw={(button) => withdrawing.open(waiting, button)}
            waiting={waiting}
          />
        ))}
      </ul>
      <WithdrawCode heading={heading} task={withdrawing} />
      {code.issued !== undefined && (
        <ApprovalCodeDialog code={code} heading={heading} issued={code.issued} read={read} />
      )}
      {more > 0 && (
        <p className="border-t px-4 py-3 text-xs text-muted-foreground">
          {String(more)} older {more === 1 ? 'device is' : 'devices are'} not shown. On the Hub’s
          System, <code className="font-mono">heimdall-hub access devices</code> lists them all.
        </p>
      )}
    </AccessCard>
  );
}

// A device's own page on a phone: its facts, and what this browser can do to it.
export function DevicePage({
  commands,
  heading,
  id,
  read,
}: {
  commands: DeviceCommands;
  heading: RefObject<HTMLHeadingElement | null>;
  id: string;
  read: AccessRead;
}) {
  const isThisDevice = useIsThisDevice();
  const device = read.devices.find((each) => each.id === id);
  const isThis = device !== undefined && isThisDevice(device);
  return (
    <>
      <h1
        className="rounded-sm pt-1 text-2xl font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
        ref={heading}
        tabIndex={-1}
      >
        {device?.name ?? 'Device not found'}
      </h1>
      {device === undefined ? (
        <p className="mt-1 text-sm text-muted-foreground">
          No approved device is at this address. It may have been revoked.
        </p>
      ) : (
        <>
          <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
            Approved <Since at={device.approvedAt} isInline now={read.now} /> by{' '}
            {issuerName(device.issuer)}.{' '}
            {isThis ? 'Used now.' : `${lastUsedText(device.lastUsedAt, read.now)}.`}
          </p>
          {isThis && (
            <p className="mt-2">
              <ThisDevice />
            </p>
          )}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <OperatorControl operation="rename_device">
              {(blocked) => (
                <button
                  aria-haspopup="dialog"
                  className={BUTTON_LOOKS.quiet}
                  disabled={blocked !== undefined}
                  onClick={({ currentTarget }) => commands.rename(device, currentTarget)}
                  type="button"
                >
                  Rename
                </button>
              )}
            </OperatorControl>
            <OperatorControl operation="revoke_device">
              {(blocked) => (
                <button
                  aria-haspopup="dialog"
                  className={BUTTON_LOOKS.quiet}
                  disabled={blocked !== undefined}
                  onClick={({ currentTarget }) =>
                    commands.revoke({ device, isLast: isOnly(read), isThis }, currentTarget)
                  }
                  type="button"
                >
                  Revoke device
                </button>
              )}
            </OperatorControl>
          </div>
        </>
      )}
    </>
  );
}
