import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { useOperator } from './operator.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { TaskButtons } from './patterns/task-dialog.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// The foot of a form in a task dialog: what came of the last attempt, why nothing can
// be sent now, the way out, and the one button, `send`, that submits the form with the
// id `form`. `isHeld` holds that button while there is nothing to send. A browser that
// may no longer do `operation`, or a form that is `isOver`, keeps the reason and loses
// the button.
export function FormFoot({
  form,
  isHeld = false,
  isOver = false,
  isPending,
  onClose,
  operation,
  outcome,
  send,
}: {
  form: string;
  isHeld?: boolean;
  isOver?: boolean;
  isPending: boolean;
  onClose: () => void;
  operation: string;
  outcome: Outcome | undefined;
  send: string;
}) {
  const state = controlState(useOperator().access, operation);
  const isBlocked = state === 'blocked';
  const isRevoked = state === 'hidden';
  const canSend = !isRevoked && !isOver;
  return (
    <>
      <OutcomeLine
        className="not-empty:pb-3"
        outcome={
          outcome ??
          (isRevoked
            ? { kind: 'failed', text: 'This browser is no longer approved, so nothing changed.' }
            : undefined)
        }
      />
      {isBlocked && (
        <p className="pb-3 text-[13px] text-muted-foreground" id={`${form}-blocked`}>
          {HUB_UNREACHABLE}
        </p>
      )}
      <TaskButtons>
        <button
          aria-disabled={isPending}
          className={BUTTON_LOOKS.quiet}
          onClick={() => {
            if (!isPending) {
              onClose();
            }
          }}
          type="button"
        >
          {canSend ? 'Cancel' : 'Close'}
        </button>
        {canSend && (
          <button
            aria-describedby={isBlocked ? `${form}-blocked` : undefined}
            aria-disabled={isPending || isHeld || isBlocked}
            className={BUTTON_LOOKS.primary}
            form={form}
            type="submit"
          >
            {send}
          </button>
        )}
      </TaskButtons>
    </>
  );
}
