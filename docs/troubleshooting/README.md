# Troubleshoot Heimdall

Start with the symptom. Run each command as the account that runs the affected Service. Run it from that account’s home directory.

| Symptom | First check |
| --- | --- |
| A binary refuses a setting | [Which file did it read?](#a-setting-is-invalid) |
| A change to `hub.toml` has no effect | [Is it a Condition limit?](#a-condition-limit-in-hubtoml-does-not-apply) |
| Port 8080 does not answer | [Did the Hub finish its migrations?](#the-hub-does-not-start) |
| The dashboard is empty or cannot connect | [Is the dashboard using the Hub’s database?](#the-dashboard-cannot-read-the-database) |
| A System shows old data | [Did the Hub store a new sample?](#the-dashboard-has-no-new-readings) |
| An agent Session is missing | [Is the source present and the spool draining?](../sessions/capture.md#check-the-upload-backlog) |
| A Service or job is missing | [Did the Collector send the record set?](../integrations/records.md#check-for-missing-records) |
| An alert never arrived | [Did the Condition reach alert?](#an-alert-did-not-arrive) |

## A setting is invalid

The `-v` flag prints the file the binary read. For example, on the Hub’s System, run this command.

```sh
heimdall-hub service status -v
```

A successful lookup can print this line on standard error.

```text
› Read configuration from .config/heimdall/hub.toml.
```

If the binary refuses the file, use the path and key or line number in the error. These are separate examples.

```text
heimdall-hub: Unknown key state_dir in .config/heimdall/hub.toml. Check its spelling, or remove it.
heimdall-hub: Configuration value host in .config/heimdall/hub.toml: Invalid input: expected string, received number. Correct the value, or remove it.
heimdall-hub: Option "--port" (from port in .config/heimdall/hub.toml): Expected a whole number from 0 through 65535.
```

1. Compare the path with the [file lookup order](../reference/configuration.md#file-lookup). A project file can override the home file in a terminal.
2. Check key names and value types. Put top-level TOML keys above table headings. For example, the Collector key is `stateDir`. The Hub has no state directory key.
3. After correcting the file, run the appropriate restart command, such as `heimdall-hub service restart`.
4. Check the latest startup lines in the [Service log](../reference/services.md#logs).

| Exit code | What to look for |
| --- | --- |
| 2 | Unknown key, invalid type, or parse error. These can stop every command, including status. An invalid option value stops commands that read the option. |
| 1 at startup | The binary can parse the file but rejects a section such as `[delivery]`, `[sessions]`, or `[updates]`. The Hub rejects `[conditions]` only when it would import it. Check the named setting. Other runtime failures also use 1. |

On Linux, a current unit stays failed after exit 2. On macOS, launchd can repeat the error every 10 seconds. If the Service never logs the file path, refresh an older unit with `service install` after correcting the file.

## A Condition limit in hub.toml does not apply

The Hub stores Condition limits in its database. It [imported `[conditions]` once](../reference/configuration.md#where-conditions-in-hubtoml-applies) and does not use the section again. Restarting the Hub changes nothing. If the section differs from what the Hub imported, the Hub logs this warning when it starts.

```text
The [conditions] section of hub.toml has no effect, and differs from what the Hub imported. Change the stored Condition limits instead, and remove the section.
```

1. On the Hub’s System, run `heimdall-hub settings show`. It lists each stored limit, who set it, and whether the Hub that started last recorded that it uses the stored version.
2. [Set the limit you want](../hub/README.md#change-one-systems-disk-limits) with `heimdall-hub settings set`.
3. Remove `[conditions]` from `hub.toml`. Removing it changes no limit, and the warning stops at the next start.

If the first line of `settings show` still says **pending** after a few seconds, check that the Hub is running. If it gives a reason why the Hub could not load the version, correct that limit. If the reason says **not a setting**, a newer Hub stored the limit, so upgrade this one.

## The Hub does not start

On the Hub’s System, check the Service and its recent log entries.

```sh
heimdall-hub service status
tail -n 30 ~/.local/state/heimdall/hub.log
```

- **No unit.** [Install the Hub Service](../getting-started/README.md#2-connect-the-hub) under the intended account.
- **Database error.** Check the URL, login, and [database ownership](../hosting/README.md#prepare-postgresql). The Service cannot answer an interactive password prompt.
- **Waiting for a migration lock.** Check whether a backup or another migration holds the lock. Wait for it to finish. The Hub waits up to 5 seconds per lock attempt, rolls back, then retries with delays from 1 to 30 seconds. It logs lock holders at most once a minute. The database role’s permissions determine which details appear.
- **Another migration error.** Startup exits with code 1. Correct the reported problem before you restart.

The Hub starts listening only after migrations finish. If you stop or restart it first, it asks PostgreSQL to cancel a migration that is still running, and the next start applies the migrations from the beginning. A stop that arrives as they finish can leave them applied. If the database does not answer, the migration can keep running and hold its lock after the Hub exits. `pair`, `unpair`, `access`, and `settings` also apply pending migrations and wait for locks. A 404 at the Hub’s root is normal. Check [`/api/health`](../reference/http.md#health).

## The dashboard cannot read the database

Run `heimdall-dashboard service status`. Check the dashboard’s own health response and the URL source in [dashboard configuration](../reference/configuration.md#dashboard).

If the Hub works but the dashboard fails, check whether the Hub uses an alternate file or account. The dashboard reads the home `hub.toml` for its own account. A running dashboard process opens its database connection only when a request needs it.

After correcting the URL, restart the dashboard. Check its health again before opening the fleet.

## The dashboard has no new readings

1. On the affected System, run `heimdall-collector service status`. Read the state in the output. Exit code 0 alone does not mean the Collector is running.
2. Check the System name and Hub address. If the output says `not paired`, check the account and state directory before [pairing](../collectors/pair.md).
3. If the queue grows, test the configured Hub’s `/api/health` from this System. Check the [private listener](../hosting/README.md#connect-a-remote-collector) and the [offline queue](../collectors/offline.md).
4. Check `~/.local/state/heimdall/collector.log` for [HTTP errors](../reference/http.md#reports). If the Hub rejects Reports, **Last seen** can advance while the Vitals stay old.
5. Check the dashboard for new samples after the next reporting interval. If the Service stops at logout, check the [platform rules](../reference/services.md).

## An alert did not arrive

1. Check the Condition’s level in the dashboard. Only alerts send pushes.
2. Open the affected System’s page. Check whether it says **Alerts silenced until**.
3. Check **Hub status** for delivery failures. Verify the [ntfy configuration](../hub/alerts.md), then [send a test message](../hub/alerts.md#test-delivery-again).
4. If the Hub was offline, check **Activity** for a Condition that cleared before delivery resumed. The Hub cannot send an alert about its own outage while it is down.

[User guide](../README.md) · [Service commands](../reference/services.md)
