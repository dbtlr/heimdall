import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { cn } from '../lib/utils.ts';

// What both inspectors of the Collectors page share: a paired System's and a retired one's.

// The anchor of a Collector's row, which the phone's way back names, so
// returning from a Collector puts focus back on its row.
export const collectorAnchor = (name: string) => `collector-${name}`;

// One labelled fact in a list of them.
export function Fact({
  children,
  label,
  mono = false,
}: {
  children: ReactNode;
  label: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 text-sm', mono && 'font-mono')}>{children}</dd>
    </div>
  );
}

// The way from a System's inspector to its own page.
export function OpenSystem({ name }: { name: string }) {
  return (
    <Link
      className="flex min-h-11 items-center text-sm text-link hover:underline"
      params={{ name }}
      to="/systems/$name"
    >
      Open System
    </Link>
  );
}

// The phone's way back to the list, at the row it came from.
export function BackToCollectors({ name }: { name: string }) {
  return (
    <Link
      className="flex min-h-11 w-fit items-center text-sm text-link"
      hash={collectorAnchor(name)}
      to="/collectors"
    >
      ‹ Collectors
    </Link>
  );
}
