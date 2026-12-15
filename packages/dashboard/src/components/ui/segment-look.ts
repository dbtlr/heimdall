// The compact choice look, shared by the segmented control and by router links
// that change a shareable view: a 44 px target around a flat 26 px selection
// with 12 px labels. The chosen segment turns from muted to foreground ink and
// semibold, so it reads without its fill. Style a segment with SEGMENT and its
// label with SEGMENT_SELECTION; mark the choice with `data-checked` or
// `aria-current`.
export const SEGMENT =
  'group flex min-h-11 min-w-11 items-center justify-center px-0.5 text-xs text-muted-foreground outline-none hover:text-foreground data-checked:font-semibold data-checked:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground';

export const SEGMENT_SELECTION =
  'flex h-[26px] items-center gap-1.5 rounded-[5px] px-2.5 whitespace-nowrap group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-ring group-data-checked:bg-secondary group-aria-[current=page]:bg-secondary';
