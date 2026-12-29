import { Link, useLinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { anchorOf } from '../lib/attention.ts';
import type { Attention } from '../server/attention-types.ts';

type Props = { children: ReactNode; className?: string; item: Attention; title?: string };

// A link to the System's page at an item. On that page it names a place, not the page
// itself, so it is never the current page, which the router's own Link calls it once it
// has been followed.
function PlaceLink({ children, className, item, title }: Props) {
  const link = useLinkProps({
    className,
    hash: anchorOf(item),
    params: { name: item.system },
    title,
    to: '/systems/$name',
  });
  return (
    <a {...link} aria-current={undefined}>
      {children}
    </a>
  );
}

// A link to an open item: its Condition's page, or for evidence the Hub holds
// no Condition for, the System's page at that item.
export function AttentionLink(props: Props) {
  const { children, className, item, title } = props;
  if (item.conditionId === undefined) {
    return <PlaceLink {...props} />;
  }
  return (
    <Link
      className={className}
      params={{ id: item.conditionId, name: item.system }}
      title={title}
      to="/systems/$name/conditions/$id"
    >
      {children}
    </Link>
  );
}
