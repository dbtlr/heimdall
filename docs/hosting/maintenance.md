# Maintain an installation

## Upgrade the binaries

1. Back up the Hub database and configuration. Check the [release notes](../../CHANGELOG.md) for migration steps.
2. [Install the new Hub binary](../getting-started/install.md) on the Hub’s System. Run `heimdall-hub service install` to update its Service definition and restart it.
3. Check `heimdall-hub service status`. Wait for the new version and a healthy database before you continue. [Migration locks](../troubleshooting/README.md#the-hub-does-not-start) can delay startup. Restarting the Hub while it migrates is safe, but the migrations start over unless they had just finished.
4. Install the matching dashboard binary. Run `heimdall-dashboard service install` and check `heimdall-dashboard service status`.
5. On each monitored System, install the new Collector binary. Run `heimdall-collector service install` and check the latest readings.

Keep the Collector’s state directory through upgrades. It contains the identity, queued samples, records, and any transcript backlog. A normal upgrade keeps the pairing.

Keep the Hub account’s `~/.local/state/heimdall/` directory too. If PostgreSQL was unavailable, the Hub can use a marker there to record a gap. Doctor shows the incomplete coverage after the nightly check. Restart with the same database host, port and name so the Hub can recover that gap. If the Hub logs a marker error, check that the Hub account can read and write this directory.

## Move the Hub or rotate a token

The Collector binds its identity to the Hub’s URL origin. Changing the scheme, hostname, or port changes the origin. A path change alone keeps the same origin.

1. If the Hub moved, update `hub` in each affected `collector.toml`. Check the [new listener](README.md#connect-a-remote-collector) from the Collector’s System.
2. [Pair the Collector again](../collectors/pair.md#pair-the-collector) with its existing System name. To rotate just one token, leave the URL unchanged. The old token works on the same Hub until redemption. Until then, **Collectors** shows **Replacement code waiting** on the System, and you can [withdraw the code](../collectors/pair.md#withdraw-a-code) without ending the old token. If you moved to a different database, retire the identity on the old Hub separately.
3. After the restart, check the paired name and Hub address with `heimdall-collector service status`. Confirm new readings on the dashboard.

## Retire a System

Stop the Collector on the retiring System with `heimdall-collector service uninstall`. This leaves the local state and configuration in place.

On the Hub’s System, confirm the System name before you revoke access. For example, to retire `laptop-1`, run this command.

```sh
heimdall-hub unpair laptop-1
```

The Hub revokes its token and withdraws any pending Pairing code. The dashboard hides the System from the usual overview. Open `/?unpaired` on the dashboard to check its history. **Collectors** lists it under **Unpaired, history kept**. You can pair it again later.

## Delete a retired System’s history

**A purge permanently deletes history.** Check the System name and back up the database first. If you only need to stop Reports, finish at the unpair step.

On the Hub’s System, choose one command.

| What to keep | Command for an unpaired System |
| --- | --- |
| Keep transcripts and their Session insight | `heimdall-hub purge system laptop-1` |
| Delete transcripts and their Session insight too | `heimdall-hub purge system laptop-1 --transcripts` |

The Hub refuses to purge a paired System or one with a pending Pairing code. After a purge the System leaves the unpaired view. Aggregate [Hub scale history](../dashboard/check-the-hub.md#check-capacity-in-doctor) remains.

If you reuse the System name, retained Sessions belong to that name again. With `--transcripts`, the Hub also forgets deleted paths. A Collector can upload those files again.

## Remove a forgotten Service’s history

**A purge permanently deletes the Service’s stop history and installed version history.** It also deletes the Service down and Service restarted Conditions, including their transitions and deliveries. No recovery message follows. Back up the database first.

1. On the monitored System, run `heimdall-collector forget service webapp` with the actual Service name.
2. Wait for the next Service check and Report. Verify that the Service is gone from the [records API](../integrations/records.md). A stop still in transit can bring its history back.
3. On the Hub’s System, run `heimdall-hub purge service laptop-1 webapp` with the correct System and Service names. The command refuses a Service the Hub still has a readable record for.
4. Check that **Activity** no longer lists those stops.

[Manage individual transcripts](../sessions/archive.md) · [User guide](../README.md)
