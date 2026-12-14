---
description: Original release scope, milestones, and remaining boundaries for Heimdall.
---

# Roadmap

This page records the scope of the original milestones. For current behavior, use the [user guide](README.md), [specification](spec.md), and [architecture decisions](decisions/README.md). For the changes in a particular release, see the [changelog](../CHANGELOG.md).

## Shape of v1

The original scope covered a personal fleet on a private network. Each System reports Vitals while awake. The Hub stores the readings and archives transcripts from selected sources. A dashboard connects System health to the work performed by coding agents.

A provisioner can supply records for installed software, Services, scheduled jobs, and files. Heimdall compares these records with what the Collector observes. The provisioner checks its own declarations.

## Out of v1

The initial scope excluded alert delivery. [M8](#m8-alerting) added it. A separate watcher would be needed to report loss of the Hub’s own System.

The dashboard remains a reader. It cannot change a System’s records. General-purpose log collection, tracing, and Harness hooks were outside the initial scope.

## M1: Walking skeleton

The first end-to-end path sent Vitals from a macOS Collector to a remote Hub. The versioned [Report schema](decisions/0004-report-grows-additively-samples-keyed-by-system-and-time.md) allows retries without duplicating samples. A rejected Report can still establish contact.

## M2: Fleet rollout

Release binaries, [user Services](reference/services.md), and [Pairing](collectors/pair.md) made the same deployment possible on Linux and macOS. The Hub retains raw Vitals for 14 days and five-minute summaries for a year. The Collector queues roughly a day of samples during an outage.

## M3: Session archive

Each System opts into [transcript capture](sessions/capture.md) by source. The Hub keeps the original content so a later parser can recover information from earlier work. The Collector keeps pending content until the Hub acknowledges it.

## M4: Fleet state

[Provisioner records](integrations/README.md) give Heimdall a way to check Services, jobs, and files without depending on a particular provisioner. The Hub mirrors the records. A provisioner can read them back through the dashboard.

## M5: Session insight

[Session insight](sessions/README.md) connects model requests, subagent usage, and list-price estimates to archived transcripts. The Hub links a Session to an observed Harness process only when the evidence supports a unique match. A separate [SQL reader](insight-reader.md) can query the derived views.

## M6: Dashboard

A [separate dashboard application](decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md) replaced the Hub’s original overview page. The first version put System readings, Conditions, and agent work on the same time axis.

## M7: System health

The Hub assigns [levels](hub/README.md) to Conditions. Sustained load, individual processes, disk use, clock skew, and package updates give operators evidence for each judgment. The dashboard distinguishes unknown readings from healthy readings.

## M8: Alerting

The Hub [sends alerts through ntfy](hub/alerts.md). A silence pauses delivery on one System while its Conditions remain visible. After a delivery outage, the Hub checks which alerts still apply.

## M9: Short Service stops

The Collector reads supervisor evidence to find [Service stops](spec.md#service-stops) between checks. A restart leaves a note for 24 hours. The Hub retains stop history for 90 days.

## M10: Services

The [Services page](dashboard/services-and-jobs.md) brings together state, stops, and installed versions. The Hub checks GitHub, npm, and OCI upstreams for newer releases on the installed version’s channel. For APT and Homebrew, the Hub uses the Collector’s package observations. An available update alone does not raise a Condition.

## M11: Dashboard redesign

Home combines System health and agent work. Activity replaces Timeline and Compare. Maintenance groups package updates and reboot notes. System, Agents, Jobs, and project pages provide the detail behind the overview. [Hub status and Doctor](dashboard/check-the-hub.md) show how the Hub itself is running.

## M12: Hub administration and MCP

An operator runs a standalone Hub from the dashboard after local setup, and agents get bounded reads of the fleet.

- The dashboard serves a read-only Model Context Protocol server at `/mcp` ([ADR-0027](decisions/0027-the-dashboard-serves-read-only-mcp-over-stateless-http.md)). Its first tool, `fleet_health`, answers which Systems need attention and when each was last seen, from the read Home uses, so an agent reads a Condition at alert with its System and level without parsing a push.
- Later tools read a System's Vitals, Services, and jobs, the Doctor statistics, and bounded Session cost summaries.
- Order: reads first, shared between the dashboard and MCP; then authorization for browsers and clients, before anything changes the Hub; then settings the Hub keeps in PostgreSQL; then retention and purging a retired System.

Size: large. Sharp edges: authorizing changes the same way across the dashboard, the command line, and MCP, and moving live configuration without changing what a running Hub judges by.

## Later

A watcher outside the Hub’s System and longer-term availability history for Systems and Services remain separate from the original dashboard work.

The dashboard and its APIs rely on a network only the operator can reach. Broader access requires authentication and a policy for secrets in transcripts. Full-text search across transcript content depends on that work. See [Trust](spec.md#trust).
