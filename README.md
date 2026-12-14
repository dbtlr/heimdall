# ![Heimdall](docs/heimdall.svg)

**Heimdall is a self-hosted dashboard for your machines and the coding agents on them.**

A build took ten minutes instead of two. By the time you check, the machine is idle again. Open its history in Heimdall to see when CPU usage climbed, which processes held the most memory, and which agent Sessions ran during the build.

Two of those Sessions belong to the same project. Open the project to see its estimated cost at model list prices, then open either Session to see what each model and subagent cost.

**[Get started](#get-started)** · [Dashboard guide](packages/dashboard/README.md) · [Spec](docs/spec.md)

## How it works

Run the Hub and dashboard on one machine. Each machine you monitor runs a Collector that samples CPU, memory, disk usage, load, and uptime every 15 seconds. The Hub stores the readings in PostgreSQL.

You or your provisioner can [record Services and scheduled jobs](docs/spec.md#recording-what-a-provisioner-installed) with the Collector. Check whether a Service restarted, see whether last night’s backup succeeded, or [get an alert through ntfy](docs/spec.md#alert-delivery) when a disk is almost full.

[Transcript capture](#capturing-transcripts) is optional. When you enable it for Claude Code, Codex, or Antigravity CLI, the Hub archives existing and new transcripts, including prompts, responses, and tool output. Heimdall uses token counts and model API list prices to [estimate costs](docs/spec.md#cost). Your subscription bill can differ.

## Get started

The dashboard has no login. [Keep it on a private network only you can access](docs/spec.md#trust).

1. [Install the binaries](docs/releasing.md#install-a-binary) for Macs with Apple silicon or Linux on x64 or ARM64.
2. [Connect the Hub to PostgreSQL](#running-the-hub). The Hub listens on `127.0.0.1` by default. For Collectors on other machines, set the Hub’s `host` to its private network address or forward traffic from your private network to the local listener. Start the Hub.
3. [Start the dashboard](#running-the-dashboard) on the same machine.
4. [Configure the Collector](#running-the-collector) with the Hub’s URL. Use `http://127.0.0.1:8080` for a local Hub with the default settings or the Hub’s private URL for a remote connection. Then [pair your first machine](#pairing-a-new-system).

## Development

Heimdall is a Bun workspace with six packages: `packages/schema` (the Report wire schema), `packages/collector`, `packages/hub`, `packages/dashboard` (the web app, [its own binary](packages/dashboard/README.md)), `packages/service` (the `service` commands, runtime log lines, and log rotation the three binaries share), and `packages/release` (the release tooling). Tool versions are pinned in `mise.toml`.

```sh
mise install
bun install
bun run verify           # format, lint, typecheck (vp check), then bun test
bun run fix              # apply formatting and lint fixes
bun run build:collector  # compile dist/heimdall-collector for this platform
bun run build:hub        # compile dist/heimdall-hub for this platform
bun run build:dashboard  # build the dashboard app, then compile dist/heimdall-dashboard
```

A pull request that changes what ships adds a changelog fragment in [`.changes/`](.changes/README.md). [Releasing](docs/releasing.md) covers fragments, cutting a release, and installing the binaries.

The Hub's tests need PostgreSQL. They use the server `HEIMDALL_TEST_DATABASE_URL` names, or else start a throwaway cluster with the `initdb` and `pg_ctl` on `PATH`. Each test creates and drops its own database. The Collector's end-to-end pairing tests run against the same test Hub. Run `bun test` from the repository root, `packages/hub`, or `packages/collector`: Bun reads the preload that stops the throwaway cluster only from a directory with a `bunfig.toml`. A run that is killed, or that runs without the preload, leaves its cluster running until the next run that starts a throwaway cluster stops it.

## Running the Collector

`heimdall-collector run` samples the System's Vitals every 15 seconds and pushes them to the Hub's ingest endpoint, `POST <hub>/api/v1/reports`, as the System it paired as, with that System's token as a bearer token. Samples wait in a SQLite queue in the state directory, which holds about 24 hours and keeps them across restarts, until the Hub accepts them.

Each setting comes from its flag, then its environment variable, then the configuration file:

| Flag          | Variable             | File key   | Default                                                                 |
| ------------- | -------------------- | ---------- | ----------------------------------------------------------------------- |
| `--hub`       | `HEIMDALL_HUB`       | `hub`      | none                                                                    |
| `--state-dir` | `HEIMDALL_STATE_DIR` | `stateDir` | `~/Library/Application Support/heimdall` on macOS, `$XDG_STATE_HOME/heimdall` on Linux |
| `--sleeps`    | `HEIMDALL_SLEEPS`    | `sleeps`   | `false`                                                                 |

The configuration file is the one `--config` names, or else the first of `.config/heimdall/collector.toml` and `.config/heimdall/collector.json` found in the working directory and each directory above it below home (up to the filesystem root when the working directory is outside home), then in the home directory, which is `~/.config/heimdall/collector.toml`, then `config.toml` or `config.json` in `$XDG_CONFIG_HOME/heimdall-collector` (`~/.config/heimdall-collector` by default). `--no-config` reads no file. A file that cannot be parsed stops the binary with exit code 2 and a message that names the line. It holds no secret:

```toml
hub = "http://hub-host.example.ts.net:8080"
```

The docker Service check reads `DOCKER_HOST` (a `unix://` URL) or else `$XDG_RUNTIME_DIR/docker.sock`, or `/run/user/<uid>/docker.sock` when `XDG_RUNTIME_DIR` is unset or relative, the socket of rootless Docker under the Collector's account. A System that runs rootful Docker or Podman sets `DOCKER_HOST` in the Collector's service environment.

Set `sleeps = true` on a System that sleeps, such as a laptop. Every Report carries the setting, and the Hub raises the stale System Condition after 7 days without hearing from a System that sleeps, and after 10 minutes without hearing from one that does not ([spec](docs/spec.md#system-conditions)).

### Capturing transcripts

`run` also uploads agent Session transcripts from the sources the configuration file lists in `[[sessions.sources]]`, and captures none when it lists no source ([ADR-0013](docs/decisions/0013-transcripts-upload-as-acknowledged-chunks-into-postgresql.md)). Each source names a Harness, `claude-code`, `codex`, or `antigravity`, and optionally a directory and a name:

```toml
[[sessions.sources]]
harness = "claude-code"            # ~/.claude, capturing projects/

[[sessions.sources]]
harness = "codex"                  # ~/.codex, capturing sessions/

[[sessions.sources]]
harness = "antigravity"            # ~/.gemini/antigravity-cli, capturing full conversation logs

[[sessions.sources]]
harness = "claude-code"
dir = "~/.claude-work"             # absolute, or under ~
name = "claude-work"
```

For Antigravity CLI, set `dir` to the directory containing `brain/` if the host uses a separate profile, as an Agent Client Protocol (ACP) host can. Give each additional profile its own source name. Enabling a source uploads its existing history too, including prompts, responses, reasoning and tool output.

`run` refuses to start when two sources share a name or a directory, even through a symbolic link, or a source names a Harness it does not know. A source whose directory does not exist is reported as absent and skipped. Every 60 seconds `run` reads what each source's files gained, writes it to a spool in the state directory, `spool.sqlite`, and uploads the spool to the Hub. The spool keeps whatever the Hub has not acknowledged, without a size limit, and `run` warns when it holds content from more than a day ago. Every Report carries the sources and the spool's size and age. The [spec](docs/spec.md#agent-session-transcripts) describes what is uploaded and the protocol.

### Pairing a new System

The Collector learns which System it is, and the token it authenticates with, by pairing with the Hub once ([ADR-0009](docs/decisions/0009-collectors-pair-with-the-hub.md)):

1. On the System that hosts the Hub, run `heimdall-hub pair <system>` with the new System's Fleet name, such as `laptop-1`. It prints a Pairing code such as `7K3M-Q9XA`.
2. On the new System, run `heimdall-collector pair <code>` within 10 minutes. It reads the Hub's URL and the state directory the way `run` does, redeems the code, and prints `Paired as laptop-1.`
3. Run `heimdall-collector service install` to start the Collector as a Service.

[Pairing a System](#pairing-a-system) describes the codes and the Hub's side.

`pair` keeps the System name and token, with the origin (scheme, host, and port) of the Hub that issued them, in `identity.json` in the state directory, readable by its owner alone, creating the directory private to its owner when it is missing, and writes it only after the Hub accepts the code. A refused or expired code, a Hub that has paused pairing, or a Hub it cannot reach exits 1 and leaves any identity it held as it was. `pair` never prints the code or the token. Pairing a paired System again rotates its token; restart a running Collector afterwards with `heimdall-collector service restart`.

`run` refuses to start without an identity and says to run `heimdall-collector pair <code>`. The identity is bound to its Hub: when the configured `hub` has another origin, `run` refuses before it sends anything, so the token never reaches another Hub, and the System pairs again with the new Hub. A `hub` that differs only in its path, such as a trailing slash or a path prefix, is the same Hub. It warns, and still runs, when `identity.json` is not private: when group or others have any access to it, can write to the state directory, or when another user owns it. Wiping the state directory loses the identity as well as the queue, and the System pairs again.

SIGTERM or SIGINT stops the Collector between samples, within 10 seconds, and the process ends by that signal; queued samples stay on disk for the next start.

## Running the Hub

`heimdall-hub serve` applies any pending database migrations, then listens for Reports at `POST /api/v1/reports`, redeems Pairing codes at `POST /api/v1/pair`, and answers `GET /api/health`. It serves no page; `GET /` answers 404, and the dashboard shows the fleet. Its first line names the address it listens on and how many Systems are paired. A migration waits at most 5 seconds for a lock another session holds, such as a stalled backup's. When it cannot get the lock, `serve` rolls back, logs the pid, application name, state, and start time of the sessions holding locks at most once a minute (PostgreSQL shows another role's sessions' state and start time only to a role with `pg_read_all_stats`, such as `pg_monitor`, so without that grant the line gives the pid and application name), and retries with a backoff of 1 to 30 seconds. It does not listen, and does not exit, until the migrations apply. Any other migration error ends `serve` with exit 1.

About once an hour, `serve` deletes raw Vitals samples older than 14 days and rollups older than a year, and logs only when that fails.

`GET /api/health` needs no token. It answers `200` with `{"database":"ok","version":"<version>"}` when the database answers a trivial query, and `503` with `{"database":"not answering","version":"<version>"}` when it fails or takes more than 2 seconds. Fleet's health check polls it, and `version` is the release `--version` prints.

| Flag               | Variable                  | File key                    | Default     |
| ------------------ | ------------------------- | --------------------------- | ----------- |
| `--database`       | `HEIMDALL_DATABASE_URL`   | `[database] url`            | none        |
| `--host`           | `HEIMDALL_HOST`           | `host`                      | `127.0.0.1` |
| `--port`           | `HEIMDALL_PORT`           | `port`                      | `8080`      |
| `--insight-reader` | `HEIMDALL_INSIGHT_READER` | `[database] insight_reader` | none        |
| `--price-overrides` | `HEIMDALL_PRICE_OVERRIDES` | `[prices] overrides` | none |
| `--price-source` | `HEIMDALL_PRICE_SOURCE` | `[prices] source` | LiteLLM's price list |

`--insight-reader` names a read-only PostgreSQL role, which the provisioner creates, that `serve` lets read the `insight` views and nothing else. [Querying the insight views](docs/insight-reader.md) describes it.

`--price-overrides` names a JSON file of model prices that add to or replace the Hub's bundled and fetched API list prices in their tiers, which `serve` loads as it starts; a relative path resolves from the working directory, not from the configuration file. See [Cost](docs/spec.md#cost) for the file's format. `--price-source` names the public price list `serve` fetches as it starts and about once a day after, adding dated entries for new models and changed prices; it defaults to `https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json`, and `off` stops the fetch. `heimdall-hub prices update` loads the bundled and configured prices and fetches the list on demand, without a restart; it takes `--database`, `--price-overrides`, and `--price-source` the same way. See [Fetched prices](docs/spec.md#cost) for what a fetch adds. `pair` and `unpair` read `--database` the same way and ignore the host and port. The configuration file is the one `--config` names, or else the first of `.config/heimdall/hub.toml` and `.config/heimdall/hub.json` found in the working directory and each directory above it below home (up to the filesystem root when the working directory is outside home), then in the home directory, which is `~/.config/heimdall/hub.toml`, then `config.toml` or `config.json` in `$XDG_CONFIG_HOME/heimdall-hub` (`~/.config/heimdall-hub` by default). `--no-config` reads no file. A file that cannot be parsed stops the binary with exit code 2 and a message that names the line. Top-level keys come before the `[database]` table:

```toml
host = "127.0.0.1"
port = 8080

[database]
url = "postgres://heimdall@localhost/heimdall"
```

The Hub sets each Condition's level: note, warning, or alert. Disk defaults to note at 70% used, warning at 80%, and alert at 90%, with a five-percentage-point recovery margin. Optional disk limits and per-System overrides belong in the same configuration file:

```toml
[conditions.disk]
note = 70
warning = 80
alert = 90
hysteresis = 5

[conditions.systems.laptop-1.disk]
warning = 85
alert = 95
```

Clock skew compares each System's clock with the Hub's, in seconds and in either direction: a note at 30, a warning at 120, and an alert at 300, with a five-second recovery margin. It takes the same kind of limits and overrides:

```toml
[conditions.clock]
note = 30
warning = 120
alert = 300
hysteresis = 5

[conditions.systems.laptop-1.clock]
note = 60
```

Unspecified System limits inherit the fleet's limits. Restart the Hub after changing them. On start, the Hub stores the limits it judges by in its database, so the dashboard can draw them. Invalid limits stop startup before database access. [Condition levels and history](docs/spec.md#condition-levels-and-history) describes levels, migration, and recovery rules.

CPU and memory Conditions count busy time across sustained work or recurring bursts. CPU above 90% for 30 minutes within an hour raises a note, and 120 minutes within four hours raises a warning. Memory above 90% for 30 minutes within an hour raises a warning. On macOS, memory counts as high whenever the kernel reports warning or critical memory pressure, at any use, so the memory percentage applies to Linux only. These defaults are configurable:

```toml
[conditions.cpu]
percent = 90
noteMinutes = 30
noteWindowMinutes = 60
warningMinutes = 120
warningWindowMinutes = 240

[conditions.memory]
percent = 90
warningMinutes = 30
warningWindowMinutes = 60

[conditions.systems.laptop-1.cpu]
percent = 95
```

Quiet readings can leave a recent pattern open. Missing samples never establish recovery. Completed episodes remain in Activity, including those found in delayed Reports. See [sustained and recurring load](docs/spec.md#sustained-and-recurring-load) for sample coverage, recovery, and configuration rules. Upgrade the Hub before the dashboard and Collectors so its migration has applied and it can store macOS pressure. Older Collectors remain compatible, but macOS high-memory judgments need the new pressure field.

Hot-process Conditions name the executable and PID when one process exceeds half a core for 30 measured minutes within an hour at note, or two hours within four hours at warning. CPU excludes descendants. Confirmed exit clears immediately; unknown readings preserve the stored level. The Collector reports the five hottest processes and bounded coverage evidence, without arguments or environment variables.

```toml
[conditions.process]
cores = 0.5
noteMinutes = 30
noteWindowMinutes = 60
warningMinutes = 120
warningWindowMinutes = 240

[conditions.systems.laptop-1.process]
cores = 0.75
```

System overrides inherit unspecified fleet values. Upgrade the Hub before Collectors to store the additive process evidence. See [hot processes](docs/spec.md#hot-processes) for identity, coverage, recovery, and configuration rules.

### Pairing a System

Each System pairs with the Hub once, and the Hub keeps only SHA-256 hashes of the tokens and codes it issues ([ADR-0009](docs/decisions/0009-collectors-pair-with-the-hub.md)). Pairing works whether `serve` runs or not, and needs no restart.

1. On the System that hosts the Hub, run `heimdall-hub pair <system>` with the System's Fleet name, such as `laptop-1`. It prints a Pairing code such as `7K3M-Q9XA` and when the code expires.
2. On that System, run `heimdall-collector pair <code>` within 10 minutes. The Collector redeems the code and keeps the System name and token it receives.

A code redeems once, reads in any case with the dash optional, and expires 10 minutes after it is issued. A later `pair` for the same System replaces its unredeemed code. `pair` for a System that is paired already rotates its token: the old token works until the new code is redeemed. `heimdall-hub unpair <system>` revokes the System's token and withdraws its pending code, and keeps its history. The dashboard no longer lists the System in its fleet overview, and lists it only in its unpaired view (`/?unpaired`) with its Vitals, last seen, and open Conditions; its System page keeps its history. Pairing the System again brings it back to the dashboard's overview once the new code is redeemed. It exits 1 when the System holds neither. To retire an unpaired System for good, `heimdall-hub purge system <system>` deletes its history and keeps its transcripts unless given `--transcripts` ([Purging a retired System](docs/spec.md#purging-a-retired-system)). Like `serve`, `pair` and `unpair` first apply any pending database migrations, and they wait for a held lock the same way, printing the holder once a minute, until it clears or the command is interrupted.

`POST /api/v1/pair` needs no token. It takes `{"code":"7K3M-Q9XA"}` and answers `200` with `{"system":"laptop-1","token":"…"}`, where the token is 32 random bytes in base64url. Every failure, whether the code is malformed, unknown, expired, or already used, answers `400` with `{"error":"invalid or expired code"}`. After 10 failed redemptions in a rolling minute across the Hub, it answers `429` with a `Retry-After` header and does not read the code until a failure ages out. Successful redemptions do not count.

The ingest endpoint answers 200 with the number of samples stored and skipped, 401 for a missing token, 403 for a token no paired System holds or a Report that names another System than its token's, 422 for an invalid Report, and 503 when the database cannot take it. Only 422 makes the Collector drop a Report ([ADR-0004](docs/decisions/0004-report-grows-additively-samples-keyed-by-system-and-time.md)). A Report rejected with 422, or with 403 for naming another System, still counts as seeing the System its token names and raises that System's Reports rejected Condition until a Report from it is stored ([ADR-0005](docs/decisions/0005-rejected-reports-count-as-seen-conditions-keep-a-timeline.md)).

SIGTERM or SIGINT stops the Hub within 10 seconds, once its running work finishes and its database connections close, and the process ends by that signal.

## Running the dashboard

`heimdall-dashboard serve` serves the dashboard, a web app that reads the Hub's database and never writes to it ([ADR-0015](docs/decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md)). It answers `GET /api/health` like the Hub, with `200` when the Hub's database answers within 2 seconds and `503` when it does not or no database URL is configured, serves the records read, `GET /api/v1/records`, and the Service stops read, `GET /api/v1/service-stops` ([Reading the records back](docs/spec.md#reading-the-records-back)), and serves the Hub's scale statistics to agents through `GET /api/v1/statistics`, `/api/v1/statistics/daily` and `/api/v1/statistics/passes` ([Statistics API](docs/spec.md#statistics-api)). Each answers any method but GET and HEAD with `405`.

| Flag     | Variable                 | File key | Default     |
| -------- | ------------------------ | -------- | ----------- |
| `--host` | `HEIMDALL_DASHBOARD_HOST` | `host`   | `127.0.0.1` |
| `--port` | `HEIMDALL_DASHBOARD_PORT` | `port`   | `3000`      |

The configuration file is the one `--config` names, or else the first of `.config/heimdall/dashboard.toml` and `.config/heimdall/dashboard.json` found in the working directory and each directory above it below home (up to the filesystem root when the working directory is outside home), then in the home directory, which is `~/.config/heimdall/dashboard.toml`, then `config.toml` or `config.json` in `$XDG_CONFIG_HOME/heimdall-dashboard` (`~/.config/heimdall-dashboard` by default). `--no-config` reads no file. A file that cannot be parsed stops the binary with exit code 2 and a message that names the line. `--port 0` picks a free port. The database URL is not a dashboard setting: the app reads the Hub's, from `HEIMDALL_DATABASE_URL` or else `[database] url` in the home `~/.config/heimdall/hub.toml` alone, which is the file the supervised Hub reads, on its first request. The [dashboard package](packages/dashboard/README.md) describes the app.

## Running as a Service

Each binary installs and supervises itself as a systemd user unit on Linux and a launchd user agent on macOS ([ADR-0007](docs/decisions/0007-binaries-own-their-service-config-file-holds-settings.md)). The commands are the same for all three binaries and both platforms, `heimdall-hub service <command>`, `heimdall-dashboard service <command>`, and `heimdall-collector service <command>`, and so is the log path.

| Binary               | Unit                           | Runs       | Log                                     | Config file                         |
| -------------------- | ------------------------------ | ---------- | --------------------------------------- | ----------------------------------- |
| `heimdall-hub`       | `com.dbtlr.heimdall.hub`       | `serve -v` | `~/.local/state/heimdall/hub.log`       | `~/.config/heimdall/hub.toml`       |
| `heimdall-dashboard` | `com.dbtlr.heimdall.dashboard` | `serve -v` | `~/.local/state/heimdall/dashboard.log` | `~/.config/heimdall/dashboard.toml` |
| `heimdall-collector` | `com.dbtlr.heimdall.collector` | `run -v`   | `~/.local/state/heimdall/collector.log` | `~/.config/heimdall/collector.toml` |

- `install` creates the log directory and, on Linux, writes `~/.config/systemd/user/<unit>.service`, but only when its content changed, and then reloads the user manager. It enables the unit and always restarts it, which is how a new binary or a changed config file takes effect. Running it again with nothing changed rewrites nothing and restarts.
- `heimdall-hub service install --port N` and `heimdall-dashboard service install --port N` first store `port = N` in the binary's config file, `hub.toml` or `dashboard.toml`, creating the file if it is missing. A file that already holds that port is left exactly as it is, and `install` refuses to create `hub.toml` beside an existing `hub.json`, or a `config.toml` or `config.json` in the binary's XDG folder, which the new file would hide, so a file Fleet rendered stays as Fleet rendered it. No other setting goes through `install`.
- On Linux, `uninstall` stops and disables the unit, deletes its file, and reloads the user manager. The config file, the log, and the Collector's queue and spool stay.
- `start`, `stop`, and `restart` drive the installed unit, and exit 1 when none is installed.
- `status` prints plain text and exits 0 whatever the unit's state, because Fleet aborts on any other code. A config file the binary refuses is the exception: `status` exits 2 and names the key, as [A mistyped setting](#a-mistyped-setting) describes. It names the unit's state and its unit, log, and config paths. The Hub's and the dashboard's add their health from `GET http://<host>:<port>/api/health`, with the host and port each reads from its own config file and loopback in place of a wildcard host, asked when the unit runs or its state is unknown, and the version that runs, with `restart pending` when that differs from the binary on disk. The Collector's adds the System it is paired as and the Hub it paired with, flags a configured Hub of another origin, or says `not paired` with how to pair it, how many samples wait in its queue, and the size of its transcript spool and the age of its oldest content. It never shows the token. On Linux it notes when linger is off for the user, because the unit then stops at logout; turn it on with `loginctl enable-linger`.

The unit runs `<absolute path of the binary> serve -v` or `run -v` from home, with no other flags and no environment, so a hand run and the supervised run read the same config file. `-v` makes every start write to the log the config file the binary read, as [A mistyped setting](#a-mistyped-setting) describes. The systemd unit restarts the binary 10 seconds after any exit but exit status 2 and never gives up; an end by SIGTERM or SIGINT, or exit status 143 or 130, counts as a clean stop. Exit status 2 is a refused config file or invocation, which no restart fixes, so the unit stays failed until `service install`, `start`, or `restart` starts it again.

On macOS the unit is `~/Library/LaunchAgents/<unit>.plist`, loaded into the user's GUI domain, `gui/<uid>`, as Mimir's agent is. It runs only while the user is logged in and loads again at each login. The plist runs the same command from home with no environment, appends both output streams to the same log, and has launchd relaunch the binary after any exit, at most once every 10 seconds.

- `install` enables the agent and always restarts the binary. When the plist changed and the agent is loaded, it first boots the agent out and waits up to 15 seconds for launchd to let it go. Only then does it write the new plist, so a failure leaves the old one and the next `install` tries again. A changed plist, or an agent that is not loaded, is bootstrapped, which starts the binary. An unchanged, loaded agent restarts with `launchctl kickstart -k`.
- `stop` boots the agent out of the GUI domain, because launchd would relaunch a stopped process, and leaves the plist in place. `start` bootstraps it again. `restart` kills and relaunches a loaded agent and bootstraps one that is not loaded. A stopped agent loads again at the next login.
- `uninstall` boots the agent out and deletes the plist. The config file, the log, and the Collector's queue and spool stay.
- `status` reads `launchctl print` and changes nothing. A stopped agent reads `not loaded, stopped`. When the user has no GUI login session, it notes that the agent loads when the user logs in.

### A mistyped setting

A key the binary does not declare, such as a misspelled `state_dir` for `stateDir`, stops the binary with exit code 2 and a message that names the key. So does a config value the schema rejects, such as `port = true`, `sleeps = "sometimes"`, or `[database] url = 5`, and a file that is not valid TOML, which the message names by line. This holds for every command of the Hub, the Collector, and the dashboard, not only `serve` and `run`. A value only an option refuses, such as `port = "eighty"`, stops every command that takes that option, `service status` included. A bad value inside `[delivery]`, `[conditions]`, `[sessions]`, or `[updates]` stops `serve` or `run` at startup too, naming the setting.

```text
heimdall-hub: Unknown key state_dir in .config/heimdall/hub.toml. Check its spelling, or remove it.
heimdall-hub: Configuration value host in .config/heimdall/hub.toml: Invalid input: expected string, received number. Correct the value, or remove it.
heimdall-hub: Option "--port" (from port in .config/heimdall/hub.toml): Expected a whole number from 0 through 65535.
```

A Service whose config file holds such a key or value does not start, so look for these lines in its log. On Linux, a refusal with exit code 2 leaves the unit failed rather than retrying it, so the log holds the refusal once; fix the file and run `service restart`. A unit installed before this rule retries every 10 seconds until `service install` runs again. A bad value inside `[delivery]`, `[conditions]`, `[sessions]`, or `[updates]` exits 1 and is retried every 10 seconds, after the binary has rotated its log. On macOS, launchd retries every refusal every 10 seconds, and each retry appends it to the log again. `-v` names the config file the run read, on stderr, before the run's own output: `› Read configuration from .config/heimdall/hub.toml.`. Run by hand, add `-v` to the command, such as `heimdall-hub serve -v`. A unit installed before `-v` was added runs without it until `service install` runs again.

[Running Heimdall with Fleet](docs/fleet.md) covers the Application declarations, config templates, and native Services Fleet, one provisioner, uses to run the three binaries.

Only a compiled binary may `install` or `uninstall`, and there is no opt-in. A run from source, such as a test, refuses before it touches the user manager. To try the real supervisor during development, compile first with `bun run build:hub`, `bun run build:dashboard`, or `bun run build:collector` and run the binary from `dist/`.

`serve` and `run` write their runtime lines to stdout, each starting with an ISO 8601 UTC time, and the unit appends both output streams to the log. Fatal startup lines on stderr carry the time too. The binary rotates its own log before it writes its first line and about once a day after: when the first timestamped line in its first 64 KB is 90 days old or the log reaches 10 MB, it copies the log to `<log>.1`, replacing the previous copy, and empties the log in place. Lines without a time, such as the `Read configuration from` line `-v` writes before the runtime starts, never make a log old.
