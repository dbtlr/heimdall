# ![Heimdall](docs/heimdall.svg)

**Heimdall is a self-hosted dashboard for your machines and the coding agents on them.**

A build took ten minutes instead of two. By the time you check, the machine is idle again. Open its history in Heimdall to see when CPU usage climbed, which processes held the most memory, and which agent Sessions ran during the build.

Two of those Sessions belong to the same project. Open the project to see its estimated cost at model list prices, then open either Session to see what each model and subagent cost.

**[Get started](docs/getting-started/README.md)** · [User guide](docs/README.md) · [Dashboard guide](docs/dashboard/README.md) · [Reference](docs/reference/README.md)

## How it works

Run the Hub and dashboard on one machine. Run a Collector on each machine you want to monitor. Heimdall calls each monitored machine a **System**.

The Collector samples CPU, memory, disk usage, load, and uptime every 15 seconds. The Hub stores these readings in PostgreSQL. The dashboard reads the same database.

You or your [provisioner](docs/integrations/README.md) can record Services and scheduled jobs. Check whether a Service restarted, see whether last night’s backup succeeded, or [get an alert through ntfy](docs/hub/alerts.md) when a disk is almost full.

<a id="capturing-transcripts"></a>

[Transcript capture](docs/sessions/capture.md) is optional. When you enable a source, the Hub archives existing and new transcripts, including prompts, responses, and tool output. Heimdall uses token counts and model API list prices to [estimate costs](docs/sessions/prices.md). Your subscription bill can differ.

## Get started

**The dashboard has no login.** Keep it on a [private network only you can access](docs/hosting/README.md).

[Monitor your first System](docs/getting-started/README.md) on a Mac with Apple silicon or on Linux with x64 or ARM64. The tutorial uses PostgreSQL and the three release binaries.

<a id="pairing-a-new-system"></a>
<a id="pairing-a-system"></a>

Already have a Hub? [Pair another System](docs/collectors/pair.md) and check its first readings.

<a id="running-the-hub"></a>
<a id="running-the-dashboard"></a>
<a id="running-the-collector"></a>
<a id="running-as-a-service"></a>
<a id="a-mistyped-setting"></a>

- [Host the Hub and dashboard](docs/hosting/README.md) or [change the Hub’s limits](docs/hub/README.md).
- [Configure a Collector](docs/collectors/README.md) for a laptop or an always-on System.
- [Manage Services](docs/reference/services.md) or [troubleshoot a failed start](docs/troubleshooting/README.md).

## Development

[Build and test Heimdall](CONTRIBUTING.md) · [Read the specification](docs/spec.md) · [Explore design decisions](docs/decisions/README.md) · [Release notes](CHANGELOG.md)
