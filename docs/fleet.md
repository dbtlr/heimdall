---
description: "Fleet example for packaging Heimdall, rendering configuration, and operating native Services on a private network."
---

# Running Heimdall with Fleet

Fleet is one [provisioner](glossary.md). If you use another tool, start with [Integrate Heimdall](integrations/README.md). For a manual install, see [Get started](getting-started/README.md).

This example follows Fleet’s `docs/specs/units.md`. The file paths under `apps/` and `services/` belong to the Fleet repository. Substitute your own System names for `server-1` and `laptop-1`.

| Fleet Application and Service | Binary | Target Systems |
| --- | --- | --- |
| `heimdall` | `heimdall-hub` | `server-1` |
| `heimdall-dashboard` | `heimdall-dashboard` | `server-1` |
| `heimdall-collector` | `heimdall-collector` | `server-1`, `laptop-1` |

Fleet selects the release, renders configuration, and sets up private network access. Each binary manages its own user Service ([ADR-0007](decisions/0007-binaries-own-their-service-config-file-holds-settings.md)).

## Applications

Declare each binary in `apps/<name>/app.toml`. Start with `apps/heimdall-collector/app.toml`.

```toml
[targets]
systems = ["laptop-1", "server-1"]

[release]
repository = "dbtlr/heimdall"
default_channel = "stable"

[install]
script_url = "https://raw.githubusercontent.com/dbtlr/heimdall/{version}/install-collector.sh"
version_env = "HEIMDALL_VERSION"

[version]
command = ["sh", "-c", "\"$HOME/.local/bin/heimdall-collector\" --version | awk '{ print $2 }'"]

[update]
command = ["sh", "-c", "curl -fsSL \"https://raw.githubusercontent.com/dbtlr/heimdall/$0/install-collector.sh\" | HEIMDALL_VERSION=\"$0\" sh"]
version_args = ["{version}"]
```

For the other two Applications, target only `server-1`. Replace the binary name in the version check. Replace the script in both the install and update commands.

| Application | Install and update script |
| --- | --- |
| `heimdall` | `install-hub.sh` |
| `heimdall-dashboard` | `install-dashboard.sh` |

The version command selects the second word from `--version` output. For example, it extracts `v0.2.0` from `heimdall-collector v0.2.0 (Report schema v1)`. Fleet ignores the leading `v` when comparing versions. See [Releasing](releasing.md) for the release process.

## Config templates

Add a `[[configs]]` entry to each Application. The paths under `target` are relative to the package user’s home directory.

