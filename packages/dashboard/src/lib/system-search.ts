import { RANGE_MS, RANGES } from '../server/fleet-overview-types.ts';
import type { Range } from '../server/fleet-overview-types.ts';
import { validZone } from './agents-search.ts';
import { atFromSearch, rangeFromSearch } from './range.ts';

export const SYSTEM_TABS = ['now', 'vitals', 'sessions', 'records', 'activity'] as const;
export type SystemTab = (typeof SYSTEM_TABS)[number];

// Existing sample links predate tabs and should still show the selected sample.
// The Activity tab was once called Timeline, and links to it still open it.
// `zone` is the viewer's time zone, which the page adds once the browser tells
// it, as Home and the Agents page do; the 30 d and 1 y buckets follow its days.
// `cpuMemory` and `harnesses` hold each chart group's layout when it differs
// from its default, so a link, Back, and another System keep both choices.
export const systemSearch = (search: Record<string, unknown>) => {
  const at = atFromSearch(search);
  const named = search.tab === 'timeline' ? 'activity' : search.tab;
  return {
    at,
    cpuMemory: search.cpuMemory === 'separate' ? ('separate' as const) : undefined,
    harnesses: search.harnesses === 'overlay' ? ('overlay' as const) : undefined,
    range: rangeFromSearch(search, '12h'),
    tab: SYSTEM_TABS.find((tab) => tab === named) ?? (at === undefined ? 'now' : 'vitals'),
    zone: validZone(search.zone),
  };
};

export type SystemSearch = ReturnType<typeof systemSearch>;

// How a chart group draws its series: on one plot, or a plot each.
export type ChartLayout = 'overlay' | 'separate';

export type ChartGroup = 'cpuMemory' | 'harnesses';

// CPU and memory share one percent scale unless asked apart; the Harnesses
// start in a labelled lane each.
const DEFAULT_LAYOUT: Record<ChartGroup, ChartLayout> = {
  cpuMemory: 'overlay',
  harnesses: 'separate',
};

export const chartLayouts = (
  search: Pick<SystemSearch, ChartGroup>,
): Record<ChartGroup, ChartLayout> => ({
  cpuMemory: search.cpuMemory ?? DEFAULT_LAYOUT.cpuMemory,
  harnesses: search.harnesses ?? DEFAULT_LAYOUT.harnesses,
});

// `search` with one group's layout changed and everything else kept; the
// default is left out of the address.
export const layoutChange = <S extends Pick<SystemSearch, ChartGroup>>(
  search: S,
  group: ChartGroup,
  layout: ChartLayout,
): S => ({ ...search, [group]: layout === DEFAULT_LAYOUT[group] ? undefined : layout });

// The shortest System page range that ends at `now` and still holds `at`, so a
// link to a sample opens on charts that show it; 1 y for anything older.
export const rangeHolding = (at: number, now: number): Range =>
  RANGES.find((range) => now - at <= RANGE_MS[range]) ?? '1y';

// From `lg` the page has one Overview where the phone has Now, Vitals, and
// Sessions; `tab` is the phone tab a link to each opens.
export const DESKTOP_TABS = [
  { name: 'Overview', tab: 'now' },
  { name: 'Records', tab: 'records' },
  { name: 'Activity', tab: 'activity' },
] as const satisfies readonly { name: string; tab: SystemTab }[];

export type DesktopTab = 'overview' | 'records' | 'activity';

export const desktopTab = (tab: SystemTab): DesktopTab =>
  tab === 'records' || tab === 'activity' ? tab : 'overview';
