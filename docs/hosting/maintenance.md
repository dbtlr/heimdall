# Maintain an installation

## Upgrade the binaries

1. Back up the Hub database and configuration. Check the [release notes](../../CHANGELOG.md) for migration steps.
2. [Install the new Hub binary](../getting-started/install.md) on the Hub’s System. Run `heimdall-hub service install` to update its Service definition and restart it.
3. Check `heimdall-hub service status`. Wait for the new version and a healthy database before you continue. [Migration locks](../troubleshooting/README.md#the-hub-does-not-start) can delay startup. Restarting the Hub while it migrates is safe, but the migrations start over unless they had just finished.
4. Install the matching dashboard binary. Run `heimdall-dashboard service install` and check `heimdall-dashboard service status`.
5. On each monitored System, install the new Collector binary. Run `heimdall-collector service install` and check the latest readings.

Keep the Collector’s state directory through upgrades. It contains the identity, queued samples, records, and any transcript backlog. A normal upgrade keeps the pairing.

Keep the Hub account’s `~/.local/state/heimdall/` directory too. If PostgreSQL was unavailable, the Hub can use a marker there to record a gap. Doctor shows the incomplete coverage after the nightly check. Restart with the same database host, port and name so the Hub can recover that gap. If the Hub logs a marker error, check that the Hub account can read and write this directory.

The same directory holds `hub-secrets.key`, which encrypts the [ntfy topic and access token](../hub/alerts.md#keep-the-secrets-private) in the database. If you move or restore the Hub’s database without it, enter both again. Back up the key apart from the database.

## Move the Hub or rotate a token

The Collector binds its identity to the Hub’s URL origin. Changing the scheme, hostname, or port changes the origin. A path change alone keeps the same origin.

1. If the Hub moved, update `hub` in each affected `collector.toml`. Check the [new listener](README.md#connect-a-remote-collector) from the Collector’s System. Also restart the dashboard with `heimdall-dashboard service restart`, because it keeps the old address.
2. [Pair the Collector again](../collectors/pair.md#pair-the-collector) with its existing System name. To rotate just one token, leave the URL unchanged. The old token works on the same Hub until redemption. Until then, **Collectors** shows **Replacement code waiting** on the System, and you can [withdraw the code](../collectors/pair.md#withdraw-a-code) without ending the old token. If you moved to a different database, retire the identity on the old Hub separately.
3. After the restart, check the paired name and Hub address with `heimdall-collector service status`. Confirm new readings on the dashboard.

## Retire a System

Retiring a System takes two steps, one on that System and one on the Hub. Neither does the other’s work, and neither deletes history.

| Action | What it ends | What stays |
| --- | --- | --- |
| [Withdraw a Pairing code](../collectors/pair.md#withdraw-a-code) | One code that nobody has used | The System’s token, so its Collector keeps reporting |
| Uninstall the Collector’s Service, on the System | The Collector’s process there | The pairing. The Hub sees a System that went quiet and can raise **Stale System**. |
| Unpair the System, on the Hub | Its token, its waiting code, its silence, and its open alert deliveries, without a message | Its history, including Conditions that were still open. The Collector keeps running if nobody stopped it, and the Hub refuses it. |
| [Purge the System](#delete-a-retired-systems-history), on the Hub | Its history, permanently | Its transcripts, unless you delete them too |

1. **On the retiring System**, stop the Collector. This leaves the local state and configuration in place.

   ```sh
   heimdall-collector service uninstall
   ```

   If you cannot reach the System, continue. Unpairing cuts it off from the Hub.

2. **On the Hub’s System**, confirm the System name and unpair it. This example retires `laptop-1`.

   ```sh
   heimdall-hub unpair laptop-1
   ```

   Expected output

   ```text
   Unpaired laptop-1. Its token no longer authenticates Reports; its history stays.
   ```

3. Open `/?unpaired` on the dashboard to check its history. The usual overview leaves the System out. **Collectors** lists it under **Unpaired, history kept**.

If the output says that `laptop-1 is not paired`, check the name on **Collectors**.

To use the System again, [pair it](../collectors/pair.md) under the same name. It needs a new Pairing code, and its new Reports join the history the Hub kept. If its Collector kept running, the samples it queued meanwhile arrive too. A silence does not come back.

### Unpair without the Hub’s command line

**In an [approved browser](approve-devices.md):**

1. Open **More**, then **Collectors**, and select the System.
2. Select **Unpair laptop-1** at the end of its details. Read what changes and what stays. It names a waiting code or a silence only if there is one.
3. Select **Unpair laptop-1** again to confirm.
4. Read the notice. If the System has history, it gives the command that stops the Collector there, and **View its history** opens what the Hub kept. It stays until you select **Dismiss**.
5. Check that the System reads **Unpaired**. **Issue Pairing code** pairs it again.

This does not stop the Collector on the System. If the notice says that the System was paired again since, nothing changed. Check who paired it before you try again.

**From a program:**

| From | How |
| --- | --- |
| A coding agent | [Grant it `unpair`](../integrations/agents.md#unpair-a-system) and ask it |
| A provisioner | Call the [unpairing endpoint](../reference/http.md#unpairing-endpoint) |

Each of these names one pairing by its `id`, so a late request cannot end a newer pairing. The Hub [records](../reference/http.md#change-records) who unpaired the System, whichever way you use.

## Delete a retired System’s history

**A purge permanently deletes history.** Check the System name and back up the database first. If you only need to stop Reports, finish at the unpair step. An [approved browser](approve-devices.md) can [purge a System on **Collectors**](../dashboard/purge-a-system.md), and shows first what goes. An [agent](../integrations/agents.md#purge-a-retired-system) or a [provisioner](../integrations/clients.md#purge-a-system-you-retired) can purge one too, if you grant its client that.

The command below shows no preview and asks nothing.

On the Hub’s System, choose one command.

| What to keep | Command for an unpaired System |
| --- | --- |
| Keep transcripts and their Session insight | `heimdall-hub purge system laptop-1` |
| Delete transcripts and their Session insight too | `heimdall-hub purge system laptop-1 --transcripts` |

Both also delete the [Condition limits](../hub/README.md) that the System has for itself, with any lock on them. Unpairing keeps them. Sessions that stay keep their cost and their project.

The Hub refuses to purge a paired System or one with a waiting Pairing code. An expired code does not matter. If another purge is running, the command waits for it. The Hub [records](../reference/http.md#change-records) each purge and how it ended. If you interrupt the command, or it fails, nothing is deleted.

After a purge the System leaves the unpaired view. If you kept its transcripts, **Collectors** lists it under **Purged, transcripts kept**. Aggregate [Hub scale history](../dashboard/check-the-hub.md#check-capacity-in-doctor) remains.

If you reuse the System name, read [what the new System takes over](../dashboard/purge-a-system.md#before-you-reuse-the-name) first. Retained Sessions belong to that name again. With `--transcripts`, the Hub also forgets deleted paths, so a Collector can upload those files again.

## Remove a forgotten Service’s history

**A purge permanently deletes the Service’s stop history and installed version history.** It also deletes the Service down and Service restarted Conditions, including their transitions and deliveries. No recovery message follows. Back up the database first.

1. On the monitored System, run `heimdall-collector forget service webapp` with the actual Service name.
2. Wait for the next Service check and Report. Verify that the Service is gone from the [records API](../integrations/records.md). A stop still in transit can bring its history back.
3. On the Hub’s System, run `heimdall-hub purge service laptop-1 webapp` with the correct System and Service names. The command refuses a Service the Hub still has a readable record for.
4. Check that **Activity** no longer lists those stops.

[Manage individual transcripts](../sessions/archive.md) · [User guide](../README.md)
