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

There is no paging. `omitted` counts entries the caps dropped. Narrow by name or shorten the window. Each job’s `omittedRuns` counts distinct older runs, or is `null` for unknown history. Naming a job keeps the 14-run limit.

[Read a record back](../integrations/records.md) · [Connect an agent](../integrations/agents.md) · [Reference](README.md)
