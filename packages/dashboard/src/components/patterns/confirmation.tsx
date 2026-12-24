import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Sent } from '../../lib/operator.ts';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { OutcomeLine, outcomeOf } from './outcome-line.tsx';
import type { Outcome } from './outcome-line.tsx';
import { TaskButtons, TaskDialog } from './task-dialog.tsx';

type Focus = RefObject<HTMLElement | null>;

// Whether a question is open, and the props of the button that opens it, which stays
// where it is. `close` can name what takes the focus instead of that button.
export const useConfirmation = () => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const next = useRef<Focus>(undefined);
  const [isOpen, setOpen] = useState(false);
  const open = () => {
    next.current = undefined;
    setOpen(true);
  };
  return {
    close: (focus?: Focus) => {
      next.current = focus;
      setOpen(false);
    },
    isOpen,
    next,
    open,
    trigger: {
      'aria-haspopup': 'dialog',
      onClick: open,
      ref: triggerRef,
      type: 'button',
    } as const,
  };
};

type Asked = ReturnType<typeof useConfirmation>;

function Facts({
  heading: Heading,
  items,
  title,
}: {
  heading: 'h3' | 'h4';
  items: readonly ReactNode[];
  title: ReactNode;
}) {
  return (
    <div>
      <Heading className="font-semibold">{title}</Heading>
      <ul className="mt-1 list-disc space-y-1 pl-4 marker:text-muted-foreground">
        {items.map((item, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- a fixed list of sentences.
          <li className="pl-0.5" key={index}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

// What a change takes and what stays, side by side where the part they stand in has
// room.
export function FactLists({
  changes,
  changesTitle,
  heading = 'h4',
  stays,
}: {
  changes?: readonly ReactNode[] | undefined;
  changesTitle: ReactNode;
  heading?: 'h3' | 'h4';
  stays?: readonly ReactNode[] | undefined;
}) {
  return (
    <div className="@container">
      <div className="grid gap-x-4 gap-y-3 @lg:auto-cols-fr @lg:grid-flow-col">
        {changes !== undefined && <Facts heading={heading} items={changes} title={changesTitle} />}
        {stays !== undefined && <Facts heading={heading} items={stays} title="What stays" />}
      </div>
    </div>
  );
}

// Asks once, in a dialog over the page, before a change: the subject in the title,
// what changes and what stays, Cancel and one button. That button is red unless the
// change loses nothing, which `isDestructive={false}` says. It waits for the change
// with both buttons held, closes once it is made, and otherwise stays with the reason
// above them. `returnTo` takes the focus after a change that removes the trigger.
// `lead` stands above the lists and `changesTitle` heads the first one. `outcome` says
// what came of the change in the feature's own words. `settlesMs` ignores a confirming
// press that comes too soon after the question to be an answer to it, such as the
// second of a double tap. `onRefused` takes over a change that was not made, or may not
// have been, and closes the question. A browser that was revoked meanwhile keeps the
// reason and loses the button.
export function Confirmation<T>({
  asked,
  changes,
  changesTitle = 'What changes',
  children,
  confirm,
  isDestructive = true,
  lead,
  onConfirm,
  onDone,
  onRefused,
  outcome,
  returnTo,
  settlesMs = 0,
  stays,
  title,
}: {
  asked: Asked;
  changes?: readonly ReactNode[];
  changesTitle?: ReactNode;
  children?: ReactNode;
  confirm: ReactNode;
  isDestructive?: boolean;
  lead?: ReactNode;
  onConfirm: () => Promise<Sent<T>>;
  onDone?: (answer: T) => void;
  onRefused?: (sent: Exclude<Sent<T>, { kind: 'done' }>) => void;
  outcome?: Outcome | undefined;
  returnTo?: Focus;
  settlesMs?: number;
  stays?: readonly ReactNode[];
  title: ReactNode;
}) {
  const [isPending, setPending] = useState(false);
  const [sent, setSent] = useState<Sent<T>>();
  const askedAt = useRef(0);
  const { close, isOpen, next, trigger } = asked;
  useEffect(() => {
    if (isOpen) {
      askedAt.current = performance.now();
      setSent(undefined);
    }
  }, [isOpen]);
  const isRevoked = sent?.kind === 'refused' && sent.code === 'unauthorized';
  const cancel = () => {
    if (!isPending) {
      close();
    }
  };
  const run = async () => {
    if (isPending || performance.now() - askedAt.current < settlesMs) {
      return;
    }
    setPending(true);
    setSent(undefined);
    const result = await onConfirm();
    setPending(false);
    if (result.kind === 'done') {
      close(returnTo);
      onDone?.(result.answer);
    } else if (onRefused !== undefined) {
      close(returnTo);
      onRefused(result);
    } else {
      setSent(result);
    }
  };
  return (
    <TaskDialog
      foot={
        <>
          <OutcomeLine
            className="not-empty:pb-3"
            outcome={
              isPending
                ? { kind: 'working', text: 'Waiting for the Hub…' }
                : (outcome ?? (sent && outcomeOf(sent)))
            }
          />
          <TaskButtons>
            <button
              aria-disabled={isPending}
              className={BUTTON_LOOKS.quiet}
              onClick={cancel}
              type="button"
            >
              {isRevoked ? 'Close' : 'Cancel'}
            </button>
            {!isRevoked && (
              <button
                aria-disabled={isPending}
                className={BUTTON_LOOKS[isDestructive ? 'danger' : 'primary']}
                onClick={() => {
                  void run();
                }}
                type="button"
              >
                {confirm}
              </button>
            )}
          </TaskButtons>
        </>
      }
      isHeld={isPending}
      isOpen={isOpen}
      onClose={cancel}
      returnTo={[
        {
          get current() {
            return next.current?.current ?? null;
          },
        },
        trigger.ref,
        ...(returnTo === undefined ? [] : [returnTo]),
      ]}
      title={title}
    >
      {lead}
      {(changes !== undefined || stays !== undefined) && (
        <FactLists changes={changes} changesTitle={changesTitle} stays={stays} />
      )}
      {children !== undefined && <div>{children}</div>}
    </TaskDialog>
  );
}
