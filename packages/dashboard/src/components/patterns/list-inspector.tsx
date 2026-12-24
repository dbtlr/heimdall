import { ChevronRight } from 'lucide-react';
import { createContext, useContext, useEffect, useId } from 'react';
import type { ComponentProps, ReactElement, ReactNode, RefObject } from 'react';

import { keyboardInset } from '../../lib/keyboard-inset.ts';
import { cn } from '../../lib/utils.ts';
import { OperatorControl } from '../operator.tsx';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { OutcomeLine } from './outcome-line.tsx';
import type { Outcome } from './outcome-line.tsx';
import { DraftLabel } from './source-label.tsx';
import { TaskButtons } from './task-dialog.tsx';

// A list whose rows open an inspector: beside the list from 1024 px, where the
// inspector stays in view as the list scrolls, and in place of the list below
// that. The address holds which row is open. `isOpen` is whether it names one:
// from 1024 px the inspector shows the first row until it does.
export function ListInspector({
  inspector,
  isOpen,
  list,
}: {
  inspector: ReactNode;
  isOpen: boolean;
  list: ReactNode;
}) {
  return (
    <div className="lg:grid lg:grid-cols-[clamp(17.5rem,26vw,25rem)_minmax(0,1fr)] lg:items-start lg:gap-4">
      <div className={cn('min-w-0', isOpen && 'max-lg:hidden')}>{list}</div>
      <div className={cn('min-w-0 max-w-[64rem] lg:sticky lg:top-4', !isOpen && 'max-lg:hidden')}>
        {inspector}
      </div>
    </div>
  );
}

// One row of the list. `link` is a router link that opens it and covers the row,
// and its `children` become the row's name. `draft` says what is not applied.
export function InspectorRow({
  children,
  draft,
  isShowing,
  link,
}: {
  children: ReactNode;
  draft?: string | undefined;
  isShowing: boolean;
  link: (props: { 'aria-describedby': string; className: string }) => ReactElement;
}) {
  const id = useId();
  return (
    <li
      className={cn(
        'relative border-t border-l-[3px] border-l-transparent py-2.5 pr-4 pl-[13px] text-[13px] hover:bg-accent has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2',
        isShowing && 'lg:border-l-select lg:bg-secondary',
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">
          {link({
            'aria-describedby': id,
            className: 'outline-none after:absolute after:inset-0',
          })}
        </h3>
        <span
          aria-hidden="true"
          className={cn('text-link max-lg:hidden', isShowing && 'font-semibold text-select')}
        >
          {isShowing ? 'Showing' : 'View'}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 flex-none self-center text-muted-foreground lg:hidden"
        />
      </div>
      <div className="mt-0.5 space-y-1" id={id}>
        {children}
        {draft !== undefined && <DraftLabel>{draft}</DraftLabel>}
      </div>
    </li>
  );
}

// Keeps what sits at the foot of a phone page above the on-screen keyboard, and
// takes the tab bar away while the keyboard is up. The page itself does not
// shrink for it.
const useKeyboardInset = () => {
  useEffect(() => {
    const viewport = globalThis.visualViewport;
    if (viewport == null) {
      return undefined;
    }
    const root = document.documentElement;
    const follow = () => {
      const inset = keyboardInset({
        height: viewport.height,
        isTyping: document.activeElement?.matches('input, textarea') === true,
        offsetTop: viewport.offsetTop,
        pageHeight: globalThis.innerHeight,
        scale: viewport.scale,
      });
      root.toggleAttribute('data-keyboard', inset !== undefined);
      if (inset === undefined) {
        root.style.removeProperty('--keyboard-inset');
      } else {
        root.style.setProperty('--keyboard-inset', `${String(inset)}px`);
        // Clear of the foot, which has just moved up over it.
        if (document.activeElement instanceof HTMLInputElement) {
          document.activeElement.scrollIntoView({ block: 'nearest' });
        }
      }
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
      root.removeAttribute('data-keyboard');
      root.style.removeProperty('--keyboard-inset');
    };
  }, []);
};

const HeadingContext = createContext<RefObject<HTMLHeadingElement | null>>({ current: null });

// The title of the inspector around a control, which takes the focus of one that
// removes itself and leaves nothing in its place.
export const useInspectorHeading = () => useContext(HeadingContext);

// The inspector: one card with its title pinned at the top and `bar` pinned at
// the bottom, and only `children` between them scrolling. Below 1024 px it is a
// page: `back` leads to the list, and `bar` sits above the tab bar. `action` is
// the title row's control on desktop, which `bar` offers on a phone. `link` stands in
// the title row at every width instead, and leads to more about the subject. `isPlain`
// leaves out the selection's edge, for an inspector beside a list that has none.
export function Inspector({
  action,
  back,
  bar,
  children,
  heading,
  isPlain = false,
  link,
  title,
}: {
  action?: ReactNode;
  back: ReactNode;
  bar?: ReactNode;
  children: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  isPlain?: boolean;
  link?: ReactNode;
  title: string;
}) {
  const id = useId();
  useKeyboardInset();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'flex flex-col max-lg:-mb-8 max-lg:pb-[max(0px,var(--keyboard-inset,0px)-var(--tab-space))] max-lg:min-h-[calc(100dvh-3.25rem-env(safe-area-inset-top)-var(--tab-space))] lg:max-h-[calc(100dvh-11rem)] lg:overflow-hidden lg:rounded-xl lg:border lg:card-surface',
        !isPlain && 'lg:border-t-[3px] lg:border-t-select',
      )}
    >
      <div className="lg:hidden">{back}</div>
      <header className="flex items-center justify-between gap-x-4 max-lg:pb-3 lg:min-h-16 lg:flex-none lg:border-b lg:px-4 lg:py-2.5">
        <h2
          className="rounded-sm text-2xl font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 lg:text-base"
          id={id}
          ref={heading}
          tabIndex={-1}
        >
          {title}
        </h2>
        {link !== undefined && <div className="flex-none">{link}</div>}
        <div className="flex flex-none items-center gap-2 empty:hidden max-lg:hidden">{action}</div>
      </header>
      <div
        className={cn(
          !isPlain && 'max-lg:border-t-[3px] max-lg:border-t-select',
          'max-lg:mb-4 max-lg:rounded-xl max-lg:border max-lg:card-surface max-lg:[&_:is(a,button,input,select)]:scroll-mb-[calc(var(--keyboard-inset,0px)+11rem)] max-lg:[&_h3[tabindex]]:scroll-mb-96 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain',
        )}
      >
        <HeadingContext value={heading}>{children}</HeadingContext>
      </div>
      <div className="relative z-10 max-lg:sticky max-lg:bottom-[var(--keyboard-inset,var(--tab-space))] max-lg:-mx-3.5 max-lg:mt-auto max-lg:bg-background max-lg:shadow-[0_4px_0_var(--background)] sm:max-lg:-mx-[22px] lg:flex-none">
        {bar}
      </div>
    </section>
  );
}

