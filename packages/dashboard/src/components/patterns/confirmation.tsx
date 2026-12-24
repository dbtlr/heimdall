import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';

import type { Sent } from '../../lib/operator.ts';
import { cn } from '../../lib/utils.ts';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { OutcomeLine, outcomeOf } from './outcome-line.tsx';
import type { Outcome } from './outcome-line.tsx';

// The one confirmation open on the page, so opening another closes it.
let openId: string | undefined;
const listeners = new Set<() => void>();
const setOpen = (id: string | undefined) => {
  openId = id;
  for (const listener of listeners) {
    listener();
  }
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// A confirmation's state and the props of the button that opens it. The button
// can leave the page while its confirmation is open.
export const useConfirmation = () => {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A trigger that left the page, which takes focus once closing brings it back.
  const next = useRef<RefObject<HTMLElement | null>>(undefined);
  const isOpen = useSyncExternalStore(
    subscribe,
    () => openId === id,
    () => false,
  );
  useEffect(
    () => () => {
      if (openId === id) {
        setOpen(undefined);
      }
    },
    [id],
  );
  useEffect(() => {
    if (!isOpen) {
      next.current?.current?.focus();
      next.current = undefined;
    }
  }, [isOpen]);
  // Closes it and moves focus to the trigger, or to `focus`. One that another
  // has replaced is closed already, and focus stays there.
  const close = (focus: RefObject<HTMLElement | null> = triggerRef) => {
    if (openId === id) {
      // At once where it can: the row this belongs to may leave with the change.
      if (focus.current === null) {
        next.current = focus;
      } else {
        focus.current.focus();
      }
      setOpen(undefined);
    }
  };
  const open = () => setOpen(id);
  return {
    close,
    id,
    isOpen,
    open,
    trigger: {
      'aria-controls': isOpen ? id : undefined,
      'aria-expanded': isOpen,
      onClick: () => (isOpen ? close() : open()),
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

// What a change takes and what stays, side by side where there is room. `isNarrow` puts
// one above the other from 1024 px until `xl` too, where an inspector shares the page
// with its list and a menu.
export function FactLists({
  changes,
  changesTitle,
  heading = 'h4',
  isNarrow,
  stays,
}: {
  changes?: readonly ReactNode[] | undefined;
  changesTitle: ReactNode;
  heading?: 'h3' | 'h4';
  isNarrow: boolean;
  stays?: readonly ReactNode[] | undefined;
}) {
  return (
    <div
      className={cn(
        'grid gap-x-4 gap-y-3 sm:auto-cols-fr sm:grid-flow-col',
        isNarrow && 'lg:max-xl:grid-flow-row',
      )}
    >
      {changes !== undefined && <Facts heading={heading} items={changes} title={changesTitle} />}
      {stays !== undefined && <Facts heading={heading} items={stays} title="What stays" />}
    </div>
  );
}

// Asks once, in place, before a destructive change: the subject in the title,
// what changes and what stays, one red button and Cancel. A change that loses
// nothing is not `isDestructive`, and its button is not red. Opening it moves
// focus to the title, and Escape or Cancel gives it back to the trigger. It
// waits for the change with both buttons held, closes once it is made, and
// otherwise stays with the reason under the buttons. `returnTo` takes focus
// after a change that removes the trigger. `lead` stands above the lists and
// `changesTitle` heads the first one. `FactLists` says what `isNarrow` does. With `foot`,
// the buttons and what came of the change stand in that element instead of under the
// question, such as the pinned foot of an inspector, with what came of it first.
// `outcome` says that in the feature's own words. `settlesMs` ignores a confirming press
// that comes too soon after the question to be an answer to it, such as the second of a
// double tap. `onRefused` takes over a change that was not made, or may not have been, and
// closes the question.
export function Confirmation<T>({
  asked,
  changes,
  changesTitle = 'What changes',
  children,
  className,
  confirm,
  foot,
  isDestructive = true,
  isNarrow = false,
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
  className?: string;
  confirm: ReactNode;
  // Null until the page has it.
  foot?: HTMLElement | null;
  isDestructive?: boolean;
  isNarrow?: boolean;
  lead?: ReactNode;
  onConfirm: () => Promise<Sent<T>>;
  onDone?: (answer: T) => void;
  onRefused?: (sent: Exclude<Sent<T>, { kind: 'done' }>) => void;
  outcome?: Outcome | undefined;
  returnTo?: RefObject<HTMLElement | null>;
  settlesMs?: number;
  stays?: readonly ReactNode[];
  title: ReactNode;
}) {
  const [isPending, setPending] = useState(false);
  const [sent, setSent] = useState<Sent<T>>();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const askedAt = useRef(0);
  const { isOpen } = asked;
  useEffect(() => {
    if (isOpen) {
      askedAt.current = performance.now();
      titleRef.current?.focus();
    } else {
      // Not on opening: an answer that brings a question back has set it by then.
      setSent(undefined);
    }
  }, [isOpen]);
  // One whose change is out stays, so its outcome has a place to show.
  if (!isOpen && !isPending) {
    return null;
  }
  const cancel = () => {
    if (!isPending) {
      asked.close();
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
      asked.close(returnTo);
      onDone?.(result.answer);
    } else if (onRefused !== undefined) {
      asked.close(returnTo);
      onRefused(result);
    } else {
      asked.open();
      setSent(result);
    }
  };
  const line = (
    <OutcomeLine
      className={foot === undefined ? 'not-empty:pt-2' : 'not-empty:pb-2.5'}
      outcome={
        isPending
          ? { kind: 'working', text: 'Waiting for the Hub…' }
          : (outcome ?? (sent && outcomeOf(sent)))
      }
    />
  );
  const answers = (
    <div>
      {foot !== undefined && line}
      <div className={cn('flex flex-wrap gap-2', foot !== undefined && 'items-stretch')}>
        <button
          aria-disabled={isPending}
          className={cn(
            BUTTON_LOOKS[isDestructive ? 'danger' : 'primary'],
            'wrap-anywhere',
            foot !== undefined && 'min-w-0 py-2 max-sm:flex-1',
          )}
          onClick={() => {
            void run();
          }}
          type="button"
        >
          {confirm}
        </button>
        <button
          aria-disabled={isPending}
          className={BUTTON_LOOKS.quiet}
          onClick={cancel}
          type="button"
        >
          Cancel
        </button>
      </div>
      {foot === undefined && line}
    </div>
  );
  return (
    <div
      aria-labelledby={`${asked.id}-title`}
      className={cn('space-y-3 text-[13px]', className)}
      id={asked.id}
      onKeyDown={({ key }) => {
        if (key === 'Escape') {
          cancel();
        }
      }}
      role="group"
    >
      <h3
        className="rounded-sm text-base font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
        id={`${asked.id}-title`}
        ref={titleRef}
        tabIndex={-1}
      >
        {title}
      </h3>
      {lead}
      {(changes !== undefined || stays !== undefined) && (
        <FactLists
          changes={changes}
          changesTitle={changesTitle}
          isNarrow={isNarrow}
          stays={stays}
        />
      )}
      {children !== undefined && (
        <div className={cn(changes !== undefined && 'text-muted-foreground')}>{children}</div>
      )}
      {foot === undefined ? answers : foot !== null && createPortal(answers, foot)}
    </div>
  );
}
