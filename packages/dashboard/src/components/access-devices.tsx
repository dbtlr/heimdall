import { DeviceChangedSchema, RemovedSchema } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { formatSince, issuerName, lastUsed, lastUsedText } from '../lib/access.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { cn } from '../lib/utils.ts';
import type { AccessDevice, AccessRead, WaitingApproval } from '../server/access-types.ts';
import { AccessCard, ROW_BUTTON, settleWith } from './access-card.tsx';
import { ApproveAnother } from './approve-another.tsx';
import { CommandLiteral } from './command-literal.tsx';
import { DateTime, InZone } from './date-time.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { OutcomeLine, outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

type Say = (outcome: Outcome | undefined) => void;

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

// Renames a device where it is shown. The draft stays through a refusal, and
// Save works only once the name differs. A form that stays open says that the
// name is saved, until it is edited again.
function RenameForm({
  device,
  onCancel,
  onRenamed,
}: {
  device: AccessDevice;
  onCancel?: () => void;
  onRenamed?: (name: string) => void;
}) {
  const change = useHubChange();
  const [draft, setDraft] = useState(device.name);
  const [isPending, setPending] = useState(false);
  const [told, setTold] = useState<{ field?: string; outcome?: Outcome | undefined }>({});
  const isSame = draft === device.name;
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending || isSame) {
          return;
        }
        void (async () => {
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
            setDraft(sent.answer.device.name);
            setTold({ outcome: { kind: 'done', text: 'Name saved.' } });
            onRenamed?.(sent.answer.device.name);
          } else if (
            sent.kind === 'refused' &&
            (sent.code === 'invalid_name' || sent.code === 'name_taken')
          ) {
            setTold({ field: sent.error });
          } else {
            setTold({ outcome: outcomeOf(sent) });
          }
        })();
      }}
    >
      <TextField
        autoComplete="off"
        autoFocus={onCancel !== undefined}
        className="max-w-md"
        error={told.field}
        hint="Shown here and beside each change it makes."
        label="Name"
        onChange={(next) => {
          setDraft(next);
          setTold({});
        }}
        value={draft}
      />
      <div>
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <button
            aria-disabled={isPending || isSame}
            className={BUTTON_LOOKS.primary}
            type="submit"
          >
            Save name
          </button>
          {onCancel !== undefined && (
            <button className={BUTTON_LOOKS.quiet} onClick={onCancel} type="button">
              Cancel
            </button>
          )}
        </div>
        <OutcomeLine
          className="not-empty:pt-2"
          outcome={isPending ? { kind: 'working', text: 'Saving the name…' } : told.outcome}
        />
      </div>
    </form>
  );
}

// Asks before it revokes a device, in words that fit this browser and the last
// device left.
function RevokeQuestion({
  asked,
  className,
  device,
  heading,
  isLast,
  isThis,
  onRevoked,
}: {
  asked: ReturnType<typeof useConfirmation>;
  className?: string;
  device: AccessDevice;
  heading: RefObject<HTMLElement | null>;
  isLast: boolean;
  isThis: boolean;
  onRevoked: (outcome: Outcome) => void;
}) {
  const change = useHubChange();
  return (
    <Confirmation
      asked={asked}
      {...(className !== undefined && { className })}
      confirm="Revoke device"
      onConfirm={async () =>
        settleWith(
          await change({
            answers: RemovedSchema,
            method: 'DELETE',
            path: `/devices/${device.id}`,
          }),
          {
            done: `${device.name} revoked.`,
            lost: `${device.name} may or may not be revoked`,
            say: onRevoked,
          },
        )
      }
      returnTo={heading}
      title={isThis ? 'Revoke this device?' : `Revoke ${device.name}?`}
    >
      <p>
        {isThis ? 'This browser' : 'It'} goes back to read only at once. To change anything from it
        again, approve it with a new code. The devices it approved and the clients it added stay. A
        Pairing code it issued still works until it is used or expires. You can withdraw it under
        Collectors.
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

const isOnly = (read: AccessRead) => read.devices.length === 1;

function DeviceRow({
  device,
  heading,
  isLast,
  now,
  say,
}: {
  device: AccessDevice;
  heading: RefObject<HTMLElement | null>;
  isLast: boolean;
  now: number;
  say: Say;
}) {
  const isThis = useIsThisDevice()(device);
  const revoke = useConfirmation();
  const [isRenaming, setRenaming] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  const { trigger } = revoke;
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
                aria-expanded={isRenaming}
                aria-label={`Rename ${device.name}`}
                className={ROW_BUTTON}
                disabled={blocked !== undefined}
                onClick={() => {
                  revoke.close();
                  setRenaming(!isRenaming);
                }}
                ref={rename}
                type="button"
              >
                Rename
              </button>
            )}
          </OperatorControl>
          <OperatorControl operation="revoke_device">
            {(blocked) => (
              <button
                {...trigger}
                aria-label={`Revoke ${device.name}`}
                className={ROW_BUTTON}
                disabled={blocked !== undefined}
                onClick={() => {
                  setRenaming(false);
                  say(undefined);
                  trigger.onClick();
                }}
              >
                Revoke
              </button>
            )}
          </OperatorControl>
        </span>
      </div>
      <div className="col-span-full hidden lg:block">
        {isRenaming && (
          <div className="px-4 pt-1 pb-4">
            <RenameForm
              device={device}
              onCancel={() => {
                setRenaming(false);
                rename.current?.focus();
              }}
              onRenamed={(name) => {
                setRenaming(false);
                say({ kind: 'done', text: `${device.name} is now ${name}.` });
                heading.current?.focus();
              }}
            />
          </div>
        )}
        <RevokeQuestion
          asked={revoke}
          className="px-4 pt-1 pb-4"
          device={device}
          heading={heading}
          isLast={isLast}
          isThis={isThis}
          onRevoked={(outcome) => {
            say(outcome);
            heading.current?.focus();
          }}
        />
      </div>
    </li>
  );
}

