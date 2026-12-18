---
description: Configure a Collector for a laptop or an always-on System, check for package updates, and monitor Docker Services.
---

# Configure a Collector

Run one Collector on each System you want to monitor. The Collector samples CPU, memory, disk usage, load, and uptime every 15 seconds while the System is awake. It sends these Vitals to the Hub in Reports.

If this is a new System, [pair the Collector](pair.md) first. A Collector needs its own identity even when it runs on the Hub’s System.

The procedures below assume an installed [Collector Service](../reference/services.md). If you run the Collector in a terminal, stop it with Ctrl+C before changing settings. Start it again with `heimdall-collector run -v`. The `-v` flag shows which configuration file the Collector read.

## Set the sleep policy

A laptop can be offline all weekend. An unexpected ten-minute gap on a server can mean trouble. The `sleeps` setting tells the Hub how long to wait before it raises the **Stale System** alert.

| When the System usually runs | Setting | The Hub raises the alert after |
| --- | --- | --- |
| Continuously | `sleeps = false` (default) | More than 10 minutes without contact |
| Only when you use it | `sleeps = true` | More than 7 days without contact |

1. On the monitored System, open `~/.config/heimdall/collector.toml` as the account that runs the Collector.
2. For a laptop, set `sleeps` before any table headings. Keep the existing Hub address. A complete example for a private Hub follows.

   ```toml
   hub = "http://hub.example:8080"
   sleeps = true
   ```

3. If the Collector runs as a Service, restart it.

   ```sh
   heimdall-collector service restart
   ```

4. In `~/.local/state/heimdall/collector.log`, look for `This System sleeps` in the latest startup messages.
5. Check for new Vitals on the System’s dashboard page before you close the laptop.

The Hub learns the setting from a Report. Until the first Report supplies the setting, the Hub assumes the System stays on. The setting changes the alert threshold. Sampling still pauses while the System sleeps.

After a Hub outage, the Hub gives Collectors time to reconnect before raising new stale System alerts. See the [timing rules](../reference/conditions.md#system-contact).

## Change the package check interval

The Collector checks local package information on startup and six hours after each check finishes. More frequent checks help when another tool refreshes package information more often.

To check every two hours, add the following table to `collector.toml`. If the table exists, change its `intervalHours` value.

```toml
[updates]
intervalHours = 2
```

Restart the Collector. In **Maintenance**, find the System and check for a warning about stale or unavailable package information.

- **APT** uses the indexes already on a Debian-family System. A recent check can still use old indexes.
- **Homebrew** requires the Collector account to own the installation and have the cached package information.
- **macOS Software Update** shows unavailable coverage. The Collector cannot determine pending updates from the local cache.

The Collector never refreshes package indexes, installs updates, or reboots the System. If the results look stale, check the tool that maintains the local metadata. See [package sources and update settings](../reference/configuration.md#collector) for custom paths.

## Monitor a Docker Service

1. [Record the Service](../integrations/provision.md#monitor-the-service) with `docker` as the supervisor. Use the container name without a leading slash. For example, this JSON describes a container called `webapp`.

   ```json
   { "name": "webapp", "supervisor": "docker", "container": "webapp" }
   ```
2. Check which Docker Engine socket the Collector account uses.

   | Environment of the Collector | Socket |
   | --- | --- |
   | `DOCKER_HOST` specifies a Unix socket | The absolute path in the `unix://` URL |
   | `DOCKER_HOST` is empty or unset and `XDG_RUNTIME_DIR` is absolute | `$XDG_RUNTIME_DIR/docker.sock` |
   | `DOCKER_HOST` is empty or unset and `XDG_RUNTIME_DIR` is missing or relative | `/run/user/<uid>/docker.sock` for that account |

3. If you use a different engine, set `DOCKER_HOST` in the **Collector Service’s environment**. For example, a Podman socket can use `unix:///run/user/1000/podman/podman.sock`. Substitute the actual path on your System.
4. After an environment change, restart the Collector.
5. In **Services**, open the recorded Service and check its supervisor state.

The Collector queries the engine directly. Changing Docker’s CLI context has no effect. An inaccessible socket or an unsupported transport such as `tcp://` gives an unknown result. An engine that reports no such container gives a stopped result. Check the socket before you replace a container.

For an application-level check, record a loopback health URL. The Collector ignores the container’s own `HEALTHCHECK`. See [Service checks](../reference/conditions.md#services).

## Next steps

- [Diagnose a gap in Vitals or a growing queue](offline.md).
- [Choose which Session transcripts to archive](../sessions/capture.md).
- [Look up configuration precedence and default paths](../reference/configuration.md).
- [Manage the Collector Service](../reference/services.md).

[User guide](../README.md)
