import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { copyShown } from '../../lib/copy.ts';
import { formatClock } from '../../lib/time.ts';
import { cn } from '../../lib/utils.ts';
import { InZone } from '../date-time.tsx';
import { BUTTON_LOOKS } from '../ui/button-look.ts';

// When a code ends, by the Hub's clock, and when that is on this device's.
export type CodeExpiry = { at: number; here: number };

// The expiry of a code whose answer has just arrived. It counts the code's life
// from now on this device, so a clock that disagrees with the Hub's does not
// shorten or lengthen it.
export const codeExpiry = (
  { expiresAt, issuedAt }: { expiresAt: string; issuedAt: string },
  now = Date.now(),
): CodeExpiry => {
  const at = Date.parse(expiresAt);
  return { at, here: now + at - Date.parse(issuedAt) };
};

// The time left on a code: "9 min 51 s", or "51 s" in its last minute.
export const codeLeft = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0
    ? `${String(seconds)} s`
    : `${String(minutes)} min ${String(seconds % 60)} s`;
};

// How long a one-use code still works, counting down.
export function ExpiryLine({ expiry }: { expiry: CodeExpiry }) {
  const [now, setNow] = useState(() => Date.now());
  const isOver = now >= expiry.here;
  useEffect(() => {
    if (isOver) {
      return undefined;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
    };
  }, [isOver]);
  return isOver ? (
    <>Expired. Issue another code.</>
  ) : (
    <>
      Works once. Expires in <span className="tabular-nums">{codeLeft(expiry.here - now)}</span>
      <InZone>{(timeZone) => `, at ${formatClock(expiry.at, timeZone)}`}</InZone>.
    </>
  );
}

// How long Copy answers before it offers to copy again.
const ANSWER_MS = 2000;

// Copies what `shown` displays, and says so on the button and to a screen
// reader. The button keeps the width of its longer label.
export function CopyButton({
  className,
  label = 'Copy',
  shown,
  text,
}: {
  className?: string;
  label?: string | undefined;
  shown: RefObject<HTMLElement | null>;
  text: string;
}) {
  const [answer, setAnswer] = useState<'copied' | 'refused'>();
  useEffect(() => {
    if (answer !== 'copied') {
      return undefined;
    }
    const timer = setTimeout(() => setAnswer(undefined), ANSWER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [answer]);
  const isCopied = answer === 'copied';
  return (
    <span className={cn('flex flex-col', className)}>
      <button
        aria-label={label}
        className={cn(BUTTON_LOOKS.quiet, 'grid place-items-center')}
        onClick={() => {
          void (async () => {
            setAnswer((await copyShown(text, shown.current)) ? 'copied' : 'refused');
          })();
        }}
        type="button"
      >
        <span
          className={cn('col-start-1 row-start-1 flex items-center gap-2', isCopied && 'invisible')}
        >
          <Copy aria-hidden="true" className="size-4" /> {label}
        </span>
        <span
          aria-hidden="true"
          className={cn(
            'col-start-1 row-start-1 flex items-center gap-2',
            !isCopied && 'invisible',
          )}
        >
          <Check className="size-4" /> Copied
        </span>
      </button>
      <span
        className={cn('text-xs text-muted-foreground not-empty:pt-1', isCopied && 'sr-only')}
        role="status"
      >
        {isCopied && 'Copied'}
        {answer === 'refused' && 'Not copied. The text is selected: copy it from there.'}
      </span>
    </span>
  );
}

// A code or a token in the one place it is ever shown. `children` says what it
// is for or how to recover it, and `expiry` counts down a code. A `command` that
// carries the code stands beside Copy and is what Copy takes. On a page the
// panel is a card of its own; on a card it takes the page's surface. It takes
// focus when it appears, except in a dialog, which places focus itself. Keep the
// value in the state of the page that asked for it, so leaving drops it.
export function ShownOnce({
  align = 'start',
  children,
  className,
  command,
  copy = true,
  copyLabel,
  expiry,
  kind,
  label,
  on = 'card',
  value,
}: {
  align?: 'center' | 'start';
  children?: ReactNode;
  className?: string;
  command?: string;
  copy?: boolean;
  copyLabel?: string | undefined;
  expiry?: CodeExpiry;
  kind: 'code' | 'token';
  label: string;
  on?: 'card' | 'page';
  value: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const shown = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panel.current?.closest('[role="dialog"]') === null) {
      panel.current.focus();
    }
  }, []);
  const isCode = kind === 'code';
  const literal = isCode ? command : value;
  return (
    <div
      aria-label={label}
      className={cn(
        'space-y-2 border p-4 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2',
        on === 'page' ? 'card-surface rounded-xl' : 'rounded-lg bg-background',
        align === 'center' && 'text-center',
        className,
      )}
      ref={panel}
      role="group"
      tabIndex={-1}
    >
      {isCode ? (
        <p>
          <code
            className="font-mono text-[26px] leading-tight font-semibold tracking-[0.14em] whitespace-nowrap select-all"
            ref={command === undefined ? shown : undefined}
            translate="no"
          >
            {value}
          </code>
        </p>
      ) : (
        <p className="font-semibold">Copy this token now. It is shown only once.</p>
      )}
      {expiry !== undefined && (
        <p className="text-muted-foreground">
          <ExpiryLine expiry={expiry} />
        </p>
      )}
      {(literal !== undefined || copy) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {literal !== undefined && (
            <code
              className="min-w-0 font-mono wrap-anywhere whitespace-pre-wrap select-all"
              ref={shown}
              translate="no"
            >
              {literal}
            </code>
          )}
          {copy && (
            <CopyButton
              className="max-sm:w-full"
              label={copyLabel}
              shown={shown}
              text={literal ?? value}
            />
          )}
        </div>
      )}
      {children !== undefined && <div className="text-xs text-muted-foreground">{children}</div>}
    </div>
  );
}
