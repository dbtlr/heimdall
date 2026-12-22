import { ApprovalCodeIssuedSchema, RemovedSchema } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { useHubChange } from '../lib/use-hub-change.ts';
import type { AccessRead } from '../server/access-types.ts';
import { browser } from './auto-refresh.tsx';
import { OperatorControl } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { codeExpiry, ShownOnce } from './patterns/shown-once.tsx';
import type { CodeExpiry } from './patterns/shown-once.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from './ui/dialog.tsx';

type Issued = { expiry: CodeExpiry; id: string; issuedAt: number; value: string };

// Where a code stands, from what the page last read. A read from before the
// code was issued says nothing of it.
export const codeStanding = (
  { devices, now, omitted, waiting }: AccessRead,
  { id, issuedAt }: Pick<Issued, 'id' | 'issuedAt'>,
): { kind: 'gone' | 'waiting' } | { by: string; kind: 'used' } => {
  const device = devices.find((each) => each.approvalCode === id);
  if (device !== undefined) {
    return { by: device.name, kind: 'used' };
  }
  const isUnseen = now <= issuedAt || omitted.waiting > 0;
  return { kind: isUnseen || waiting.some((each) => each.id === id) ? 'waiting' : 'gone' };
};

// How often the open dialog looks whether the other device has used the code.
const LOOK_EVERY_MS = 3000;

// Issues an approval code and shows it once, in a dialog, since the task goes
// on in another browser. Closing it drops the code and leaves it waiting.
export function ApproveAnother({
  read,
  say,
}: {
  read: AccessRead;
  say: (outcome: Outcome | undefined) => void;
}) {
  const change = useHubChange();
  const trigger = useRef<HTMLButtonElement>(null);
  const [isPending, setPending] = useState(false);
  const [issued, setIssued] = useState<Issued>();
  const issue = async () => {
    if (isPending) {
      return;
    }
    setPending(true);
    say(undefined);
    const sent = await change({
      answers: ApprovalCodeIssuedSchema,
      body: {},
      method: 'POST',
      path: '/approval-codes',
    });
    setPending(false);
    if (sent.kind === 'done') {
      const { approvalCode, change: made } = sent.answer;
      setIssued({
        expiry: codeExpiry({ expiresAt: approvalCode.expiresAt, issuedAt: made.at }),
        id: approvalCode.id,
        issuedAt: Date.parse(made.at),
        value: approvalCode.code,
      });
    } else {
      setIssued(undefined);
      say(outcomeOf(sent));
    }
  };
  return (
    <>
      <OperatorControl operation="issue_approval_code">
        {(blocked) => (
          <button
            aria-disabled={isPending || blocked !== undefined}
            className={BUTTON_LOOKS.quiet}
            onClick={() => {
              if (blocked === undefined) {
                void issue();
              }
            }}
            ref={trigger}
            type="button"
          >
            Approve another device
          </button>
        )}
      </OperatorControl>
      {issued !== undefined && (
        <CodeDialog
          finalFocus={() => trigger.current}
          isPending={isPending}
          issued={issued}
          key={issued.id}
          onAnother={() => {
            void issue();
          }}
          onClose={() => setIssued(undefined)}
          onWithdrawn={() => {
            setIssued(undefined);
            say({ kind: 'done', text: 'Approval code withdrawn.' });
          }}
          read={read}
        />
      )}
    </>
  );
}

function CodeDialog({
  finalFocus,
  isPending,
  issued,
  onAnother,
  onClose,
  onWithdrawn,
  read,
}: {
  finalFocus: () => HTMLElement | null;
  isPending: boolean;
  issued: Issued;
  onAnother: () => void;
  onClose: () => void;
  onWithdrawn: () => void;
  read: AccessRead;
}) {
  const router = useRouter();
  const change = useHubChange();
  const withdraw = useConfirmation();
  const [isExpired, setExpired] = useState(false);
  const standing = codeStanding(read, issued);
  const isWaiting = standing.kind === 'waiting' && !isExpired;
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), issued.expiry.here - Date.now());
    return () => {
      clearTimeout(timer);
    };
  }, [issued]);
  useEffect(
    () =>
      isWaiting
        ? browser.repeat(() => {
            if (!browser.isHidden()) {
              void router.invalidate({ filter: (match) => match.routeId === '/access' });
            }
          }, LOOK_EVERY_MS)
        : undefined,
    [isWaiting, router],
  );
  let status: string;
  if (standing.kind === 'used') {
    status = `${standing.by} used this code and is now approved.`;
  } else if (isExpired) {
    status = 'Nobody used this code.';
  } else if (standing.kind === 'gone') {
    status = 'This code no longer works. It was withdrawn or replaced.';
  } else {
    status =
      'Not used yet. When the other device uses it, it appears in Devices with this device as its approver.';
  }
  const isAsking = withdraw.isOpen && isWaiting;
  return (
    <Dialog
      onOpenChange={(next, details) => {
        if (next) {
          return;
        }
        // Escape, or a press outside, first takes back an open question.
        if (isAsking) {
          details.cancel();
          withdraw.close();
          return;
        }
        onClose();
      }}
      open
    >
      <DialogBackdrop />
      <DialogContent finalFocus={finalFocus} initialFocus="content">
        <header className="px-4 pt-4">
          <DialogTitle>Approve another device</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            On the other device, open More › Changes › Approve and enter this code.
          </p>
        </header>
        <div className="space-y-3 overflow-y-auto px-4 py-3">
          {standing.kind !== 'used' && (
            <ShownOnce
              align="center"
              copy={false}
              expiry={issued.expiry}
              kind="code"
              label="Approval code"
              value={issued.value}
            />
          )}
          <p className="text-[13px] wrap-anywhere" role="status">
            {status}
          </p>
        </div>
        <footer className="border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {!isAsking && (
            <div className="flex flex-wrap justify-between gap-2">
              {isWaiting && (
                <button {...withdraw.trigger} className={BUTTON_LOOKS.quiet}>
                  Withdraw code
                </button>
              )}
              {standing.kind !== 'used' && !isWaiting && (
                <button
                  aria-disabled={isPending}
                  className={BUTTON_LOOKS.quiet}
                  onClick={onAnother}
                  type="button"
                >
                  Issue another code
                </button>
              )}
              <button className={`ml-auto ${BUTTON_LOOKS.primary}`} onClick={onClose} type="button">
                Done
              </button>
            </div>
          )}
          {isWaiting && (
            <Confirmation
              asked={withdraw}
              confirm="Withdraw code"
              onConfirm={() =>
                change({
                  answers: RemovedSchema,
                  method: 'DELETE',
                  path: `/approval-codes/${issued.id}`,
                })
              }
              onDone={onWithdrawn}
              title="Withdraw this code?"
            >
              It stops working at once. You can issue another.
            </Confirmation>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
