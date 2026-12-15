import type { ReactNode } from 'react';

// A command an operator can copy, set as a monospace literal. It wraps between
// words and splits a word only when that word alone is wider than the line,
// so a flag and a number such as `-n 50` stay whole.
export function CommandLiteral({ children }: { children: ReactNode }) {
  return (
    <code className="mt-1 block rounded bg-background px-2 py-1 font-mono text-[12.5px] whitespace-pre-wrap wrap-break-word">
      {children}
    </code>
  );
}
