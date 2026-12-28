# Configuration

For a setting with several sources, the first available value wins. The order is command flag, environment variable, configuration file, then default. An environment variable must be set in the environment that starts the binary. The released binaries read no `.env` file.

The Hub records what `serve` applied and where each value came from as it starts listening. **Hub settings** on the dashboard and the [`hub_settings`](http.md#hub-settings) MCP tool show that record. The Hub decides each source from how it was started: a flag on its command line, a non-empty variable, or a key present in the file. It never infers a source from the value. [Condition limits](#condition-settings), [delivery settings](#delivery-settings), [prices](#price-settings), and [retention windows](#retention-windows) are not among them, because the Hub stores those in its database. The record holds no database URL, ntfy topic or token, or file path.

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
| `--price-overrides` | `HEIMDALL_PRICE_OVERRIDES` | `[prices] overrides` | none. [Imported once](#where-prices-in-hubtoml-applies). |
| `--price-source` | `HEIMDALL_PRICE_SOURCE` | `[prices] source` | none. [Imported once](#where-prices-in-hubtoml-applies). |

`pair`, `unpair`, `access`, `settings`, `prices`, and `delivery` use the database setting. They do not need the Hub’s host or port. The listening Hub must be reachable when a Collector or a browser redeems a code.

- [Insight reader](../insight-reader.md) describes the optional PostgreSQL role.
- [Prices](#price-settings) are stored settings. [Correct a model price](../sessions/prices.md) shows how to change them.
- [Alert delivery](#delivery-settings) is a stored setting. `[delivery_secrets]` can name files that hold its secrets.

## Condition settings

Condition limits are [Hub settings](../glossary.md#hub-settings). The Hub keeps them in its database and applies a change while it runs. [Change them](../hub/README.md) with `heimdall-hub settings set`, the [operator API](http.md#condition-limits-endpoint), a [configuration document](#configuration-document), or an agent.

A limit is named by its kind and field, such as `disk.alert`. The fleet default applies to every System. A System can set any field for itself and inherits the others. A field that nobody set has its built-in default from the tables below. The Hub validates the whole result, for the fleet and every System, before it stores a change.

### Where `[conditions]` in hub.toml applies

The Hub reads the values of `[conditions]` once. It imports them at its first start on a version that stores limits, so an upgrade changes no limit. If a `settings` command runs before that start and finds the section, the command imports them instead. After the import, the section has no effect.

The Hub can have the section in a file that a command did not read. Before the import, a command that finds no section therefore leaves the import to the Hub. `settings show` and `settings export` say that nothing is stored yet, and `settings set` and `settings apply` refuse. That includes a change to a [retention window](#retention-windows), which is checked against the limits. Start the Hub once, or name its file with `--config`.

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
| `heimdall-hub settings show` | Lists each stored limit, delivery setting, price setting, and retention window with its origin, and says whether the Hub that started last recorded that it uses the stored versions. The topic and token are only set or not set. |
| `heimdall-hub settings export` | Prints the stored settings as `[conditions]`, `[delivery]`, and `[prices]` tables on standard output. It leaves out the topic, the token, the price overrides, and the retention windows, which an older Hub has no key for, and says so in comments. |
| `heimdall-hub settings export --overrides` | Prints the stored price overrides alone, as [JSON](#price-overrides-as-json) |
| `heimdall-hub settings set <limit> <value>` | Stores one limit for the fleet, or for one System with `--system <name>` |
| `heimdall-hub settings set <limit> --clear` | Clears it, so a System inherits again and the fleet default is the built-in one |
| `heimdall-hub settings set <window> <days>`, or `--clear` | Stores or clears one [retention window](#retention-windows), such as `retention.rawVitalsDays`. It takes no `--system`. A shortening shows the preview and asks first, and `--yes` skips the question. |
| `heimdall-hub settings apply <file> --manager <name>` | Applies a [configuration document](#configuration-document) under that name. One that shortens a retention window is refused without `--shorten-retention`. |
| `heimdall-hub settings release <setting>` | Ends a manager’s lock on one limit, on `delivery.channel`, `delivery.dashboard`, or `delivery.on`, on `prices.source`, on one price override as `settings show` names it, or on `retention.rawVitalsDays` or `retention.rollupDays`, after a confirmation. `--system <name>` names one System’s own limit, and `--yes` skips the question. |
| `heimdall-hub delivery set` | [Changes delivery settings](#change-delivery-from-the-command-line) |
| `heimdall-hub prices source`, `heimdall-hub prices override` | [Change prices](#change-prices-from-the-command-line) |

`settings set` and `settings release` exit with 1 and change nothing if the stored limits do not allow the change. Without a terminal, `settings release` and a shortening with `settings set` need `--yes`.

### Configuration document

A configuration document holds up to two parts, `initial` and `managed`. It needs at least one. [Apply Hub settings](../integrations/provision.md#apply-hub-settings) shows how to use it.

| Table | Sets |
| --- | --- |
| `[initial.conditions.<kind>]` | Starting values of the fleet default |
| `[initial.conditions.systems.<name>.<kind>]` | Starting values of one System |
| `[managed.conditions.<kind>]` | Locked values of the fleet default |
| `[managed.conditions.systems.<name>.<kind>]` | Locked values of one System |
| `[initial.delivery]`, `[managed.delivery]` | Starting or locked [delivery settings](#delivery-in-a-document) |
| `[initial.prices]`, `[managed.prices]` | Starting or locked [prices](#prices-in-a-document) |
| `[initial.retention]`, `[managed.retention]` | Starting or locked [retention windows](#retention-windows), as `rawVitalsDays` and `rollupDays` |

`conditions` takes the same kinds and [fields](#limits-and-their-defaults) as the section in `hub.toml`. To turn `settings export` output into a document, copy only its `[conditions]` tables and put `initial.` or `managed.` before `conditions` in each table name. Delivery and prices have other keys in a document. Write them as [Delivery in a document](#delivery-in-a-document) and [Prices in a document](#prices-in-a-document) show.

- `settings apply` reads a file as JSON if its name ends in `.json`, and as TOML otherwise. The [operator API](http.md#configuration-document-endpoint) takes the same structure as JSON.
- A setting can be in one part only. A Condition limit must be a number. An unknown key or a value of the wrong type refuses the document.
- A document cannot clear a limit. Leaving a managed limit out releases its lock and keeps its value. To clear one, release it, then run `heimdall-hub settings set <limit> --clear`.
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

The Hub validates the settings that would result, in every area, as for any other change. If one area is not valid, nothing changes in any of them. The import of [`[conditions]`](#where-conditions-in-hubtoml-applies), [`[delivery]`](#where-delivery-in-hubtoml-applies), and [prices](#where-prices-in-hubtoml-applies) comes before the first document. If the Hub never started and `settings apply` finds no section for an area that the document names, it stops and asks you to start the Hub once.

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

#### Prices in a document

| Key under `prices` | Sets |
| --- | --- |
| `source` | The [price source](#price-settings): `litellm`, the address of a list, or `off` |
| `overrides` | A list of dated overrides, with the keys of a [JSON entry](#price-overrides-as-json) |

Each override is one setting, named by its `model`, `validFrom`, and `promptOver`. An initial override that an operator changed stays as they left it, and one they removed stays removed. Managing one locks that model, day, and tier only. An override with another day is a different setting, so a document that moves a managed override to a new day adds the new one and releases the old one. The old one stays in effect until somebody removes it.

```toml
[managed.prices]
source = "https://prices.example/list.json"

[[managed.prices.overrides]]
model = "example-model"
validFrom = "2026-10-01"
contextWindow = 200000
input = 2
output = 10
```

### Run an older Hub again

An older Hub ignores the stored settings and reads `[conditions]` and `[delivery]` as before. To keep your current settings, replace those sections of `hub.toml` with the output of `heimdall-hub settings export` before you downgrade. Add the topic and the token yourself, since the output leaves them out and an older Hub refuses `[delivery]` without a topic. If the ntfy server’s address has a path, the output leaves out `url` too, because the Hub never shows that path. Add the full address as `url` by hand. The stored settings stay in the database and apply again after the next upgrade.

**An older Hub deletes history that a longer retention window kept.** It prunes raw Vitals after 14 days and rollups after 365 as soon as it starts, and it has no setting for either. Back up the database first if you need that history.

**Remove [`[delivery_secrets]`](#secrets-in-local-files) from `hub.toml` too.** An older Hub refuses a file that has this section and does not start. Write the topic and the token in `[delivery]` instead.

An older Hub also reads `[prices]`. Save the output of `heimdall-hub settings export --overrides` as a file, and name that file as `overrides` in the exported `[prices]` table.

### Retention windows

The Hub keeps each kind of history for a number of days and prunes older rows about once an hour. Two windows are [Hub settings](../glossary.md#hub-settings), for the whole fleet.

| Setting | Keeps | Default | Range |
| --- | --- | --- | --- |
| `retention.rawVitalsDays` | Vitals samples and Harness process readings | 14 | 2 to 90 |
| `retention.rollupDays` | Five-minute rollups of Vitals, disk use, and Harness processes | 365 | 90 to 3,650 |

Both are whole days of 24 hours. `rollupDays` cannot be less than `rawVitalsDays`. `rawVitalsDays` must exceed the longest Condition window by at least one day. A row exactly at the cutoff stays until the next prune.

[Shortening a window](../architecture.md#shorten-a-retention-window) needs more than an ordinary change.

| From | Shorten a window |
| --- | --- |
| An approved browser | Review what goes, then confirm |
| The local CLI | `heimdall-hub settings set retention.rawVitalsDays 7` shows the preview and asks. Without a terminal, add `--yes`. |
| The local CLI, with a document | Add `--shorten-retention` to `heimdall-hub settings apply` |
| A client | Give it the `shorten_retention` [grant](http.md#grants) |

These rules are fixed. Job runs stay 90 days, and each job’s latest 14 always stay. Ended Service stops stay 90 days, change records 365 days, individual refresh passes 14 days, and daily capacity readings 365 days. The Hub never prunes a transcript.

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

A dash means the field does not apply. A duration must fit its window. Durations and windows range from 0.25 through 18,720 minutes, and must end at least one day inside the [raw Vitals window](#retention-windows). The note duration must be shorter than the warning duration. Its window cannot exceed the warning window.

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

`url` becomes the server, without the topic if its path holds one, and `topic`, `token`, and `dashboard` keep their names. A user name and password in `url` move into the encrypted access token. The Hub refuses to import a `url` with a query. If the path of `dashboard` holds the topic, the import leaves the topic out, because every reader of the settings sees that address. The Hub or the command that imports it says so. Check that the address still opens the dashboard. **The secrets stay in `hub.toml` as plain text until you remove the section.**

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

## Price settings

The price source and each dated override are [Hub settings](../glossary.md#hub-settings). [Change them](../sessions/prices.md) on the dashboard, from the command line, through the [operator API](http.md#prices-endpoint), with a [configuration document](#prices-in-a-document), or with an agent.

| Setting | Name | Rule |
| --- | --- | --- |
| Price source | `source` | `litellm` for LiteLLM’s public list, the `http` or `https` address of another list without a user name or password, or `off`. Without a stored source, the Hub fetches LiteLLM’s list. |
| An override for every prompt | `override.<model>@<day>`, such as `override.example-model@2026-10-01` | One for each model and day |
| An override for a prompt tier | `override.<model>@<day>@<tokens>`, such as `override.example-model@2026-10-01@200000` | One for each model, day, and tier |

Reads, change records, and logs never show the query of a list’s address. Reads and change records show `?…` in its place, and a log line names only the list’s host. `settings export` leaves the query out and adds a comment that says to add it.

### Price overrides as JSON

`settings export --overrides` prints this format. A document and the operator API take the same entries, and an older Hub reads the file by `[prices] overrides`.

```json
{
  "prices": [
    {
      "model": "example-model",
      "validFrom": "2026-10-01",
      "contextWindow": 200000,
      "input": 2,
      "output": 10,
      "cacheRead": 0.5
    }
  ]
}
```

| Key | Content |
| --- | --- |
| `model` | The exact model id, without a trailing `-YYYYMMDD`. `unknown` is reserved. |
| `validFrom` | The first UTC day, as `YYYY-MM-DD` |
| `promptOver` | Optional. The entry covers prompts over this many tokens. Without it, every prompt. |
| `contextWindow` | The context window in tokens |
| `input`, `output` | Dollars per million tokens, 0 or more |
| `cacheRead`, `cacheWrite5m`, `cacheWrite1h` | Optional, the same unit. A request with tokens of a kind that has no price is unpriced. |

### Where `[prices]` in hub.toml applies

The Hub imports the price source and the overrides file once, at its first start on a version that stores prices. It takes each from its flag, then its variable, then `[prices]`. No command imports them, because it cannot see the flags and variables of the Hub. After that, neither has an effect, and `serve` accepts any text as its value. A value of another type in `hub.toml`, such as `source = 7`, still stops the start. If the inputs or the content of the file change, the Hub logs a warning without them and shows a notice on **Hub settings**.

An overrides file that is missing or not valid stops only the start that would import it. A relative path starts at the working directory. Before the import, `settings show` and `settings export` say that prices are not imported yet. The `prices` commands, and `settings apply` with a document that names prices, are refused and change nothing. Start the Hub once, then run the command again.

### When a price applies

A price change is active once the running Hub has loaded it, at the times in [this table](#when-a-change-applies). Stored Session totals are recalculated afterwards in the background, only for Sessions that used a changed model and were active on or after the first day a changed price applies. A Session that was already waiting for new totals and was active since that day counts too. Until a Session is recalculated, its stored costs keep the earlier price. **Hub settings** and [`model_prices`](http.md#model-prices) report that progress apart from whether the change is active.

The Hub fetches when it starts, about once a day after that, and after each price change, such as a change to another list or a removed override. That fetch starts within seconds, or once a fetch under way ends, at most 30 seconds later. A failed fetch is tried again after an hour. A list that arrives after the source changed is discarded.

### Change prices from the command line

| Command | Result |
| --- | --- |
| `heimdall-hub prices source <source>` | Stores the price source |
| `heimdall-hub prices override <model> --from <day> --input <dollars> --output <dollars> --context-window <tokens>` | Stores an override, or replaces the one of that day and tier. `--over <tokens>` names a tier. `--cache-read`, `--cache-write-5m`, and `--cache-write-1h` add the other prices. |
| `heimdall-hub prices override <model> --from <day> --remove` | Removes it. Add `--over` for one of a tier. |
| `heimdall-hub prices update` | Loads the newest stored prices and fetches the stored list now |

The commands exit with 1 and change nothing if the change is not valid or a manager holds the setting.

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
