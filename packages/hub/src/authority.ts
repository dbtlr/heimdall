import type { ClientGrant, OperatorCaller } from '@heimdall/schema';

// Who a request's credential names, with the grants a client holds. An
// approved device holds none, because it needs none.
export type Caller = { actor: OperatorCaller; grants: readonly ClientGrant[] };

// The one change an approved device cannot make. A configuration document's
// manager needs a name that stays the same, and a device can be renamed.
export const CLIENTS_ONLY: ClientGrant = 'configuration_document';

// Whether `caller` may make a change that `grant` allows: an approved device,
// every one but that; a client, only with that grant. A null grant is a change
// no grant allows, which leaves it to approved devices.
export const mayPerform = ({ actor, grants }: Caller, grant: ClientGrant | null): boolean =>
  actor.kind === 'device' ? grant !== CLIENTS_ONLY : grant !== null && grants.includes(grant);

// The first of `needed` that `caller` may not make a change by, for one that takes them all.
export const lackedBy = (caller: Caller, needed: readonly ClientGrant[]): ClientGrant | undefined =>
  needed.find((grant) => !mayPerform(caller, grant));
