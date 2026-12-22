# Configuration

For a setting with several sources, the first available value wins. The order is command flag, environment variable, configuration file, then default.

The Hub records what `serve` applied and where each value came from as it starts listening. **Hub settings** on the dashboard and the [`hub_settings`](http.md#hub-settings) MCP tool show that record. The Hub decides each source from how it was started: a flag on its command line, a non-empty variable, or a key present in the file. It never infers a source from the value. Values in `[conditions]` and `[delivery]` come only from the file or a built-in default. The record holds no database URL, ntfy topic or token, or file path. A price list address keeps only its scheme, host, and path.

## File lookup

Each binary reads one file. `--config PATH` selects an explicit path. `--no-config` skips the normal configuration file. Without either flag, the binary searches in this order.

1. In the working directory, it looks under `.config/heimdall/` for its own file. It tries TOML before JSON. It repeats that check in each parent below the home directory. Outside home, the search goes up to the filesystem root.
2. It checks the home directory.
3. It checks the binary’s own XDG directory for `config.toml`, then `config.json`. If `XDG_CONFIG_HOME` is unset, empty, or relative, the base is `~/.config`.

| Binary | Home file (TOML) | XDG directory under the base |
| --- | --- | --- |
| `heimdall-hub` | `~/.config/heimdall/hub.toml` | `heimdall-hub/` |
| `heimdall-dashboard` | `~/.config/heimdall/dashboard.toml` | `heimdall-dashboard/` |
| `heimdall-collector` | `~/.config/heimdall/collector.toml` | `heimdall-collector/` |

Each [Service](services.md) starts in its account’s home directory. The unit supplies no configuration flags or environment settings. A manual command in a project directory can find a different file. `-v` names the file on standard error.

TOML places each key under the most recent table heading. Top-level settings such as `host`, `port`, and `hub` go before the first heading. See [configuration errors](../troubleshooting/README.md#a-setting-is-invalid).

## Hub

`heimdall-hub serve` applies pending migrations, then listens for Reports and transcript uploads. A port of `0` selects a free port.

| Flag               | Variable                  | File key                    | Default     |
| ------------------ | ------------------------- | --------------------------- | ----------- |
| `--database`       | `HEIMDALL_DATABASE_URL`   | `[database] url`            | none        |
| `--host`           | `HEIMDALL_HOST`           | `host`                      | `127.0.0.1` |
| `--port`           | `HEIMDALL_PORT`           | `port`                      | `8080`      |
| `--insight-reader` | `HEIMDALL_INSIGHT_READER` | `[database] insight_reader` | none        |
| `--price-overrides` | `HEIMDALL_PRICE_OVERRIDES` | `[prices] overrides` | none |
| `--price-source` | `HEIMDALL_PRICE_SOURCE` | `[prices] source` | LiteLLM's price list |

`pair`, `unpair`, and `access` use the database setting. They do not need the Hub’s host or port. The listening Hub must be reachable when a Collector or a browser redeems a code.

- [Insight reader](../insight-reader.md) describes the optional PostgreSQL role.
- [Model prices](../sessions/prices.md) covers `[prices]`, the JSON override format, and `prices update`. A relative override path starts at the working directory.
- [Delivery](../hub/alerts.md) uses the `[delivery]` table. Omitting the section disables pushes.

## Condition settings

The tables below use the defaults in `hub.toml`. Each field is optional. A table under `[conditions.systems.<name>.<kind>]` overrides only the specified fields. The Hub validates the resulting combination before it opens the database.

| Table | Unit | `note` | `warning` | `alert` | `hysteresis` |
| --- | --- | --- | --- | --- | --- |
| `[conditions.disk]` | Percent used | 70 | 80 | 90 | 5 percentage points |
| `[conditions.clock]` | Seconds of skew | 30 | 120 | 300 | 5 seconds |

The recovery margin must be positive and smaller than the note level and each gap between adjacent levels. Disk limits cannot exceed 100. See [disk and clock](conditions.md#disk-and-clock) for the exact boundaries.

| Field | `[conditions.cpu]` | `[conditions.memory]` | `[conditions.process]` |
| --- | --- | --- | --- |
| `percent` | 90 | 90 (Linux only) | — |
| `cores` | — | — | 0.5 |
| `noteMinutes` | 30 | — | 30 |
| `noteWindowMinutes` | 60 | — | 60 |
| `warningMinutes` | 120 | 30 | 120 |
| `warningWindowMinutes` | 240 | 60 | 240 |

A dash means the key does not apply. A duration must fit its window. Durations and windows range from 0.25 through 18,720 minutes. The note duration must be shorter than the warning duration. Its window cannot exceed the warning window.

The Hub’s `[conditions.updates]` table sets `securityWarningDays` (default 3) and `rebootWarningDays` (default 7). Both accept positive values up to 3,650 days. These [age thresholds](conditions.md#updates) are separate from the Collector’s check interval.

See [worked examples](../hub/README.md) and [how the Hub evaluates load and processes](conditions.md#load-and-processes).

## Dashboard

`heimdall-dashboard serve` serves the pages and [read APIs](http.md#dashboard-reads). A port of `0` selects a free port.

| Flag     | Variable                 | File key | Default     |
| -------- | ------------------------ | -------- | ----------- |
| `--host` | `HEIMDALL_DASHBOARD_HOST` | `host`   | `127.0.0.1` |
| `--port` | `HEIMDALL_DASHBOARD_PORT` | `port`   | `3000`      |

**Database lookup is separate.** On first use, the dashboard reads `HEIMDALL_DATABASE_URL`, then `[database] url` from `~/.config/heimdall/hub.toml` alone. It does not look for a URL in `dashboard.toml`, a project file, or `hub.json`. The dashboard’s `--no-config` does not disable this lookup.

### Hub address for changes

The dashboard forwards changes from a browser or an MCP client to the Hub’s [operator API](http.md#operator-api). It finds the Hub when the first request needs it. The first row that applies wins, and reads never use the address.

| Case | Hub address |
| --- | --- |
| `HEIMDALL_HUB_URL` is set | That URL. Use `http` or `https`, with no user name, password, query, or fragment. A path is kept as a prefix. |
| `HEIMDALL_DATABASE_URL` is set | None. The home `hub.toml` can describe a different Hub from the one whose data the dashboard shows. |
| Otherwise | `http://`, then `host` and `port` from `~/.config/heimdall/hub.toml`, or their [defaults](#hub). For `0.0.0.0` or `::`, the dashboard uses loopback. |

Set `HEIMDALL_HUB_URL` if the Hub takes its address from a flag, a variable, or another file, or if its `port` is `0`. With no address or an invalid one, the dashboard logs a warning without the value and offers no changes. It never tries a second address. Pages and read APIs keep working. After you change `HEIMDALL_HUB_URL` or the Hub’s listener, restart the dashboard.

## Collector

`heimdall-collector run` uses the following settings. The `pair` command uses the same Hub URL and state directory.

| Flag          | Variable             | File key   | Default                                                                 |
| ------------- | -------------------- | ---------- | ----------------------------------------------------------------------- |
| `--hub`       | `HEIMDALL_HUB`       | `hub`      | none                                                                    |
| `--state-dir` | `HEIMDALL_STATE_DIR` | `stateDir` | `~/Library/Application Support/heimdall` on macOS, `$XDG_STATE_HOME/heimdall` on Linux |
| `--sleeps`    | `HEIMDALL_SLEEPS`    | `sleeps`   | `false`                                                                 |

On Linux, the default base for state is `~/.local/state` when `XDG_STATE_HOME` is empty or unset. The Collector’s identity, queue, and spool follow the state directory. The [Service logs](services.md#logs) have a separate location.

The `[updates]` table controls [package checks](../collectors/README.md#change-the-package-check-interval). The default `intervalHours` is 6. The allowed range is one second (1/3600 hour) through 596 hours. Use absolute paths for `apt`, `aptListsDir`, `dpkgQuery`, `osRelease`, `rebootMarker` and `homebrewCacheDir`. The `homebrewPrefixes` array accepts up to 14 distinct absolute paths. A missing installation at a configured prefix appears as unavailable coverage.

Each `[[sessions.sources]]` table opts into [transcript capture](../sessions/capture.md) for one source. Without a source, the Collector captures no new content. It still [uploads any backlog](../sessions/capture.md#stop-reading-a-source) from removed sources.

[Reference](README.md) · [User guide](../README.md)
