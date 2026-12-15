---
description: Index of Heimdall's architecture decision records, with the status semantics that govern how each decision binds current work.
---

# Decisions

Architecture decision records (ADRs) explain why Heimdall works as it does. For instructions, start with the [user guide](../README.md). For the current contract, see the [specification](../spec.md).

| Record status | How to use it |
| --- | --- |
| `accepted` | Follow the decision. A change of direction requires a new ADR that supersedes it. |
| `proposed` | Discuss a conflicting change before proceeding. The proposal may still change. |
| `superseded` | Follow the decision in `superseded_by`. The original record preserves the history. |
| `deprecated` | The decision no longer applies. |

## Index

- [ADR-0001 — Fleet declares, the Collector observes, the Hub remembers](0001-fleet-declares-collector-observes-hub-remembers.md) (superseded by ADR-0010)
- [ADR-0002 — The Collector observes processes, never content](0002-collector-observes-processes-never-content.md) (superseded by ADR-0012)
- [ADR-0003 — TypeScript on Bun for the Collector and the Hub](0003-typescript-on-bun-for-collector-and-hub.md)
- [ADR-0004 — The Report grows additively, and samples are keyed by System and time](0004-report-grows-additively-samples-keyed-by-system-and-time.md)
- [ADR-0005 — A rejected Report still counts as seeing its System, and Conditions keep a Timeline](0005-rejected-reports-count-as-seen-conditions-keep-a-timeline.md) (raised-and-cleared-only history superseded by ADR-0017)
- [ADR-0006 — Releases ship both binaries per platform, installed by one script each](0006-releases-ship-both-binaries-installed-by-script.md)
- [ADR-0007 — Each binary installs and supervises its own Service, and its config file is the one home for its settings](0007-binaries-own-their-service-config-file-holds-settings.md)
- [ADR-0008 — Vitals roll up into 5-minute buckets as they arrive, and serve prunes on a timer](0008-vitals-roll-up-as-they-arrive-serve-prunes.md)
- [ADR-0009 — Collectors pair with the Hub, and tokens live in the Hub's database](0009-collectors-pair-with-the-hub.md)
- [ADR-0010 — Fleet publishes the Inventory to the Hub, and Collectors read Fleet's install records](0010-fleet-publishes-inventory-collectors-read-install-records.md) (superseded by ADR-0011)
- [ADR-0011 — Collectors hold what provisioners record, and Heimdall stores no declarations](0011-collectors-hold-what-provisioners-record.md)
- [ADR-0012 — The Hub archives agent Session transcripts](0012-hub-archives-agent-session-transcripts.md)
- [ADR-0013 — Transcripts upload as acknowledged chunks into PostgreSQL, from sources each System opts into](0013-transcripts-upload-as-acknowledged-chunks-into-postgresql.md)
- [ADR-0014 — Session insight is a rebuildable projection, read through insight views](0014-session-insight-is-a-rebuildable-projection-read-through-insight-views.md) (stored totals superseded by ADR-0016; compiled prices superseded by ADR-0024)
- [ADR-0015 — The dashboard is its own app, reading the Hub's database](0015-dashboard-is-its-own-app-reading-the-hubs-database.md) (interactive primitives superseded by ADR-0028)
- [ADR-0016 — Session stretches and totals are stored, and the Hub refreshes them](0016-session-stretches-and-totals-are-stored-and-refreshed.md)
- [ADR-0017 — The Hub sets each Condition's level](0017-the-hub-sets-condition-levels.md)
- [ADR-0018 — The Collector checks package managers on a schedule](0018-collector-checks-package-managers-on-a-schedule.md)
- [ADR-0019 — A Session's project is the git repository of its working directory](0019-a-sessions-project-is-the-git-repository-of-its-working-directory.md)
- [ADR-0020 — The Hub delivers alerts through ntfy, sending what is true now](0020-the-hub-delivers-alerts-through-ntfy.md)
- [ADR-0021 — The Collector logs Service stops from supervisor facts, and the Hub raises a note](0021-the-collector-logs-service-stops-and-the-hub-raises-a-note.md)
- [ADR-0022 — Each Service shows its installed version, and the Hub checks its upstream for newer releases](0022-services-show-their-version-and-the-hub-checks-upstreams.md)
- [ADR-0023 — The Collector holds each job run until the Hub takes it, and the Hub keeps each job's run history](0023-the-collector-holds-each-job-run-until-the-hub-takes-it.md)
- [ADR-0024 — The Hub fetches list prices daily and adds dated entries, never repricing an earlier day](0024-the-hub-fetches-list-prices-daily.md)
- [ADR-0025 — Session tags name a started conversation's role, review seat, and launching Session](0025-session-tags-name-a-started-conversations-role-seat-and-launcher.md)
- [ADR-0026 — The Hub records scale history and reports sustained refresh pressure](0026-the-hub-records-scale-history-and-reports-sustained-refresh-pressure.md)
- [ADR-0027 — The dashboard serves read-only MCP tools over stateless HTTP](0027-the-dashboard-serves-read-only-mcp-over-stateless-http.md)
- [ADR-0028 — Dashboard interactions use UI SDK behind shared components](0028-dashboard-interactions-use-ui-sdk.md)