// One part of an inspector's middle, under a rule.
export function InspectorPart({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('px-4 py-4 text-[13px] not-first:border-t max-sm:px-3.5', className)}
      {...props}
    />
  );
}

const BAR = 'px-4 py-3 sm:max-lg:px-[22px]';

// `isHeld` is while what the press asked for is on its way.
type Trigger = {
  isHeld?: boolean;
  label: string;
  onOpen: () => void;
  ref?: RefObject<HTMLButtonElement | null>;
};

// Opens the editor. The title row holds it on desktop, and `RestBar` on a phone.
export function InspectorTrigger({
  blocked,
  className,
  trigger: { isHeld, label, onOpen, ref },
}: {
  blocked: string | undefined;
  className?: string;
  trigger: Trigger;
}) {
  return (
    <button
      aria-disabled={isHeld}
      className={cn(BUTTON_LOOKS.quiet, 'min-w-0 wrap-anywhere', className)}
      disabled={blocked !== undefined}
      onClick={onOpen}
      ref={ref}
      type="button"
    >
      {label}
    </button>
  );
}

// The foot of an inspector at rest: what came of the last change with the way
// `back` to the list on a phone, why this inspector's controls are disabled, and on
// a phone the trigger. `next` is what to do after the change instead, at every
// width: it takes the trigger's place, which the feature then keeps in the
// inspector's middle. With `isWide` the trigger stands here at every width, for a title
// row that has no room for it. It takes no room for a browser that can do no
// `operation`, which is what the trigger starts. `isNews` is whether the outcome is of
// something this page did, whose pressed button it then takes the focus of.
export function RestBar({
  back,
  isNews = true,
  isWide = false,
  next,
  operation,
  outcome,
  trigger,
}: {
  back?: ReactNode;
  isNews?: boolean;
  isWide?: boolean;
  next?: ReactNode;
  operation: string;
  outcome: Outcome | undefined;
  trigger?: Trigger | undefined;
}) {
  const isSaying = outcome !== undefined;
  const isLast = !isSaying && trigger === undefined;
  return (
    <>
      <OutcomeLine
        className={cn(isSaying && `${BAR} border-t`)}
        keepsFocus={isNews}
        outcome={outcome}
      />
      <OperatorControl operation={operation}>
        {(blocked) =>
          blocked !== undefined && (
            <p
              className={cn(
                BAR,
                'border-t text-[13px] text-muted-foreground',
                !isLast && (isWide ? 'pb-2.5' : 'max-lg:pb-0'),
              )}
            >
              {blocked}
            </p>
          )
        }
      </OperatorControl>
      <div className={cn('flex items-center', next === undefined && !isWide && 'lg:hidden')}>
        {isSaying && back !== undefined && (
          <div className={cn(BAR, 'pt-0 pr-0 sm:max-lg:pr-0 lg:hidden')}>{back}</div>
        )}
        {next !== undefined && <div className={cn(BAR, 'min-w-0 flex-1 pt-0')}>{next}</div>}
        {next === undefined && trigger !== undefined && (
          <OperatorControl operation={operation}>
            {(blocked) => (
              <div
                className={cn(
                  BAR,
                  'min-w-0 flex-1',
                  isSaying ? 'pt-0' : blocked === undefined && 'border-t',
                )}
              >
                <InspectorTrigger
                  blocked={blocked}
                  className={isWide ? 'max-sm:w-full' : 'w-full'}
                  trigger={trigger}
                />
              </div>
            )}
          </OperatorControl>
        )}
      </div>
    </>
  );
}

