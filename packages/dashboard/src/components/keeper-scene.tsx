import { Link } from '@tanstack/react-router';
import type { LinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { cn } from '../lib/utils.ts';
import { KeeperArt } from './keeper-art.tsx';
import type { KeeperPose } from './keeper-art.tsx';

// An action under a scene's words: link ink, a 44 px target, and a chevron
// after a link.
const ACTION =
  'inline-flex min-h-11 items-center gap-[7px] text-sm font-[550] text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring @max-[34rem]:text-[13px]';

function Chevron() {
  return (
    <span aria-hidden="true" className="text-xl leading-none">
      ›
    </span>
  );
}

// A link to another dashboard page.
export function SceneLink({ children, ...link }: LinkProps & { children: ReactNode }) {
  return (
    <Link className={ACTION} {...link}>
      {children}
      <Chevron />
    </Link>
  );
}

// A link to the Heimdall guides, outside the dashboard.
export function SceneGuide({ children, href }: { children: ReactNode; href: string }) {
  return (
    <a className={ACTION} href={href} rel="noreferrer">
      {children}
      <Chevron />
    </a>
  );
}

// A button that reads the page again, with the circling arrow.
export function SceneRetry({
  busy,
  children,
  onRetry,
}: {
  busy: boolean;
  children: ReactNode;
  onRetry: () => Promise<void>;
}) {
  return (
    <button
      aria-disabled={busy || undefined}
      className={cn(ACTION, 'cursor-pointer aria-disabled:cursor-progress')}
      onClick={busy ? undefined : () => void onRetry()}
      type="button"
    >
      <svg
        aria-hidden="true"
        className="size-4 fill-none stroke-current stroke-[1.8]"
        strokeLinecap="round"
        strokeLinejoin="round"
        viewBox="0 0 20 20"
      >
        <path d="M3 4v5h5M3 9a7 7 0 1 1 1 5" />
      </svg>
      {busy ? 'Retrying…' : children}
    </button>
  );
}

// A full-page state marked by the bridge keeper: the drawing beside a title,
// what the state means and what to do next. The drawing stands above the words
// in a narrow frame. `heading` names the level the title takes on its page.
export function KeeperScene({
  actions,
  children,
  eyebrow,
  heading = 'h1',
  pose,
  title,
}: {
  actions: ReactNode;
  children: ReactNode;
  eyebrow?: string;
  heading?: 'h1' | 'h2';
  pose: KeeperPose;
  title: string;
}) {
  const Title = heading;
  return (
    <section className="@container max-w-[860px] overflow-hidden rounded-xl border card-surface">
      <div className="@min-[34rem]:grid @min-[34rem]:grid-cols-[45%_1fr] @min-[34rem]:items-stretch">
        <div className="relative h-[40cqw] overflow-hidden @min-[34rem]:h-auto @min-[34rem]:min-h-[196px] @min-[34rem]:mask-[linear-gradient(90deg,black_76%,transparent)]">
          <KeeperArt className="absolute inset-0 size-full" pose={pose} />
        </div>
        <div className="self-center px-4 pt-[11px] pb-1 @min-[34rem]:py-[18px] @min-[34rem]:pr-[18px] @min-[34rem]:pl-0">
          {eyebrow !== undefined && (
            <p className="mb-[3px] text-xs text-muted-foreground">{eyebrow}</p>
          )}
          <Title className="text-xl leading-[1.24] font-semibold tracking-[-0.4px] text-foreground @min-[34rem]:text-2xl">
            {title}
          </Title>
          <div className="mt-[5px] text-[13px] text-muted-foreground @min-[34rem]:max-w-[39ch] @min-[34rem]:text-sm">
            {children}
          </div>
          <div className="flex flex-wrap gap-x-5">{actions}</div>
        </div>
      </div>
    </section>
  );
}
