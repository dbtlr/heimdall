import type { ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { SEGMENT, SEGMENT_SELECTION } from '../ui/segment-look.ts';

// A row of router links that change a shareable view, such as a range or a
// kind, in the compact choice look. Each stays a link, so the view lives in
// the address and Back restores it. Wrap each link's text in ViewLinkLabel.
export function ViewLinks({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label: string;
}) {
  return (
    <nav aria-label={label} className={cn('flex flex-wrap items-center', className)}>
      {children}
    </nav>
  );
}

// Props for one link: the look, and `aria-current` on the view in force.
export const viewLink = (current: boolean, className?: string) => ({
  // A subset match also marks All current when a specific kind is selected.
  activeOptions: { exact: true },
  'aria-current': current ? ('page' as const) : undefined,
  className: cn(SEGMENT, className),
});

export function ViewLinkLabel({ children }: { children: ReactNode }) {
  return <span className={SEGMENT_SELECTION}>{children}</span>;
}
