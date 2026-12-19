import type { ListedService } from '../server/system-detail-types.ts';

// A Service's installed version as the Hub derived it, or a muted "unknown"
// when it could not.
export function InstalledVersion({ version }: { version: string | null }) {
  return version === null ? (
    <span className="text-muted-foreground">unknown</span>
  ) : (
    <span className="font-mono">{version}</span>
  );
}

// An installed version and, when one is offered, the update to it, both as
// literals, the update named in words: an update is neither a selection nor a
// Condition, so it takes neutral ink. Services and Maintenance's packages and
// Service updates share it. A long version, such as an image digest, wraps
// inside a narrow card.
export function ServiceVersion({
  service,
}: {
  service: Pick<ListedService, 'update' | 'version'>;
}) {
  const { update, version } = service;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
      <span className="text-xs wrap-anywhere text-muted-foreground">
        <InstalledVersion version={version} />
      </span>
      {update !== undefined && (
        <span className="text-xs wrap-anywhere text-foreground" data-update={update}>
          Update <span className="font-mono">{update}</span>
        </span>
      )}
    </span>
  );
}
