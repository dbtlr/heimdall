import type { ClientGrant, OperatorCaller } from '@heimdall/schema';

// Who a request's credential names, with the grants a client holds. An
// approved device holds none, because it needs none.
export type Caller = { actor: OperatorCaller; grants: readonly ClientGrant[] };

// Whether `caller` may make a change that `grant` allows: an approved device,
// every one there is; a client, only with that grant. A null grant is a change
// no grant allows, which leaves it to approved devices.
export const mayPerform = ({ actor, grants }: Caller, grant: ClientGrant | null): boolean =>
  actor.kind === 'device' || (grant !== null && grants.includes(grant));