Fleet resolves `op://` references on the Center. It replaces each secret placeholder with a quoted TOML string before sending the file to the System. Keep the database URL in the Hub template only. The Collector obtains its identity through [Pairing](#pairing-a-system).

### Hub

Add this entry to `apps/heimdall/app.toml`.

```toml
[[configs]]
source = "config/hub.toml.tmpl"
target = ".config/heimdall/hub.toml"
mode = "0600"

[configs.secrets.database_url]
ref = "op://fleet/shared-heimdall/database_url"
path = "database.url"
```

Use this Fleet template in `apps/heimdall/config/hub.toml.tmpl`. The placeholder becomes valid TOML when Fleet renders it.

```text
host = "127.0.0.1"
port = 8080

[database]
url = {{ secret "database_url" }}
```

- Fleet requires at least two segments in the secret’s dotted path. Use `database.url`.
- Keep the listener on loopback. Fleet forwards private Tailscale traffic to the local port.
- If you [enable ntfy alerts](hub/alerts.md), use the same secret mechanism for any private topic or access token.

### Dashboard

Add this entry to `apps/heimdall-dashboard/app.toml`.

```toml
[[configs]]
source = "config/dashboard.toml.tmpl"
target = ".config/heimdall/dashboard.toml"
mode = "0600"
```

Use `apps/heimdall-dashboard/config/dashboard.toml.tmpl` for the listener settings.

```toml
host = "127.0.0.1"
port = 3000
```

The dashboard reads the database URL from the Hub’s `hub.toml` under the same account on `server-1` ([ADR-0015](decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md)). Keep the dashboard’s ingress private. Anyone who can reach it can read its pages and API.

### Collector

Add this entry to `apps/heimdall-collector/app.toml`.

```toml
[[configs]]
source = "config/collector.toml.tmpl"
target = ".config/heimdall/collector.toml"
mode = "0600"
```

In `apps/heimdall-collector/config/collector.toml.tmpl`, use the Hub’s private DNS name and `tailnet_port`. The example uses HTTP over the tailnet because the ingress forwards TCP directly.

```toml
hub = "http://hub-host.example.ts.net:8080"
```

- For a System that sleeps, render `sleeps = true` in that System’s file. The [Stale System threshold](collectors/README.md#set-the-sleep-policy) changes from 10 minutes to 7 days. The shared template above omits this override.
- To use the [default state directory](reference/configuration.md#collector), omit `stateDir`.
- If the Hub’s scheme, hostname, or port changes, pair each System again. The Collector refuses to send its token to a different origin.

## Native Services

These examples use Linux systemd user units. Fleet runs `install`, `restart`, and `status` as the System’s `package_user`. For a Service to run, the System must match its targets and have a per-System file.

For the Hub and dashboard, match `port` in each per-System file to the corresponding listener setting. Fleet uses that value for the local health check and the destination of the ingress. The separate `tailnet_port` is the port that other Systems use.

### Hub

Create `services/heimdall/service.toml`.

```toml
description = "Heimdall Hub"
supervisor = "native"

[targets]
systems = ["server-1"]

[binary]
app = "heimdall"

[native]
install = ["{home}/.local/bin/heimdall-hub", "service", "install"]
restart = ["{home}/.local/bin/heimdall-hub", "service", "restart"]
status = ["{home}/.local/bin/heimdall-hub", "service", "status"]
log = "{home}/.local/state/heimdall/hub.log"

[ingress]
tailnet_port = "{tailnet_port}"
port = "{port}"

[health]
url = "http://127.0.0.1:{port}/api/health"

[[requires]]
path = "{home}/.local/bin/heimdall-hub"
kind = "executable"

[[requires]]
path = "{home}/.config/heimdall/hub.toml"
kind = "file"
mode = "0600"
owner = "{package_user}"
```

Set the variables for `server-1` in `services/heimdall/server-1.toml`.

```toml
home = "/home/example"
port = 8080
tailnet_port = 8080
```

The Hub applies database migrations before it starts listening. Fleet waits for HTTP 200 from [`/api/health`](reference/http.md#health) after install or restart. If the database does not answer, the health check returns 503.

### Dashboard

Create `services/heimdall-dashboard/service.toml`. The dashboard requires both configuration files.

```toml
description = "Heimdall dashboard"
supervisor = "native"

[targets]
systems = ["server-1"]

[binary]
app = "heimdall-dashboard"

[native]
install = ["{home}/.local/bin/heimdall-dashboard", "service", "install"]
restart = ["{home}/.local/bin/heimdall-dashboard", "service", "restart"]
status = ["{home}/.local/bin/heimdall-dashboard", "service", "status"]
log = "{home}/.local/state/heimdall/dashboard.log"

[ingress]
tailnet_port = "{tailnet_port}"
port = "{port}"

[health]
url = "http://127.0.0.1:{port}/api/health"

[[requires]]
path = "{home}/.local/bin/heimdall-dashboard"
kind = "executable"

[[requires]]
path = "{home}/.config/heimdall/dashboard.toml"
kind = "file"
mode = "0600"
owner = "{package_user}"

[[requires]]
path = "{home}/.config/heimdall/hub.toml"
kind = "file"
mode = "0600"
owner = "{package_user}"
```

Set the variables in `services/heimdall-dashboard/server-1.toml`.

```toml
home = "/home/example"
port = 3000
tailnet_port = 3000
```

The dashboard’s health check also requires database access. If the URL is missing or PostgreSQL does not answer within two seconds, the dashboard returns 503. Use this Service’s private address for [the records API](integrations/records.md).

### Collector

Create `services/heimdall-collector/service.toml`.

```toml
description = "Heimdall Collector"
supervisor = "native"

[targets]
systems = ["laptop-1", "server-1"]

[binary]
app = "heimdall-collector"

[native]
install = ["{home}/.local/bin/heimdall-collector", "service", "install"]
restart = ["{home}/.local/bin/heimdall-collector", "service", "restart"]
status = ["{home}/.local/bin/heimdall-collector", "service", "status"]
log = "{home}/.local/state/heimdall/collector.log"

[[requires]]
path = "{home}/.local/bin/heimdall-collector"
kind = "executable"

[[requires]]
path = "{home}/.config/heimdall/collector.toml"
kind = "file"
mode = "0600"
owner = "{package_user}"
```

The Collector opens no listening port. Omit the optional `[ingress]` and `[health]` sections. To check delivery, look at the queue in `heimdall-collector service status`. If the queue keeps growing, check the connection to the Hub.

Create a file for each target, such as `services/heimdall-collector/laptop-1.toml`.

```toml
home = "/home/example"
```

### macOS

If Fleet installs the binary and configuration without managing the launchd user agent, [pair the System](#pairing-a-system) first. Then install the Service from the package user’s login session.

```sh
~/.local/bin/heimdall-collector service install
```

After an update, repeat the command to restart the Collector with the new binary. The agent runs only while the user is logged in.

## Pairing a System

[Pair each System with the Hub](collectors/pair.md) under its `package_user`. Use the name from Fleet, including when you monitor the Hub’s own System. An unpaired Collector refuses to start and reports `not paired` in its status.

The Collector stores `identity.json` in its own state directory. Leave the file out of Fleet’s templates and records. Fleet needs no per-System token in 1Password ([ADR-0009](decisions/0009-collectors-pair-with-the-hub.md)).

## Operations Fleet must run

1. Install the compiled release binaries. When adding a setting, install a version that accepts it before you render the setting.
2. On Linux, enable linger for the package user so the unit runs at boot and survives logout.
3. Render the configuration files. Pass no settings to `service install` so the command leaves those files unchanged.
4. Start the Hub before the dashboard so the database schema is ready.
5. After changing a binary or configuration file, run the Service’s `restart` or repeat `install`. Both restart the binary.
6. Display the full `status` output. A stopped or missing unit can return exit code 0. A rejected configuration can return 2 and stop Fleet. Check for `restart pending` on the Hub and dashboard.

Each binary rotates its own log. See [Service commands and logs](reference/services.md) for the locations and rotation rules.

## Open Fleet-side asks

The identifiers below trace the original integration requests in Fleet’s `docs/specs/heimdall-asks.md`. Check their current status in Fleet before planning changes.

| Request | Integration behavior |
| --- | --- |
| A3 | Pairing removed the need to render per-System tokens. The Hub’s local and tailnet ports can stay literal values. |
| A4 | Provide a package user on each System and manage launchd agents on macOS. |
| M4 | [ADR-0011](decisions/0011-collectors-hold-what-provisioners-record.md) replaced the published Inventory and per-System record files with Collector commands. [Record installations](integrations/provision.md), remove obsolete records, and [report each backup run](integrations/jobs.md). Compare Fleet’s declarations with the dashboard’s records in `fleet doctor`. |
| A11 | Declare the dashboard Application, config template, and native Service with private ingress. |
| A12 | A12 revised A7 when [ADR-0015](decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md) moved `GET /api/v1/records` from the Hub to the dashboard. Direct `fleet doctor` to the dashboard’s private address. For versions that still expect the Hub, pass the dashboard address to `--hub`. |
| A13 | Route the private web name to the dashboard. The Hub answers 404 at `/`. Keep the Hub’s ingress for Collectors. |

If Fleet automates Pairing, it must issue the code on the Hub’s System and redeem it on the monitored System. An operator can use the same [Pairing procedure](collectors/pair.md) manually.

[Integrations](integrations/README.md) · [User guide](README.md)
