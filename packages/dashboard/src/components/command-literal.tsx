import type { ReactNode } from 'react';

import { cn } from '../lib/utils.ts';

// A command an operator can copy, set as a monospace literal. It wraps between
// words and splits a word only when that word alone is wider than the line,
// so a flag and a number such as `-n 50` stay whole. On the page itself, rather
// than a card, `onPage` gives it a surface that shows.
export function CommandLiteral({
  children,
  onPage = false,
}: {
  children: ReactNode;
  onPage?: boolean;
}) {
  return (
    <code
      className={cn(
        'mt-1 block rounded px-2 py-1 font-mono text-[12.5px] whitespace-pre-wrap wrap-break-word',
        onPage ? 'border bg-secondary' : 'bg-background',
      )}
    >
      {children}
    </code>
  );
}
