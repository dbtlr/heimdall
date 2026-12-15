import { X } from 'lucide-react';
import type { ReactNode } from 'react';

// A filter's visible pill: its value and a remove mark, inside whatever 44 px
// target removes it. A filter kept in the URL can use a router link instead.
export function FilterPillLabel({ children }: { children: ReactNode }) {
  return (
    <span className="flex min-h-[26px] max-w-full items-center gap-1.5 rounded-full border bg-secondary px-2.5 py-0.5 text-xs wrap-anywhere text-foreground group-hover:border-foreground">
      {children}
      <X aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
    </span>
  );
}
