# Heimdall user guide

**[Monitor your first System](getting-started/README.md)** to see CPU and memory readings on your dashboard. You can do this on one machine without a provisioner or an agent Harness.

## Set up a fleet

| I want to… | Start here |
| --- | --- |
| Choose what to install on each machine | [Install the binaries](getting-started/install.md) |
| Connect a remote Collector without exposing the dashboard | [Host Heimdall on a private network](hosting/README.md) |
| Add a machine to a running Hub | [Pair a new System](collectors/pair.md) |
| Monitor a laptop that sleeps | [Configure a Collector](collectors/README.md) |
| Keep Vitals for longer, or free some space | [Change how long history is kept](dashboard/change-retention.md) |
| Change when a disk or CPU warning appears | [Change a Condition limit](dashboard/change-a-limit.md) on the dashboard, or [set it on the Hub’s System](hub/README.md) |
| Receive alerts, change where they go, or pause them during maintenance | [Set up ntfy delivery](hub/alerts.md) |

## Investigate what happened

- [Use the dashboard](dashboard/README.md) to investigate a slow build, a Service restart, or a missed job.
- [Check what the Collector keeps offline](collectors/offline.md) if a System stops reporting.
- [Explore agent Sessions](sessions/README.md) to understand which project, model, and subagents contributed to an estimate.
- [Check what transcript capture uploads](sessions/capture.md) before you enable it. The archive includes existing conversations and tool output.

## Integrate and maintain Heimdall

- [Record installations and read them back](integrations/README.md) with your own provisioner. [Fleet](fleet.md) is one example.
- [Let an agent read fleet health, Hub statistics, and Session costs](integrations/agents.md) through the dashboard's MCP server.
- [Give an agent or provisioner its own identity](integrations/clients.md) before you let it change the Hub.
- [Query Session insight](insight-reader.md) with a separate PostgreSQL role.
- [Approve a browser to change Hub state, or revoke a lost one](hosting/approve-devices.md).
- [Upgrade Heimdall, move the Hub, or retire a System](hosting/maintenance.md).
- [Delete what the Hub keeps of a retired System](dashboard/purge-a-system.md).
- [Troubleshoot a missing reading, a startup error, or a failed alert](troubleshooting/README.md).

## Look up a detail

[Command and configuration reference](reference/README.md) · [Glossary](glossary.md)

For contributors, see [development and testing](../CONTRIBUTING.md), [writing documentation](writing.md), [principles](principles.md), [architecture](architecture.md), [milestones](roadmap.md), and [releasing](releasing.md).
