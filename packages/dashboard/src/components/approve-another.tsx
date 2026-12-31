import { ApprovalCodeIssuedSchema, RemovedSchema } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import { isLoadRunning } from '../lib/refresh.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { cn } from '../lib/utils.ts';
import type { AccessRead } from '../server/access-types.ts';
import { browser } from './auto-refresh.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { notify } from './patterns/notice.tsx';
import { OutcomeLine, outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { codeExpiry, ShownOnce } from './patterns/shown-once.tsx';
import type { CodeExpiry } from './patterns/shown-once.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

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

// The approval code this page issued last. The page holds it until it is left, so
// closing its dialog leaves the code waiting and `show` opens it again.
export const useApprovalCode = () => {
  const { send } = useOperator();
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [isPending, setPending] = useState(false);
  const [isShown, setShown] = useState(false);
  const [issued, setIssued] = useState<Issued>();
  const [isWithdrawn, setWithdrawn] = useState(false);
  const [problem, setProblem] = useState<Outcome>();
  const issue = async () => {
    if (isPending) {
      return;
    }
    setPending(true);
    setProblem(undefined);
    // Not `useHubChange`: the code shows without waiting for the page to be read again.
    const sent = await send({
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
      setWithdrawn(false);
      setShown(true);
      return;
    }
    const outcome = outcomeOf(sent);
    if (isShown) {
      setProblem(outcome);
    } else if (outcome !== undefined) {
      notify(outcome);
    }
  };
  return {
    // The code that can be shown again.
    heldId: isWithdrawn ? undefined : issued?.id,
    hide: () => setShown(false),
    isPending,
    isShown,
    issue,
    issued,
    opener,
    problem,
    show: (button: HTMLButtonElement) => {
      opener.current = button;
      setProblem(undefined);
      setShown(true);
    },
    trigger,
    // Its dialog stays on the page while it closes, to give the focus back.
    withdrawn: () => {
      setShown(false);
      setWithdrawn(true);
    },
  };
};

type ApprovalCode = ReturnType<typeof useApprovalCode>;

export function ApproveAnother({ code }: { code: ApprovalCode }) {
  return (
    <OperatorControl operation="issue_approval_code">
      {(blocked) => (
        <button
          aria-disabled={code.isPending || blocked !== undefined}
          aria-haspopup="dialog"
          className={BUTTON_LOOKS.quiet}
          onClick={() => {
            if (blocked === undefined) {
              code.opener.current = code.trigger.current;
              void code.issue();
            }
          }}
          ref={code.trigger}
          type="button"
        >
          Approve another device
        </button>
      )}
    </OperatorControl>
  );
}

const COMMAND = cn(BUTTON_LOOKS.text, '-mx-2 underline');

// Shows an approval code and follows it, since the task goes on in another browser.
export function ApprovalCodeDialog({
  code,
  heading,
  issued,
  read,
}: {
  code: ApprovalCode;
  heading: RefObject<HTMLElement | null>;
  issued: Issued;
  read: AccessRead;
}) {
  const router = useRouter();
  const change = useHubChange();
  const withdraw = useConfirmation();
  const [isWithdrawing, setWithdrawing] = useState(false);
  // The code that the question is about, which another one can replace meanwhile.
  const [askedId, setAskedId] = useState<string>();
  const [expiredId, setExpiredId] = useState<string>();
  const { expiry, id, value } = issued;
  const standing = codeStanding(read, issued);
  const isExpired = expiredId === id;
  const isWaiting = standing.kind === 'waiting' && !isExpired;
  const isFollowed = isWaiting && code.isShown;
  useEffect(() => {
    const timer = setTimeout(() => setExpiredId(id), expiry.here - Date.now());
    return () => {
      clearTimeout(timer);
    };
  }, [expiry, id]);
  useEffect(
    () =>
      isFollowed
        ? browser.repeat(() => {
            // A slow read is left to end, also the one that withdrawing the code waits for.
            if (!browser.isHidden() && !isLoadRunning(router.state)) {
              void router.invalidate({ filter: (match) => match.routeId === '/access' });
            }
          }, LOOK_EVERY_MS)
        : undefined,
    [isFollowed, router],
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
  return (
    <TaskDialog
      foot={
        <>
          <OutcomeLine
            className="not-empty:pb-3"
            outcome={
              code.isPending ? { kind: 'working', text: 'Waiting for the Hub…' } : code.problem
            }
          />
          <TaskButtons>
            <button
              aria-disabled={code.isPending}
              className={BUTTON_LOOKS.primary}
              onClick={() => {
                if (!code.isPending) {
                  code.hide();
                }
              }}
              type="button"
            >
              Done
            </button>
          </TaskButtons>
        </>
      }
      isHeld={code.isPending}
      isKept
      isOpen={code.isShown}
      onClose={code.hide}
      returnTo={[code.opener, code.trigger, heading]}
      title="Approve another device"
    >
      <p className="text-muted-foreground">
        On the other device, open More › Changes › Approve and enter this code.
      </p>
      {standing.kind !== 'used' && (
        <div>
          <ShownOnce
            align="center"
            copy={false}
            expiry={expiry}
            kind="code"
            label="Approval code"
            value={value}
          />
          {isWaiting ? (
            <OperatorControl operation="withdraw_approval_code">
              {(blocked) => (
                <button
                  {...withdraw.trigger}
                  className={COMMAND}
                  disabled={blocked !== undefined}
                  onClick={() => {
                    setAskedId(id);
                    withdraw.open();
                  }}
                >
                  Withdraw code
                </button>
              )}
            </OperatorControl>
          ) : (
            <OperatorControl operation="issue_approval_code">
              {(blocked) => (
                <button
                  aria-disabled={code.isPending}
                  className={COMMAND}
                  disabled={blocked !== undefined}
                  onClick={() => {
                    void code.issue();
                  }}
                  type="button"
                >
                  Issue another code
                </button>
              )}
            </OperatorControl>
          )}
        </div>
      )}
      <p className="text-[13px] wrap-anywhere" role="status">
        {status}
      </p>
      <Confirmation
        // A code that was used or ran out meanwhile leaves nothing to ask about, and the
        // question is never about the next one.
        asked={{
          ...withdraw,
          isOpen: withdraw.isOpen && (isWithdrawing || (isWaiting && askedId === id)),
        }}
        confirm="Withdraw code"
        onConfirm={async () => {
          setWithdrawing(true);
          const sent = await change({
            answers: RemovedSchema,
            method: 'DELETE',
            path: `/approval-codes/${id}`,
          });
          setWithdrawing(false);
          return sent;
        }}
        onDone={() => {
          code.withdrawn();
          notify({ kind: 'done', text: 'Approval code withdrawn.' });
        }}
        operation="withdraw_approval_code"
        title="Withdraw this code?"
      >
        It stops working at once. You can issue another.
      </Confirmation>
    </TaskDialog>
  );
}
