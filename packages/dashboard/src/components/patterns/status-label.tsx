import { Moon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { ConditionGlyph } from '../condition-glyph.tsx';

// A Condition's level or a fact's state. `asleep` is the moon of expected
// sleep, and `unpaired` the dashed ring of a System kept only as history.
export type StatusMark =
  | 'alert'
  | 'asleep'
  | 'cleared'
  | 'note'
  | 'unknown'
  | 'unpaired'
  | 'up'
  | 'warning';

const INK: Record<StatusMark, string> = {
  alert: 'text-status-critical-text',
  asleep: 'text-muted-foreground',
  cleared: 'text-status-good-text',
  note: 'text-status-warning-text',
  unknown: 'text-muted-foreground',
  unpaired: 'text-muted-foreground',
  up: 'text-status-good-text',
  warning: 'text-status-serious-text',
};

// The readable ink for a word beside `mark`, in either theme. A mark's own
// fill is a graphic color and is never used for text.
export const statusInk = (mark: StatusMark) => INK[mark];

// A status as its shared mark and a visible word, so it reads without color.
// The word takes `className`; leave it unset for the mark's own ink, or pass
// muted ink for a fact that asks for no action, such as a recovered restart.
export function StatusLabel({
  children,
  className,
  mark,
}: {
  children: ReactNode;
  className?: string | undefined;
  mark: StatusMark;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark === 'asleep' ? (
        <Moon aria-hidden="true" className="size-3 flex-none text-muted-foreground" />
      ) : (
        <ConditionGlyph kind={mark} />
      )}
      <span className={cn(className ?? statusInk(mark))}>{children}</span>
    </span>
  );
}
