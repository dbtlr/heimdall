import type { HubSettingsRead, RunningSettings } from '@heimdall/schema';

// What the reads of Hub settings share: how a stored row says where it came from,
// and which stored version is in use.

export const iso = (at: number | Date | null | undefined) =>
  at == null ? null : new Date(at).toISOString();

export type StoredRow = {
  actor_id: string | null;
  actor_kind: string | null;
  actor_name: string | null;
  field: string;
  manager: string | null;
  origin: string;
  set_at: Date;
  system: string;
  value: unknown;
};

// Who set a stored setting, when, and who has locked it.
export const provenance = (row: Omit<StoredRow, 'field' | 'system' | 'value'>) => ({
  manager: row.manager,
  origin: row.origin,
  setAt: row.set_at.toISOString(),
  setBy:
    row.actor_kind === null
      ? null
      : { id: row.actor_id, kind: row.actor_kind, name: row.actor_name },
});

// What the answer says of the stored version beside the one in use. `running`
// is what the Hub of the status row recorded, or undefined when it recorded none.
export const versionOf = (
  stored: number,
  running: RunningSettings | undefined,
): HubSettingsRead['conditionLimits']['version'] => {
  const isActive = running?.version === stored;
  let state: HubSettingsRead['conditionLimits']['version']['state'] = 'unknown';
  if (stored > 0) {
    state = isActive ? 'active' : 'pending';
  }
  const failure = running?.failure ?? undefined;
  return {
    activeSince: running?.version == null ? null : iso(running.loadedAt),
    activeVersion: running?.version ?? null,
    problem:
      failure === undefined
        ? null
        : {
            at: new Date(failure.at).toISOString(),
            reason: failure.reason,
            version: failure.version,
          },
    startupIgnored: running?.startupIgnored ?? false,
    state,
    storedVersion: stored > 0 ? stored : null,
  };
};
