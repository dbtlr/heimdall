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

The Hub keeps SHA-256 hashes of codes and tokens. The Collector creates a missing state directory with mode `0700` and stores the name, token, and Hub origin in `identity.json` with mode `0600`. A refused code, a pause, or an unreachable Hub leaves the file unchanged. The Collector warns if other users can access the file, write to the directory, or own the file. It refuses to run without a valid identity for the configured origin. See [ADR-0009](../decisions/0009-collectors-pair-with-the-hub.md).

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

Transcript uploads use [generation and chunk endpoints](../spec.md#upload-protocol) separately.

## Dashboard reads

The dashboard has no login. The read routes accept GET and HEAD. Other methods receive 405.

| GET path | Result |
| --- | --- |
| `/api/version` | Dashboard version |
| `/api/v1/records` | [Records, checks, and runs](../spec.md#reading-the-records-back) |
| `/api/v1/service-stops` | [Service stops and filters](../spec.md#reading-the-records-back) |
| `/api/v1/statistics` | [Latest scale readings](../spec.md#statistics-api) |
| `/api/v1/statistics/daily` | Daily scale history |
| `/api/v1/statistics/passes` | Refresh passes |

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
| [`fleet_health`](../spec.md#fleet-health) | Optional `system` or `unpaired` (default `false`) | 100 Systems, 200 Conditions, 200 evidence gaps |
| [`system_vitals`](../spec.md#system-vitals) | Required `system`, optional `range` (default `12h`) and `until` (default `now`) | 181 points, 90 gaps, 64 mounts in the latest sample |
| [`system_services`](../spec.md#system-services) | Required `system`, optional `service` and `range` (default `24h`) | 200 Services and the 200 newest matching stops |
| [`system_jobs`](../spec.md#system-jobs) | Required `system`, optional `job` | 200 jobs, each with its latest 14 runs and missed times from the last 14 cells on **Jobs** |

Names match exactly. A named System can be unpaired. `range` accepts `6h`, `12h`, `24h`, `7d`, `30d`, or `1y`. Give `until` as an ISO 8601 date and time with `Z` or an offset. A future end becomes `now`. A Vitals window that starts more than a year ago is refused.

The Service window ends at `now` and includes ongoing stops however old. The Hub keeps completed stops for 90 days.

These four tools have no paging. `omitted` counts entries the caps dropped. Narrow by name or shorten the window. Each job’s `omittedRuns` counts distinct older runs, or is `null` for unknown history. Naming a job keeps the 14-run limit.

### Hub statistics

| Tool | Inputs | Maximum per answer |
| --- | --- | --- |
| [`hub_statistics`](../spec.md#latest-statistics) | None | All 13 statistics, with `latest` null for a missing reading |
| [`hub_statistics_daily`](../spec.md#daily-statistics) | Optional `statistic`, inclusive UTC dates `from` and `to` (`YYYY-MM-DD`), and `after` | 100 daily readings and 100 gaps |
| [`hub_refresh_passes`](../spec.md#refresh-passes) | Required `from` (inclusive) and `to` (exclusive) as ISO 8601 times with `Z` or an offset. Optional `after` | 200 passes in a window of at most 14 days |

Use the [statistics API](../spec.md#statistics-api) names and cursors. Repeat the same query with `after` set to `next` until `next` is null. Each page reads a fresh snapshot. `omitted.readings` and `omitted.passes` count entries after this page.

Gaps and pass summaries cover the whole selection. The Hub retains daily readings for 365 days and passes for 14 days. Gaps start no earlier than the first retained reading of any statistic and end by `expectedThrough`. If `omitted.gaps` is positive, narrow the dates or select one statistic. An empty pass window outside retention gives no evidence of an idle Hub.

### Session costs

All [`session_costs`](../spec.md#session-costs) inputs are optional.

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
