# Services

Each compiled binary manages its own systemd user unit on Linux or launchd user agent on macOS. The supervisor starts the binary from the account’s home directory. The commands use the same names on both platforms.

| Binary               | Unit                           | Runs       | Log                                     | Config file                         |
| -------------------- | ------------------------------ | ---------- | --------------------------------------- | ----------------------------------- |
| `heimdall-hub`       | `com.dbtlr.heimdall.hub`       | `serve -v` | `~/.local/state/heimdall/hub.log`       | `~/.config/heimdall/hub.toml`       |
| `heimdall-dashboard` | `com.dbtlr.heimdall.dashboard` | `serve -v` | `~/.local/state/heimdall/dashboard.log` | `~/.config/heimdall/dashboard.toml` |
| `heimdall-collector` | `com.dbtlr.heimdall.collector` | `run -v`   | `~/.local/state/heimdall/collector.log` | `~/.config/heimdall/collector.toml` |

## Commands

Replace `heimdall-hub` with `heimdall-dashboard` or `heimdall-collector` to manage that Service.

| Command | Effect |
| --- | --- |
| `heimdall-hub service install` | Creates the log directory, updates a changed unit, enables the Service, and starts or restarts it. An unchanged unit still restarts. |
| `heimdall-hub service start` | Starts an installed Service. |
| `heimdall-hub service stop` | Stops an installed Service. |
| `heimdall-hub service restart` | Restarts the Service with the current binary and configuration. |
| `heimdall-hub service status` | Prints the state and paths for the unit, log, and configuration. |
| `heimdall-hub service uninstall` | Stops the Service and removes its unit. Configuration, logs, and Collector state remain. |

Only compiled binaries can install or uninstall a Service. Start, stop, and restart exit with code 1 if there is no installed Service.

For the Hub and dashboard, `service install --port N` stores the port in the home TOML file before installation. It leaves an existing matching port unchanged. It refuses to create a file that would hide an existing JSON or XDG configuration. No other setting passes through `install`.

## Status

A successful status command exits with code 0 even when the Service is stopped or missing. The state appears in the output. An invalid configuration can cause [exit code 2](../troubleshooting/README.md#a-setting-is-invalid).

- **Hub and dashboard.** When the unit runs or its state is unknown, status checks `/api/health` at the configured address. It substitutes loopback for a wildcard address. The running version comes from the response. `restart pending` means the binary on disk has a different version.
- **Collector.** Status shows the paired System and Hub origin, a mismatch or missing identity, the queue length, and the transcript spool size and age. It omits the token.

## Linux

The unit lives at `~/.config/systemd/user/<unit>.service`. Installation reloads the user manager when the unit changes. Uninstallation disables the unit and reloads the manager.

With linger off, the user session can end at logout. Status reports this setting. To keep the user manager running between logins, use `loginctl enable-linger` for the Service account.

After the process exits, systemd restarts it after 10 seconds unless the unit was stopped or the exit code was 2. It treats SIGTERM, SIGINT, and exit codes 143 and 130 as clean stops. Exit code 2 leaves the current unit failed until a manual start, restart, or installation. Older units can retry this error until you rerun `service install`.

## macOS

The file is `~/Library/LaunchAgents/<unit>.plist`. The agent runs in the user’s graphical login session. It loads again at login. While loaded, launchd can relaunch the binary after any exit, at most once every 10 seconds.

- If the definition changes, installation unloads the old agent first. It waits up to 15 seconds. If that fails, the old file stays in place.
- Starting an unloaded agent loads it. Restarting a loaded agent uses `launchctl kickstart -k`.
- Stopping unloads the agent and keeps the file. The agent starts again at the next login.
- Status reads `launchctl print` without changing anything. A stopped agent reads `not loaded, stopped`.

## Logs

The supervisor appends standard output and standard error to the same file. The `-v` flag names the configuration file at startup. Runtime lines and fatal startup messages include ISO 8601 UTC timestamps.

Each binary checks its log before the first runtime line and about once a day afterward. It rotates the file at 10 MB or when the first timestamp in the first 64 KB is 90 days old. Untimed lines do not affect age. Rotation replaces the previous `.1` copy and empties the original file in place.

On SIGTERM or SIGINT, the Hub closes its database connections and the Collector stops between samples. Each allows up to 10 seconds for shutdown and ends by the signal. Queued samples stay on disk.

If the Hub is still preparing the database, it cancels a migration that is running in PostgreSQL and logs `Stopped before the Hub finished preparing the database. The next start tries again.` The migrations share one transaction, so a cancelled one leaves no partial change. A stop that arrives as the transaction finishes can leave the migrations applied. While that transaction is open, the Hub waits up to 3 seconds for the database to end it, then closes its connections and exits. PostgreSQL can then keep the migration running until it notices the lost connection. Between attempts, while the Hub looks up which session holds a lock, a stop can take the full 10 seconds if the database does not answer.

[Configuration lookup](configuration.md) · [Troubleshoot a Service](../troubleshooting/README.md) · [Reference](README.md)
