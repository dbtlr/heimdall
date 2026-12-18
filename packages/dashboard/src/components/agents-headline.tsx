import { costWords } from '../lib/fleet-board.ts';
import { wholeDollars } from '../lib/home-agents.ts';
import { formatCost } from '../lib/time.ts';
import type { AgentsOverview, AgentsRange } from '../server/agents-overview-types.ts';

const RANGE_NAMES: Record<AgentsRange, string> = {
  '30d': '30 days',
  '7d': '7 days',
  today: 'today',
};

// The period's name in running text: "30 days", "today".
export const rangeName = (range: AgentsRange): string => RANGE_NAMES[range];

// What is usually spent by now: whole dollars from $10, cents below.
const usualText = (usd: number) => (usd >= 10 ? wholeDollars(usd) : formatCost(usd));

function Figure({ label, note, value }: { label: string; note: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-[26px] leading-tight font-semibold tabular-nums">{value}</p>
      <p className="text-[13px] text-muted-foreground">{note}</p>
    </div>
  );
}

// The figures beside the page's title: what Today costs against what is
// usually spent by now, and the period's total. The Today range's total is
// Today's, so the two are one figure there. Running Sessions and their
// lifetime cost have a strip of their own. On a phone the figures sit two
// across in a card under the title.
export function AgentsFigures({
  overview,
}: {
  overview: Pick<AgentsOverview, 'range' | 'today' | 'totals' | 'usualByNow'>;
}) {
  const { range, today, totals, usualByNow } = overview;
  return (
    <div className="card-surface grid grid-cols-2 gap-x-6 rounded-xl border p-4 sm:flex sm:flex-wrap sm:gap-x-10 sm:rounded-none sm:border-0 sm:bg-transparent sm:bg-none sm:p-0 sm:shadow-none">
      <Figure
        label="Today"
        note={
          usualByNow === undefined
            ? 'No usual by now yet'
            : `Usually ${usualText(usualByNow)} by now`
        }
        value={costWords(today)}
      />
      {range !== 'today' && (
        <Figure
          label={`Last ${rangeName(range)}`}
          note={
            totals.unpricedRequests > 0
              ? `${String(totals.unpricedRequests)} unpriced`
              : 'Including subagents'
          }
          value={costWords(totals)}
        />
      )}
    </div>
  );
}