// The foot of an editor in a task dialog: why the last attempt was refused, how much
// is not applied with the way to discard it, then Close, which keeps the draft, and the
// one button that sends it. `blocked` is why nothing can be sent now, and `working` what
// it does while it is held, if not waiting for the Hub to store it. A browser that was
// revoked while it edits (`isRevoked`) keeps the reason and what it typed, and loses the
// button.
export function EditBar({
  apply,
  applyRef,
  blocked,
  canApply,
  draft,
  isPending,
  isRevoked = false,
  onApply,
  onClose,
  onDiscard,
  outcome,
  working = 'Waiting for the Hub…',
}: {
  apply: string;
  // The apply button, for a question it opens to give focus back to.
  applyRef?: RefObject<HTMLButtonElement | null>;
  blocked: string | undefined;
  canApply: boolean;
  draft: string | undefined;
  isPending: boolean;
  isRevoked?: boolean;
  onApply: () => void;
  onClose: () => void;
  onDiscard: () => void;
  outcome: Outcome | undefined;
  working?: string;
}) {
  const reason = useId();
  const isHeld = isPending || blocked !== undefined || !canApply;
  const unlessPending = (act: () => void) => () => {
    if (!isPending) {
      act();
    }
  };
  return (
    <div className="space-y-1.5">
      <OutcomeLine
        // Out of the layout while it is empty, and still there for a screen reader.
        className="empty:m-0"
        outcome={isPending ? { kind: 'working', text: working } : outcome}
      />
      {blocked !== undefined && !isRevoked && (
        <p className="text-[13px] text-muted-foreground" id={reason}>
          {blocked}
        </p>
      )}
      <div className="flex min-h-11 items-center justify-between gap-2 text-[13px]">
        {draft === undefined ? (
          <span className="text-muted-foreground">Nothing changed yet</span>
        ) : (
          <>
            <DraftLabel>{draft}</DraftLabel>
            <button
              aria-disabled={isPending}
              className={cn(BUTTON_LOOKS.text, '-mr-2 underline')}
              onClick={unlessPending(onDiscard)}
              type="button"
            >
              Discard
            </button>
          </>
        )}
      </div>
      <TaskButtons>
        <button
          aria-disabled={isPending}
          className={BUTTON_LOOKS.quiet}
          onClick={unlessPending(onClose)}
          type="button"
        >
          Close
        </button>
        {!isRevoked && (
          <button
            aria-describedby={blocked === undefined ? undefined : reason}
            aria-disabled={isHeld}
            className={BUTTON_LOOKS.primary}
            onClick={() => {
              if (!isHeld) {
                onApply();
              }
            }}
            ref={applyRef}
            type="button"
          >
            {apply}
          </button>
        )}
      </TaskButtons>
    </div>
  );
}
