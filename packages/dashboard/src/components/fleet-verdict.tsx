import type { ConditionLevel } from '@heimdall/schema';

import { levelCountsText } from '../lib/fleet.ts';
import { MARK_COLOR } from './attention-status.tsx';
import { ConditionGlyph } from './condition-glyph.tsx';

const LEVELS = ['alert', 'warning', 'note'] satisfies ConditionLevel[];

// The open alerts, warnings and notes on the paired Systems, each level's
// count beside its mark, as the header shows them on every page. With no alert
// or warning open it says only that: unknown Services or a quiet System can
// sit behind zero counts, and the header reads no coverage, so it never claims
// the fleet is healthy; Home's sentence says whether it is. Doctor names the fleet explicitly
// because its Hub capacity warning can sit beside zero fleet counts.
export function FleetVerdict({
  counts,
  scoped = false,
}: {
  counts: Record<ConditionLevel, number>;
  scoped?: boolean;
}) {
  if (counts.alert + counts.warning === 0) {
    return (
      <span className="text-right text-[14px] leading-tight font-medium text-balance">
        {scoped ? 'Fleet: no alerts or warnings' : 'No alerts or warnings'}
      </span>
    );
  }
  return (
    <span
      aria-label={levelCountsText(counts)}
      className="flex items-center gap-1.5 text-[15.5px] font-semibold tabular-nums"
      role="img"
    >
      {LEVELS.filter((level) => counts[level] > 0).map((level) => (
        <span className="flex items-center gap-1" key={level}>
          <ConditionGlyph kind={level} />
          <span className={MARK_COLOR[level]}>{String(counts[level])}</span>
        </span>
      ))}
    </span>
  );
}
