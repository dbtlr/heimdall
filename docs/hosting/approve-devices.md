# Manage the browsers that can change Hub state

Anyone on your private network can read the dashboard. In a browser, only an **approved device**, which is one browser that you approved, can change what the Hub holds. A program needs a [client](../integrations/clients.md) with a grant for that change. Issue an approval code, check which devices are approved, and revoke one you lost.

The dashboard does this under **More › Access**. The Hub’s command line does the same, and it is the only way to approve the first device or to recover when every device is lost. An approved device can also [silence a System’s alerts](../hub/alerts.md#silence-a-system-from-the-dashboard), [test alert delivery](../hub/alerts.md#test-from-the-dashboard), [issue or withdraw a Pairing code](../collectors/pair.md#issue-a-code-without-the-hubs-command-line), and [unpair a System](maintenance.md#unpair-without-the-hubs-command-line). It can change [Condition limits](../dashboard/change-a-limit.md), alert delivery, prices, and [how long history is kept](../dashboard/change-retention.md), and [purge a retired System](../dashboard/purge-a-system.md).

## Before you start

- For the commands, use the account that runs the Hub, on the Hub’s System. They read the same `hub.toml` as `heimdall-hub pair`.
- Do not use a Pairing code. It connects a Collector and never approves a browser.

## Approve a browser

1. Get an approval code. Whoever uses it can make every change the Hub offers, so give it to nobody else.

   - **On an approved device**, open **More › Access** and select **Approve another device**. Keep the dialog open to see when the code is used. If you close it, **Show code** beside the waiting code opens it again until you leave **Access**.
   - **On the Hub’s System**, for the first device or to recover access, issue it here. The Hub and the dashboard can be stopped.

     ```sh
     heimdall-hub access approve
     ```

     The output has this form. The code and the time vary.

     ```text
     Approval code: 7K3M-Q9XA
     It works once and expires at 2026-12-22T12:10:00.000Z.
     Enter it on the dashboard, in the browser to approve.
     ```

2. **In the browser to approve**, open **More**. Beside **Changes**, select **Approve**.
3. Enter the code within 10 minutes. Change the suggested name if you want another, then select **Approve this device**.

The page now says that this browser is approved, and under which name. **More** reads **Allowed on this device**. If you issue another code from the same place, the first one stops working.

A web app installed on a phone can need its own code, because it can keep cookies apart from the browser.

If the page says that the Hub did not answer, look for the device under **Access** before you use another code. If it is there, revoke it first, because that browser never received its token.

## Check which devices are approved

Open **More › Access**. **Devices** shows who approved each one and when it was last used. Any browser on your network can read this page. **Recent changes** shows what each device, client, and command changed in the last year.

On the Hub’s System, this command lists the same devices.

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

**Revoking cannot be undone.** To use that browser again, approve it with a new code.

On an approved device, open **More › Access** and find the device. On a phone, open it first. Select **Revoke**, check the name, then select **Revoke device**. To give it another name, select **Rename** instead.

On the Hub’s System, use the `id` from the list, because any approved device can change a name.

```sh
heimdall-hub access revoke 2
```

```text
Revoked iPhone. The Hub refuses its next request.
```

The devices it approved and the clients it created keep working. If you revoke a stolen device, check both lists for what it added and revoke that too. It can also have replaced the token or changed the grants of **any** client, whoever created it. Check every client’s grants, first those under **History this client may delete**, then replace its token or revoke it.

Revoking also withdraws every Pairing code it issued that still waits. If there was one, a second line names its System, such as `Withdrew the Pairing code it issued for laptop-1.` A System that already used a code stays paired. Check **Recent changes** for each System it issued a code for, and unpair any you did not pair yourself.

A retention window that it shortened stays shorter, and the next prune, within about an hour, deletes by it. Check **Retention** under **Hub settings**, and set the longer window again before then to keep the history.

## Revoke a client

A [client](../integrations/clients.md) is a program, such as an agent or a provisioner, with a token of its own. On an approved device, [revoke it under **More › Access**](../integrations/clients.md#revoke-a-client). If you cannot use one, revoke the client here. **Revoking cannot be undone.** It also withdraws every Pairing code the client issued that still waits. A System that already used a code stays paired. Check **Recent changes** for each System it issued a code for, and unpair any you did not pair yourself.

1. On the Hub’s System, list the clients.

   ```sh
   heimdall-hub access clients
   ```

   Each line starts with the client’s `id` and name, then shows what it is granted. A client with `shorten_retention`, `purge_monitoring`, or `purge_transcripts` can delete history.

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
2. Issue a new approval code on the Hub’s System and [enter it in the new browser](#approve-a-browser).

If a browser that should be approved cannot make a change, check the dashboard’s log for `Changes to the Hub:`. The dashboard may not know the [Hub’s address](../reference/configuration.md#hub-address-for-changes).

[Host Heimdall](README.md) · [Maintenance](maintenance.md) · [User guide](../README.md)
