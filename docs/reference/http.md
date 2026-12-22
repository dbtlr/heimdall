# HTTP endpoints

The Hub accepts writes on port 8080 by default. The dashboard serves pages and queries on port 3000. Both default to loopback. Keep both on a [private network](../hosting/README.md).

## Health

Both processes accept `GET /api/health` without a token. Each checks its own connection to the Hub database. A healthy dashboard response alone cannot establish that the Hub is accepting Reports.

| Status | JSON field `database` | Meaning |
| --- | --- | --- |
| 200 | `"ok"` | The database answered within two seconds. |
| 503 | `"not answering"` | The query failed or timed out, or the dashboard has no database URL. |

The `version` field identifies the responding binary. The Hub returns 404 for `GET /`. The fleet page is on the dashboard.

## Pairing

`POST /api/v1/pair` on the Hub takes a JSON object with a single `code` string. It needs no token. The code request has the form `{"code":"7K3M-Q9XA"}` with a freshly issued code. The [pairing commands](../collectors/pair.md) handle the exchange.

A code has eight Crockford base32 characters. The Hub accepts either case and an optional middle dash. The code expires after 10 minutes. A new code for the System replaces an unused code. The existing token works until redemption.

| Status | Response |
| --- | --- |
| 200 | `system` and `token`. The token contains 32 random bytes encoded as base64url. The response uses `Cache-Control: no-store`. |
| 400 | `{"error":"invalid or expired code"}` for an unknown, malformed, expired, or spent code. |
| 429 | `Retry-After` gives the wait in seconds. After 10 failed attempts in a rolling minute, the Hub pauses redemption across all Systems. Successes do not count. |

The Hub keeps SHA-256 hashes of codes and tokens. The Collector creates a missing state directory with mode `0700` and stores the name, token, and Hub origin in `identity.json` with mode `0600`. A refused code, a pause, or an unreachable Hub leaves the file unchanged. The Collector warns if other users can access the file, write to the directory, or own the file. It refuses to run without a valid identity for the configured origin.

## Reports

`POST /api/v1/reports` on the Hub takes a JSON Report with the System’s bearer token. The [wire schema](../../packages/schema/src/report.ts) defines the payload.

| Status | Meaning |
| --- | --- |
| 200 | The response counts stored and skipped samples. |
| 401 | The bearer token is missing. |
| 403 | The token is unknown or belongs to a different System. |
| 422 | The Report is invalid or too large. |
| 503 | The Hub could not complete the request. |

Only a 422 can make the Collector discard rejected samples. If optional pending sections accompanied those samples, the Collector first retries them without those sections. Other failures leave the samples queued.

A 422 or a System name mismatch with a known token counts as contact from the token’s System. The Hub raises **Reports rejected** until it stores a Report from that System. See [Last seen](../glossary.md) and the [offline queue](../collectors/offline.md).

