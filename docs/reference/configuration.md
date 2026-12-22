# Configuration

For a setting with several sources, the first available value wins. The order is command flag, environment variable, configuration file, then default.

The Hub records what `serve` applied and where each value came from as it starts listening. **Hub settings** on the dashboard and the [`hub_settings`](http.md#hub-settings) MCP tool show that record. The Hub decides each source from how it was started: a flag on its command line, a non-empty variable, or a key present in the file. It never infers a source from the value. [Condition limits](#condition-settings) and [delivery settings](#delivery-settings) are not among them, because the Hub stores those in its database. The record holds no database URL, ntfy topic or token, or file path. A price list address keeps only its scheme, host, and path.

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

`pair`, `unpair`, `access`, `settings`, and `delivery` use the database setting. They do not need the Hub’s host or port. The listening Hub must be reachable when a Collector or a browser redeems a code.

- [Insight reader](../insight-reader.md) describes the optional PostgreSQL role.
- [Model prices](../sessions/prices.md) covers `[prices]`, the JSON override format, and `prices update`. A relative override path starts at the working directory.
- [Alert delivery](#delivery-settings) is a stored setting. `[delivery_secrets]` can name files that hold its secrets.

## Condition settings

Condition limits are [Hub settings](../glossary.md#hub-settings). The Hub keeps them in its database and applies a change while it runs. [Change them](../hub/README.md) with `heimdall-hub settings set`, the [operator API](http.md#condition-limits-endpoint), a [configuration document](#configuration-document), or an agent.

A limit is named by its kind and field, such as `disk.alert`. The fleet default applies to every System. A System can set any field for itself and inherits the others. A field that nobody set has its built-in default from the tables below. The Hub validates the whole result, for the fleet and every System, before it stores a change.

### Where `[conditions]` in hub.toml applies

The Hub reads the values of `[conditions]` once. It imports them at its first start on a version that stores limits, so an upgrade changes no limit. If a `settings` command runs before that start and finds the section, the command imports them instead. After the import, the section has no effect.

The Hub can have the section in a file that a command did not read. Before the import, a command that finds no section therefore leaves the import to the Hub. `settings show` and `settings export` say that nothing is stored yet, and `settings set` and `settings apply` refuse. Start the Hub once, or name its file with `--config`.

| In `hub.toml` after the import | What the Hub does |
| --- | --- |
| The section is unchanged or removed | Uses its stored limits |
| The section has other values, or invalid ones | Uses its stored limits, logs a warning that names the section, and shows a notice on **Hub settings** |
| An unknown key outside the section | [Refuses the file](../troubleshooting/README.md#a-setting-is-invalid), as before |

An invalid section stops only the start that would import it. Its tables are `[conditions.<kind>]` for the fleet and `[conditions.systems.<name>.<kind>]` for one System.

### When a change applies

| Changed through | In use |
| --- | --- |
| The operator API or its MCP tool | Before the answer returns. The answer says so in `conditionLimits.active`. |
| The local CLI | Within seconds, or when the Hub next starts |

A stored change that the running Hub has not taken up is **pending**. If the Hub cannot load a version, it keeps the limits it used last, logs a warning, and gives the reason on **Hub settings** and in `heimdall-hub settings show`. New limits govern later judgments only.

### Commands

These commands use the database setting and work while the Hub is stopped.

| Command | Result |
| --- | --- |
| `heimdall-hub settings show` | Lists each stored limit and delivery setting with its origin, and says whether the Hub that started last recorded that it uses the stored versions. The topic and token are only set or not set. |
| `heimdall-hub settings export` | Prints the stored settings as `[conditions]` and `[delivery]` tables on standard output. It leaves out the topic and token and says so in a comment. |
| `heimdall-hub settings set <limit> <value>` | Stores one limit for the fleet, or for one System with `--system <name>` |
| `heimdall-hub settings set <limit> --clear` | Clears it, so a System inherits again and the fleet default is the built-in one |
| `heimdall-hub settings apply <file> --manager <name>` | Applies a [configuration document](#configuration-document) under that name |
| `heimdall-hub settings release <setting>` | Ends a manager’s lock on one limit, or on `delivery.channel`, `delivery.dashboard`, or `delivery.on`, after a confirmation. `--system <name>` names one System’s own limit, and `--yes` skips the question. |
| `heimdall-hub delivery set` | [Changes delivery settings](#change-delivery-from-the-command-line) |

`settings set` and `settings release` exit with 1 and change nothing if the stored limits do not allow the change. Without a terminal, `settings release` needs `--yes`.

### Configuration document

A configuration document holds up to two parts, `initial` and `managed`. It needs at least one. [Apply Hub settings](../integrations/provision.md#apply-hub-settings) shows how to use it.

| Table | Sets |
| --- | --- |
| `[initial.conditions.<kind>]` | Starting values of the fleet default |
| `[initial.conditions.systems.<name>.<kind>]` | Starting values of one System |
| `[managed.conditions.<kind>]` | Locked values of the fleet default |
| `[managed.conditions.systems.<name>.<kind>]` | Locked values of one System |
| `[initial.delivery]`, `[managed.delivery]` | Starting or locked [delivery settings](#delivery-in-a-document) |

`conditions` takes the same kinds and [fields](#limits-and-their-defaults) as the section in `hub.toml`. To turn `settings export` output into a document, put `initial.` or `managed.` before `conditions` in each table name.

- `settings apply` reads a file as JSON if its name ends in `.json`, and as TOML otherwise. The [operator API](http.md#configuration-document-endpoint) takes the same structure as JSON.
- A setting can be in one part only. An unknown key or a value that is not a number refuses the document.
- A document cannot clear a limit. Leave it out instead.
- An empty managed part, `[managed]`, locks nothing and releases everything the manager held. So does a document without that part.
- The manager’s name has 1 to 40 characters. Names that differ only in case are one manager, as for clients.

| Stored now | An initial value | A managed value |
| --- | --- | --- |
| Nothing | Applies | Applies and locks |
| This manager’s own initial value, not edited | Applies | Applies and locks |
| Another manager’s initial value | Leaves it | Applies and locks |
| An edit, a cleared limit, or an imported value | Leaves it | Applies and locks |
| A value this manager locked | Releases it. The value stays unless it is still this manager’s unedited initial value. | Applies |
| A value another manager locked | Leaves it | Refuses the whole document |

The Hub validates the settings that would result, in every area, as for any other change. If one area is not valid, nothing changes in any of them. The import of [`[conditions]`](#where-conditions-in-hubtoml-applies) and [`[delivery]`](#where-delivery-in-hubtoml-applies) comes before the first document. If the Hub never started and `settings apply` finds no section for an area that the document names, it stops and asks you to start the Hub once.

#### Delivery in a document

| Key under `delivery` | Sets |
| --- | --- |
| `channel` | The whole delivery channel: `server`, `topic`, and an optional `token`. Without `token`, the channel has none. |
| `dashboard` | The dashboard address in each message’s link |
| `on` | Whether the Hub delivers alerts |

- Managing `channel` takes one lock on the server, topic, and token together. It does not lock `dashboard` or `on`. Name either one to lock it.
- `topic` and `token` take text, or `{ localFile = true }` for a [secret in a local file](#secrets-in-local-files). A document cannot name a path.
- An initial `channel` applies whole or not at all. If an edited or imported part of the stored channel differs from the document, the Hub leaves all of it.
- The answer gives `topic` and `token` as `set`, `local_file`, or `not_set`.

```toml
[managed.delivery.channel]
server = "https://ntfy.example"
topic = { localFile = true }
token = { localFile = true }
```

### Run an older Hub again

An older Hub ignores the stored settings and reads `[conditions]` and `[delivery]` as before. To keep your current settings, replace those sections of `hub.toml` with the output of `heimdall-hub settings export` before you downgrade. Add the topic and the token yourself, since the output leaves them out and an older Hub refuses `[delivery]` without a topic. If the ntfy server’s address has a path, the output leaves out `url` too, because the Hub never shows that path. Add the full address as `url` by hand. The stored settings stay in the database and apply again after the next upgrade.

### Limits and their defaults

| Kind | Unit | `note` | `warning` | `alert` | `hysteresis` |
| --- | --- | --- | --- | --- | --- |
| `disk` | Percent used | 70 | 80 | 90 | 5 percentage points |
| `clock` | Seconds of skew | 30 | 120 | 300 | 5 seconds |

The recovery margin must be positive and smaller than the note level and each gap between adjacent levels. Disk limits cannot exceed 100. See [disk and clock](conditions.md#disk-and-clock) for the exact boundaries.

| Field | `cpu` | `memory` | `process` |
| --- | --- | --- | --- |
| `percent` | 90 | 90 (Linux only) | — |
| `cores` | — | — | 0.5 |
| `noteMinutes` | 30 | — | 30 |
| `noteWindowMinutes` | 60 | — | 60 |
| `warningMinutes` | 120 | 30 | 120 |
| `warningWindowMinutes` | 240 | 60 | 240 |

A dash means the field does not apply. A duration must fit its window. Durations and windows range from 0.25 through 18,720 minutes. The note duration must be shorter than the warning duration. Its window cannot exceed the warning window.

The `updates` kind has `securityWarningDays` (default 3) and `rebootWarningDays` (default 7). Both accept positive values up to 3,650 days. These [age thresholds](conditions.md#updates) are separate from the Collector’s check interval.

See [worked examples](../hub/README.md) and [how the Hub evaluates load and processes](conditions.md#load-and-processes).

## Delivery settings

Alert delivery is a [Hub setting](../glossary.md#hub-settings). [Set it up and change it](../hub/alerts.md) on the dashboard, with `heimdall-hub delivery set`, through the [operator API](http.md#delivery-settings-endpoint), with a [configuration document](#delivery-in-a-document), or with an agent.

| Setting | Name | Rule |
| --- | --- | --- |
| ntfy server | `channel.server` | An `http` or `https` address without a user name, password, query, or fragment. Reads show a path in it only as `…`. |
| Topic | `channel.topic` | 1 to 64 letters, digits, hyphens, or underscores. Never read back. |
| Access token | `channel.token` | Optional, without spaces. Never read back. |
| Dashboard address | `dashboard` | An address by the same rule as the server |
| Whether delivery is on | `on` | Needs the server, the topic, and the dashboard address |

The Hub encrypts the topic and the token with AES-256-GCM before it stores them. The key is in `~/.local/state/heimdall/hub-secrets.key`. The Hub or the command that first stores a secret creates the file with mode `0600`. Each value is bound to its server, so a changed server address in the database makes it unreadable instead of sending it elsewhere. If other accounts can read the key file, the Hub logs a warning when it starts.

### Where `[delivery]` in hub.toml applies

The Hub reads `[delivery]` once and imports it at its first start on a version that stores delivery. A command that finds the section first imports it instead. Without the section, the Hub imports delivery as not set up. After that the section has no effect, as for [`[conditions]`](#where-conditions-in-hubtoml-applies). If its values change, the Hub logs a warning without them and shows a notice on **Hub settings**.

`url` becomes the server, and `topic`, `token`, and `dashboard` keep their names. A user name and password in `url` move into the encrypted access token. The Hub refuses to import a `url` with a query. **The secrets stay in `hub.toml` as plain text until you remove the section.**

### Secrets in local files

`[delivery_secrets]` names files on the Hub’s System that hold a secret. Only startup configuration can name them, and the Hub reads the section at every start.

| Key | Content |
| --- | --- |
| `server` | Required. The one ntfy server that the files are for. |
| `topic_file` | Absolute path of a file that holds only the topic |
| `token_file` | Absolute path of a file that holds only the access token |

```toml
[delivery_secrets]
server = "https://ntfy.example"
topic_file = "/run/secrets/ntfy-topic"
token_file = "/run/secrets/ntfy-token"
```

After you change the section, restart the Hub. Then tell the channel to use the files, with `heimdall-hub delivery set --topic-local-file --token-local-file` or a [document](#delivery-in-a-document). The Hub reads each file for every message, ignores space around the secret, and stores nothing of it. If a file is missing or unreadable, the send fails and the reason names the key and not the path. A change of the channel to any other server is refused while it uses a file.

### Change delivery from the command line

`heimdall-hub delivery set` changes only what its options name. Run it as the account that runs the Hub, because it encrypts with that account’s key file.

| Option | Change |
| --- | --- |
| `--server <address>` | The ntfy server. Needs the topic again, and the token if one is set. |
| `--topic-from <file>`, `--token-from <file>` | The secret in that file, read once. `-` asks for it on a terminal, or reads standard input. Standard input holds one secret. |
| `--topic-local-file`, `--token-local-file` | Take the secret from the file that `[delivery_secrets]` names |
| `--remove-token` | Remove the access token |
| `--dashboard <address>` | The dashboard address |
| `--on`, `--off` | Turn delivery on or off |

The command exits with 1 and changes nothing if the stored settings do not allow the change or a manager holds the setting. A secret is only for the settings that were stored when the command asked for it. If they change before you enter it, the command stores nothing and says so. `heimdall-hub delivery test` sends one message through the newest stored settings and says which version it used.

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