// An approval code nobody has used yet, by who issued it. The code itself was
// shown once, to them.
function WaitingRow({
  heading,
  say,
  waiting,
}: {
  heading: RefObject<HTMLElement | null>;
  say: Say;
  waiting: WaitingApproval;
}) {
  const change = useHubChange();
  const asked = useConfirmation();
  const name = issuerName(waiting.issuer);
  const issuer = waiting.issuer.kind === 'cli' ? `the ${name}` : name;
  return (
    <li className="col-span-full border-t px-4 py-1">
      <div className="flex min-h-11 items-center justify-between gap-x-3">
        <span className="min-w-0 py-1">
          <span className="block text-sm">Approval code waiting</span>
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            From {issuer}. Expires at <DateTime at={waiting.expiresAt} format="clock" />.
          </span>
        </span>
        <OperatorControl operation="withdraw_approval_code">
          {(blocked) => (
            <button {...asked.trigger} className={ROW_BUTTON} disabled={blocked !== undefined}>
              Withdraw
            </button>
          )}
        </OperatorControl>
      </div>
      <Confirmation
        asked={asked}
        className="pt-1 pb-3"
        confirm="Withdraw code"
        onConfirm={async () =>
          settleWith(
            await change({
              answers: RemovedSchema,
              method: 'DELETE',
              path: `/approval-codes/${waiting.id}`,
            }),
            {
              done: 'Approval code withdrawn.',
              lost: `the code from ${issuer} may or may not be withdrawn`,
              say: (outcome) => {
                say(outcome);
                heading.current?.focus();
              },
            },
          )
        }
        returnTo={heading}
        title={`Withdraw the code from ${issuer}?`}
      >
        It stops working at once. You can issue another.
      </Confirmation>
    </li>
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
  heading,
  outcome,
  read,
  say,
}: {
  className?: string;
  heading: RefObject<HTMLHeadingElement | null>;
  outcome: Outcome | undefined;
  read: AccessRead;
  say: Say;
}) {
  const { access } = useOperator();
  const more = read.omitted.devices;
  let aside: ReactNode;
  if (access.kind === 'reader') {
    aside = (
      <Link className="flex min-h-11 items-center text-sm text-link" to="/access/approve">
        Approve this device
      </Link>
    );
  } else {
    aside = <ApproveAnother read={read} say={say} />;
  }
  return (
    <AccessCard
      aside={aside}
      heading={heading}
      outcome={outcome}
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
            device={device}
            heading={heading}
            isLast={isOnly(read)}
            key={device.id}
            now={read.now}
            say={say}
          />
        ))}
        {read.waiting.map((waiting) => (
          <WaitingRow heading={heading} key={waiting.id} say={say} waiting={waiting} />
        ))}
      </ul>
      {more > 0 && (
        <p className="border-t px-4 py-3 text-xs text-muted-foreground">
          {String(more)} older {more === 1 ? 'device is' : 'devices are'} not shown. On the Hub’s
          System, <code className="font-mono">heimdall-hub access devices</code> lists them all.
        </p>
      )}
    </AccessCard>
  );
}

// A device's own page on a phone: its facts, its name to change, and Revoke.
export function DevicePage({
  heading,
  id,
  onRevoked,
  read,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  id: string;
  onRevoked: (outcome: Outcome) => void;
  read: AccessRead;
}) {
  const device = read.devices.find((each) => each.id === id);
  if (device === undefined) {
    return (
      <>
        <h1 className="pt-1 text-2xl font-semibold">Device not found</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          No approved device is at this address. It may have been revoked.
        </p>
      </>
    );
  }
  return (
    <FoundDevice
      device={device}
      heading={heading}
      isLast={isOnly(read)}
      key={device.id}
      now={read.now}
      onRevoked={onRevoked}
    />
  );
}

const PHONE_CARD = 'mt-4 rounded-xl border p-4 card-surface';

function FoundDevice({
  device,
  heading,
  isLast,
  now,
  onRevoked,
}: {
  device: AccessDevice;
  heading: RefObject<HTMLHeadingElement | null>;
  isLast: boolean;
  now: number;
  onRevoked: (outcome: Outcome) => void;
}) {
  const isThis = useIsThisDevice()(device);
  const revoke = useConfirmation();
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold wrap-anywhere">{device.name}</h1>
      <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
        Approved <Since at={device.approvedAt} isInline now={now} /> by {issuerName(device.issuer)}.{' '}
        {isThis ? 'Used now.' : `${lastUsedText(device.lastUsedAt, now)}.`}
      </p>
      {isThis && (
        <p className="mt-2">
          <ThisDevice />
        </p>
      )}
      <OperatorControl operation="rename_device">
        {(blocked) => (
          <fieldset className={PHONE_CARD} disabled={blocked !== undefined}>
            <RenameForm device={device} />
          </fieldset>
        )}
      </OperatorControl>
      <OperatorControl operation="revoke_device">
        {(blocked) =>
          revoke.isOpen ? null : (
            <button
              {...revoke.trigger}
              className={cn(BUTTON_LOOKS.quiet, 'mt-4 w-full')}
              disabled={blocked !== undefined}
            >
              Revoke device
            </button>
          )
        }
      </OperatorControl>
      <div className={cn(!revoke.isOpen && 'contents')}>
        <RevokeQuestion
          asked={revoke}
          className={PHONE_CARD}
          device={device}
          heading={heading}
          isLast={isLast}
          isThis={isThis}
          onRevoked={onRevoked}
        />
      </div>
    </>
  );
}