Transcript uploads use [generation and chunk endpoints](#transcript-uploads) separately.

## Transcript uploads

Use the System’s bearer token. [Transcript capture](../sessions/capture.md) sends content separately from Reports. See the [request and response schemas](../../packages/schema/src/transcripts.ts).

1. Open a generation with `POST /api/v1/transcripts/generations`. Send JSON with `source` and a `path` relative to the source directory. The Hub returns 201 with `generation` and `held`, the number of uncompressed bytes stored.
2. Send gzip data to `POST /api/v1/transcripts/generations/<id>/chunks`. Set `Heimdall-Offset` to the uncompressed byte offset. Each chunk can contain up to 1 MiB before compression and 2 MiB on the wire.

| Response | What to do |
| --- | --- |
| 200 | Continue at the byte count in `held`. A duplicate chunk adds no bytes. |
| 409 | Resume at `held` if the queued bytes continue there. Otherwise start a new generation. |
| 404 for a chunk | The generation is unknown. Start a new generation from the beginning of the file. |
| 410 | Stop sending the deleted generation. If an open returns 410, stop sending that path. |
| 401 or 403 | Keep queued content and check the Collector’s identity. |
| 413 or 422 | Keep queued content and check the payload, path and size limits. |

## Dashboard reads

The dashboard has no login. The read routes accept GET and HEAD. Other methods receive 405.

| GET path | Result |
| --- | --- |
| `/api/version` | Dashboard version |
| `/api/v1/records` | [Records, checks, and runs](records.md#read-records-back) |
| `/api/v1/service-stops` | [Service stops and filters](#service-stops) |
| `/api/v1/statistics` | [Latest scale readings](#statistics-api) |
| `/api/v1/statistics/daily` | Daily scale history |
| `/api/v1/statistics/passes` | Refresh passes |

See the [records response schema](../../packages/schema/src/records-section.ts). A failed database read returns 503.

### Service stops

Filter by exact `system` and `service` names. Use `since` to include stops starting at or after an ISO 8601 time with an offset or `Z`. Use `unpaired=include` for unpaired Systems. A repeated or empty name or time filter returns 400.

The [response](../../packages/schema/src/service-stops-section.ts) contains one flat `stops` array sorted by `system`, then `service`, then `stoppedAt` newest first. The Hub keeps completed stops for 90 days and ongoing stops until they end.

### Statistics API

Use [Doctor](../dashboard/check-the-hub.md#check-capacity-in-doctor) to interpret measurements. The [response schemas](../../packages/schema/src/statistics-read.ts) distinguish these GET routes from the smaller MCP pages.

| Path under `/api/v1/statistics` | Filters and pagination |
| --- | --- |
| Base path | Each statistic’s latest reading. Compare its `day` with `expectedThrough` to identify missed checks. |
| `/daily` | Optional `statistic`, `from` and `to`. Both UTC dates (`YYYY-MM-DD`) are inclusive. Up to 500 readings, oldest day first. |
| `/passes` | Required `from` inclusive and `to` exclusive. Give ISO 8601 timestamps with offsets or `Z`, at most 14 days apart. Up to 1,000 passes in execution order. |

`/passes` and [`hub_refresh_passes`](#mcp-server) select passes that finished at or after `from` and before `to`. They honor every fractional digit you write. The tool’s `from` and `to` state the window applied. A bound finer than a microsecond is rounded up to the next one. The applied bound shows three fractional digits when it falls on a whole millisecond, and six otherwise.

The tool’s `summary.skippedOrdinals` counts missing observations. Within each Hub run, it counts the ordinals between the window’s lowest and highest that no stored pass has. A stored pass that finished outside the window, as can happen after a clock step, does not count.

For either paged route, repeat the filters and set `after` to the previous response’s `next` until it is null. Invalid filters or cursors return 400. An absent day is a gap in observations.

## MCP server

`POST /mcp` on the dashboard answers Model Context Protocol clients over Streamable HTTP. It has no login. Send `Content-Type: application/json` and an `Accept` header that names both `application/json` and `text/event-stream`.

| Request | Response |
| --- | --- |
| A JSON-RPC request | 200 with one JSON body. The server never opens an event stream. |
| A JSON-RPC notification | 202 with no body |
| A request to listen for changes | 200 with a JSON-RPC error, code -32601. The server sends no notifications. |
| An `Accept` header without both types, on a 2025 protocol revision | 406 |
| Any method but POST | 405 |

The server keeps no session. Each read-only tool returns the same JSON as `structuredContent` and as text. A refused input or a failed read returns a tool result with `isError` set inside a 200 response.

| Tool | Inputs | Maximum per answer |
| --- | --- | --- |
| [`fleet_health`](../../packages/schema/src/fleet-health-read.ts) | Optional `system` or `unpaired` (default `false`) | 100 Systems, 200 Conditions, 200 evidence gaps |
| [`collectors`](../../packages/schema/src/collectors-read.ts) | Optional `system` | 100 Systems and 100 Pairing codes for new Systems |
| [`system_vitals`](../../packages/schema/src/system-read.ts) | Required `system`, optional `range` (default `12h`) and `until` (default `now`) | 181 points, 90 gaps, 64 mounts in the latest sample |
| [`collector_usage`](../../packages/schema/src/system-read.ts) | Required `system`, optional `range` (default `12h`) and `until` (default `now`) | 181 points and 90 gaps |
| [`system_services`](../../packages/schema/src/system-read.ts) | Required `system`, optional `service` and `range` (default `24h`) | 200 Services and the 200 newest matching stops |
| [`system_jobs`](../../packages/schema/src/system-read.ts) | Required `system`, optional `job` | 200 jobs, each with its latest 14 runs and missed times from the last 14 cells on **Jobs** |

Names match exactly. A named System can be unpaired. `range` accepts `6h`, `12h`, `24h`, `7d`, `30d`, or `1y`. Give `until` as an ISO 8601 date and time with `Z` or an offset. A future end becomes `now`. A Vitals window that starts more than a year ago is refused.

The Service window ends at `now` and includes ongoing stops however old. The Hub keeps completed stops for 90 days.

`collectors` gives each System what **Collectors** shows: its `state`, pairing, first and last accepted Report, Last seen, Collector version and platform, clock offset, transcripts waiting, the Hub's Stale System and Reports rejected Conditions, `asleepInferred`, and any replacement code's expiry. `firstAcceptedReport` is `unknown` for a pairing that sent an accepted Report before the Hub recorded first Reports. A code appears by its System and expiry only. Unpaired Systems with history follow the paired ones. A named System can also be one that is only waiting on a code.

`collector_usage` gives the Collector's own process on one System, not the whole System's Vitals. Each point holds a bucket's `cpuPercent` and `rssBytes`, each with the `average` over its `samples` and the `highest` single sample. CPU is in percent of all the System's `cpuCores`. A bucket with no Report has no point and falls in a gap. `latest` is the newest raw sample, or `null` once the Hub keeps none. Up to `12h`, buckets are 5 minutes wide, as on **Collectors**. Longer ranges widen them to stay within 181 points.

These six tools have no paging. `omitted` counts entries the caps dropped. Narrow by name or shorten the window. Each job’s `omittedRuns` counts distinct older runs, or is `null` for unknown history. Naming a job keeps the 14-run limit.

### Hub statistics

| Tool | Inputs | Maximum per answer |
| --- | --- | --- |
| [`hub_statistics`](../../packages/schema/src/statistics-read.ts) | None | All 13 statistics, with `latest` null for a missing reading |
| [`hub_statistics_daily`](../../packages/schema/src/statistics-read.ts) | Optional `statistic`, inclusive UTC dates `from` and `to` (`YYYY-MM-DD`), and `after` | 100 daily readings and 100 gaps |
| [`hub_refresh_passes`](../../packages/schema/src/statistics-read.ts) | Required `from` (inclusive) and `to` (exclusive) as ISO 8601 times with `Z` or an offset. Optional `after` | 200 passes in a window of at most 14 days |

Use the [statistics API](#statistics-api) names and cursors. Repeat the same query with `after` set to `next` until `next` is null. Each page reads a fresh snapshot. `omitted.readings` and `omitted.passes` count entries after this page.

Gaps and pass summaries cover the whole selection. The Hub retains daily readings for 365 days and passes for 14 days. Gaps start no earlier than the first retained reading of any statistic and end by `expectedThrough`. If `omitted.gaps` is positive, narrow the dates or select one statistic. An empty pass window outside retention gives no evidence of an idle Hub.

### Hub settings

[`hub_settings`](../../packages/schema/src/hub-settings-read.ts) takes an optional `system`, which narrows the Condition limits to that System. A name the Hub neither pairs nor gives limits of its own is refused.

The answer holds what **Hub settings** shows. Each applied value carries a `source` of `builtin`, `file` (hub.toml), `flag`, `environment`, or `unknown`. `unknown` comes from a Hub that recorded no sources. The answer also holds delivery state, timer pass schedules and freshness, retention, and storage. `conditionLimits` holds the built-in set, the fleet default with the fields `[conditions]` sets, and up to 100 Systems that set their own, each with its `set` fields. `set` is null when an older Hub did not record them. `omitted.systems` counts Systems past the cap. Naming a System does not lift it.

The answer never holds a database URL, an ntfy topic or token, or a file path. A failed read answers with the same refusal as every tool and names nothing it could not reach.

### Session costs

All [`session_costs`](../../packages/schema/src/session-costs-read.ts) inputs are optional.

| Input | Values | Default |
| --- | --- | --- |
| `range` | `today` from local midnight, `7d` for 168 hours, or `30d` for 720 hours | `today` |
| `timeZone` | IANA time zone for midnight and chart buckets | `UTC` |
| `project`, `system` | Exact names. Both filters apply to every figure, including Sessions retained after a System purge. | All |
| `by` | `project`, `system`, `model`, or `harness` | `project` |
| `sort` | `cost`, `started`, `duration`, or `requests`, descending with running Sessions first | `cost` |
| `page` | Integer starting at 1 | 1 |

Each page holds up to 25 Sessions with up to 10 models each. A page past `pages` has no Sessions. `omitted.sessions` counts all matching Sessions outside the page. `omitted.models` counts models dropped on this page. The breakdown holds up to 50 rows in descending order of priced cost. Narrow the selection if `omitted.rows` is positive.

The totals and chart cover all matching requests, including subagents. The last bucket extends five minutes past `now` for clock differences. If a price is missing, `costUsd` is null and `pricedCostUsd` gives the lower bound in US dollars. Chart prices can change before stored totals catch up. See [Session time and list-price cost](dashboard-sessions.md).

[Read a record back](../integrations/records.md) · [Connect an agent](../integrations/agents.md) · [Reference](README.md)
