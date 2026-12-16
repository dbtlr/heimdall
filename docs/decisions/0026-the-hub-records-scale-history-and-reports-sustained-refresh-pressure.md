---
type: adr
title: ADR-0026 - The Hub records scale history and reports sustained refresh pressure
description: "The Hub keeps refresh passes for 14 days and daily scale summaries for a year. The dashboard's Doctor page and read API report threshold crossings without changing System health or sending pushes."
status: accepted
created: 2026-12-12
modified: 2026-12-16
---

# The Hub records scale history and reports sustained refresh pressure

## Context

How much work a read does depends on how the archive grows. One Session with many requests can slow its detail page and its refresh. Rebuilding stored Session insight depends on both the number of Sessions and the requests they contain. A count of subagents alone misses these differences.

The Hub refreshes stale Sessions in passes ([ADR-0016](0016-session-stretches-and-totals-are-stored-and-refreshed.md)). It checks a 10-second work budget between Sessions. A statement already running can take another 30 seconds, which explains the 40-second allowance in Hub status. The next pass starts after a 15-second pause. Hub status keeps the latest run. A nightly look at it cannot distinguish a brief spike from a queue that went undrained for hours.

After three failures the Hub sets a Session aside until it is marked stale again. Its stored totals can fall behind its requests even when the eligible queue is empty.

## Decision

Doctor is the planned dashboard page under More for scale history and threshold crossings. Hub status remains the separate checklist of the Hub's current health.

### Keep observations in the Hub's PostgreSQL database

The Hub owns collection, evaluation and pruning. Keep individual refresh passes for **14 days** and daily summaries for **365 days**, following the retention periods for Vitals in [ADR-0008](0008-vitals-roll-up-as-they-arrive-serve-prunes.md). These are observations of work the Hub did. A parser change or rebuild of Session insight cannot reconstruct them and must leave their history intact.

Record each completed refresh pass, including failures. Keep its finish time, execution order, elapsed work time, work budget in force, outcome and counts of Sessions still eligible for refresh and set aside. Measure elapsed time with a monotonic clock. Count eligible rows with fewer than three attempts after the pass. Pending ranges have yet to expand into Session keys and count separately. A failed observation leaves a gap. It must neither undo a refresh nor count as an empty queue.

Record the time a Session reaches its third failure in the same transaction that increments its attempt count. Clear that time when the Session becomes eligible again or leaves the queue. At each nightly observation, record the count set aside and the age of the oldest continuous wait since that third failure. With none set aside, the count is zero and age is inapplicable.

A Session already set aside when recording begins has no known start time. While any such wait remains, mark the exact oldest age unknown. Keep the longest wait with a recorded start as a lower bound, when available. For example, if one start is unknown and another Session has waited nine days, report at least nine days. This evidence can raise the age level but cannot lower or clear it.

### Evaluate scale once a night

Use UTC days. Attribute a pass to the day it finishes. For the day just ended, summarize pass outcomes, peak duration, peak eligible backlog and the longest run of pressure. Sample archive and queue sizes at collection time and keep that timestamp distinct from the day summarized. Include maximum requests per Session across all its conversations, total Sessions and total requests, as shown by `insight.sessions` and `insight.requests`. Keep measurements independent so a missing value affects only the statistics that need it.

A pass counts toward **refresh pressure** when it used at least its work budget **and** left eligible Sessions waiting. A pass with known measurements counts even if some refreshes failed. Any measured pass that fails either test ends the run. A single qualifying pass contributes to the recorded peaks but cannot raise the pressure level on its own.

Use the longest run of consecutive qualifying passes ending at any point in the day. Carry the trailing run across midnight, so the first pass after midnight can continue yesterday's run. Start a new sequence after a restart or a gap in observations. Mark days with missing pass coverage incomplete, including days with no passes. Preserve enough ordering and continuity information to detect gaps and carry a run beyond the raw retention period. Track the set-aside count and age independently of this rule.

The nightly pass writes one result per statistic and day. A retry must not duplicate a result or a crossing. Publish the results and level changes together. After downtime, recover historical summaries where the evidence survives. An older summary cannot replace a more recent evaluation. Leave gaps where it does not. Never substitute today's archive size for a missed observation.

### Report crossings in Doctor and the API

Apply the highest threshold reached, including equality. A complete observation below the current threshold steps the level down or clears it when below both thresholds. For pressure, both thresholds require at least two consecutive qualifying passes. Benchmarking determines the actual limits. A statistic without limits still has a history and is explicitly unevaluated.

Keep the observed value, units, applicable limits, resulting level and time of each change so a new threshold cannot rewrite the past. A crossing time records when the Hub evaluated the evidence. Retain the start of the current level even when its first daily row ages out.

Missing or incomplete evidence cannot lower or clear a level. Show the last known level with its observation time and identify the gap. With no previous evidence, report unknown. A reliable lower bound, such as an observed run during a partly recorded day, can still raise a level. A complete observation of zero set-aside Sessions clears any age crossing as well as the count crossing.

| Evidence | Nightly result |
| --- | --- |
| One pass spends its budget with work waiting, then the queue drains | Keep the peaks. The isolated pass cannot raise a warning. |
| Consecutive qualifying passes span midnight and reach the warning limit on the second day | Record a warning on the second day's evaluation. |
| An alert is open and a gap leaves only a shorter observed run | Keep the alert and mark the evidence incomplete. |
| The next complete day stays below both limits | Clear the pressure alert. Evaluate set-aside Sessions separately. |

These levels describe Heimdall's capacity across the archive. They appear in Doctor and the API only. They never create a System Condition, change System health, send a push or generate a recovered message. A System silence has no effect. The Hub has no authoritative local System identity, and attributing archive growth to one machine would misstate its health ([ADR-0017](0017-the-hub-sets-condition-levels.md), [ADR-0020](0020-the-hub-delivers-alerts-through-ntfy.md)).

### Share one aggregate read

The dashboard serves Doctor and the versioned statistics read through the same queries and the same tailnet access as its existing reads ([ADR-0015](0015-dashboard-is-its-own-app-reading-the-hubs-database.md)). Return the latest evaluated statistics with freshness, limits and levels. Allow callers to request daily history by statistic and date range. Return individual refresh passes only on explicit request for a bounded time range within the retained 14 days. Bound each response and allow callers to continue in stable order. A caller can inspect finish times, durations, budgets, outcomes and backlog counts without rerunning an archive query.

Expose only aggregate measurements and their interpretation. Exclude Session identifiers, transcript content, locators and raw error text. The read grants no database role or general query access. [ADR-0014](0014-session-insight-is-a-rebuildable-projection-read-through-insight-views.md) continues to govern Session insight. It defines the read-only insight reader role for agents querying Session history. Any additional way to query that history remains a separate decision.

## Consequences

- A backlog can build and drain between nightly evaluations. Pass history preserves the sequence for diagnosis. After 14 days only daily evidence remains.
- A missed night is distinguishable from recovery. A warning can outlast the underlying problem until the next complete observation.
- The implementing changes must specify the storage schema, limits, request parameters and response fields alongside the code that uses them. This decision sets the behavior for those changes.

## Changelog

- 2026-12-12: [Hub scale history](../spec.md#hub-scale-history) records aggregate observations of the Hub. These survive transcript deletion and System purge until normal expiry. All Session-level projections still follow transcript deletion.
- 2026-12-16 — Addendum. The read-only [Hub statistics tools](../spec.md#hub-statistics) expose the same aggregate API through [MCP](0027-the-dashboard-serves-read-only-mcp-over-stateless-http.md). Capacity levels remain separate from System health, Conditions and pushes.
