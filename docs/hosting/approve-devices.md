# Manage the browsers that can change Hub state

Anyone on your private network can read the dashboard. Only an **approved device**, which is one browser that you approved, can change what the Hub holds. Issue an approval code, check which devices are approved, and revoke one you lost.

**The dashboard has no page for this yet.** The Hub accepts the code through its [operator API](../reference/http.md#approval-endpoints). There, an approved device can manage other devices and [clients](../integrations/clients.md), [silence a System’s alerts](../hub/alerts.md#pause-delivery-during-maintenance), [test alert delivery](../hub/alerts.md#test-delivery-again), and [issue or withdraw a Pairing code](../collectors/pair.md#issue-a-code-without-the-hubs-command-line). No other change is available yet.

## Before you start

- Use the account that runs the Hub, on the Hub’s System. These commands read the same `hub.toml` as `heimdall-hub pair`.
- Do not use a Pairing code. It connects a Collector and never approves a browser.

## Issue an approval code

1. On the Hub’s System, issue the code. The Hub and the dashboard can be stopped.

   ```sh
   heimdall-hub access approve
   ```

   The output has this form. The code and the time vary.

   ```text
   Approval code: 7K3M-Q9XA
   It works once and expires at 2026-12-22T12:10:00.000Z.
   Enter it on the dashboard, in the browser to approve.
   ```

2. Redeem the code within 10 minutes, while the Hub and the dashboard run. Whoever redeems it can make every change the Hub offers, so give it to nobody else. If you issue another code here, the first one stops working.

The new device chooses its own name, such as `iPhone`. A web app installed on a phone can need its own code, because it can keep cookies apart from the browser.

## Check which devices are approved

On the Hub’s System, list them.

```sh
heimdall-hub access devices
```

Each line starts with the device’s `id` and name.

```text
1  Desk Firefox, approved 2026-12-22T12:01:00.000Z by the local CLI, last used 2026-12-22T18:00:00.000Z
2  iPhone, approved 2026-12-22T12:05:00.000Z by Desk Firefox, never used
```

The last use can trail the real one by an hour. A device reads **never used** until its first request after approval. If redeeming the code also failed in the browser, that browser never received its token. Revoke the device and issue a new code.

## Revoke a device

**Revoking cannot be undone.** To use that browser again, approve it with a new code. Use the `id` from the list, because any approved device can change a name.

```sh
heimdall-hub access revoke 2
```

```text
Revoked iPhone. The Hub refuses its next request.
```

The devices it approved and the clients it created keep working. If you revoke a stolen device, check both lists for what it added and revoke that too.

## Revoke a client

A [client](../integrations/clients.md) is a program, such as an agent or a provisioner, with a token of its own. If you cannot use an approved device, revoke a client here. **Revoking cannot be undone.**

1. On the Hub’s System, list the clients.

   ```sh
   heimdall-hub access clients
   ```

   Each line starts with the client’s `id` and name, then shows what it is granted.

   ```text
   1  deploy-agent, granted silence unpair, created 2026-12-22T12:10:00.000Z by Desk Firefox, last used 2026-12-22T18:00:00.000Z
   2  provisioner, read-only, created 2026-12-22T12:15:00.000Z by Desk Firefox, never used
   ```

2. Revoke it by `id`. A client and a device can have the same `id`, so check that you use `revoke-client`.

   ```sh
   heimdall-hub access revoke-client 1
   ```

   ```text
   Revoked deploy-agent. The Hub refuses its next request.
   ```

## Recover when every device is lost

1. List the devices and revoke the lost ones. A lost device keeps its name until you revoke it.
2. Issue a new approval code and redeem it in the new browser.

If a browser that should be approved cannot make a change, check the dashboard’s log for `Changes to the Hub:`. The dashboard may not know the [Hub’s address](../reference/configuration.md#hub-address-for-changes).

[Host Heimdall](README.md) · [Maintenance](maintenance.md) · [User guide](../README.md)
