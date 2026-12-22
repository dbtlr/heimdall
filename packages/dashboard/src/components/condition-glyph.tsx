import type { ConditionLevel } from '@heimdall/schema';

import { cn } from '../lib/utils.ts';

// The mark for a Condition: a square for alert, a triangle for warning, a
// diamond for note, a green ring for one that cleared, and a hollow grey
// ring for evidence that does not confirm a failure. `up` is the green dot of
// something healthy on fresh evidence, and `unpaired` a dashed grey ring for
// a System kept only as history. A level's mark is hollow with a dashed edge for a
// limit that is a draft (`isDraft`).
export function ConditionGlyph({
  className,
  isDraft = false,
  kind,
}: {
  className?: string;
  isDraft?: boolean;
  kind: ConditionLevel | 'cleared' | 'unknown' | 'unpaired' | 'up';
}) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        'size-[11px] flex-none',
        kind === 'alert' && 'fill-status-critical',
        kind === 'warning' && 'fill-status-serious',
        kind === 'note' && 'fill-status-warning',
        kind === 'cleared' && 'fill-none stroke-status-good stroke-2',
        (kind === 'unknown' || kind === 'unpaired') &&
          'fill-none stroke-muted-foreground stroke-[1.6]',
        kind === 'up' && 'fill-status-good',
        isDraft && 'fill-card stroke-[1.6] [stroke-dasharray:2.2_1.5]',
        isDraft && kind === 'alert' && 'stroke-status-critical',
        isDraft && kind === 'warning' && 'stroke-status-serious',
        isDraft && kind === 'note' && 'stroke-status-warning',
        className,
      )}
      viewBox="0 0 12 12"
    >
      {kind === 'alert' && <rect height="10" rx="1.5" width="10" x="1" y="1" />}
      {kind === 'warning' && <path d="M6 .8 11.4 11H.6z" />}
      {kind === 'note' && <path d="M6 .5 11.5 6 6 11.5.5 6z" />}
      {(kind === 'cleared' || kind === 'unknown') && <circle cx="6" cy="6" r="4.2" />}
      {kind === 'unpaired' && <circle cx="6" cy="6" r="4.2" strokeDasharray="2 1.6" />}
      {kind === 'up' && <circle cx="6" cy="6" r="4" />}
    </svg>
  );
}
