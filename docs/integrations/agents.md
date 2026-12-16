---
description: "Connect a coding agent to the dashboard's MCP server to investigate fleet health, Vitals, Services, and jobs."
---

# Let an agent read fleet health

Connect a coding agent to the dashboard so it can ask which Systems need attention and when each last reported. It can then investigate a System’s Vitals, Services, and jobs. Each tool reads one snapshot using the same data as the corresponding dashboard page. The agent needs no database role and no push to parse.

The dashboard serves a Model Context Protocol (MCP) server at `/mcp`. The agent's Harness starts each request, and the dashboard reads the Hub's database to answer.

```mermaid
flowchart TD
    A[Agent's Harness] -->|POST /mcp| D[Dashboard]
    C[Collector] -->|POST /api/v1/reports| H[Hub]
    H -->|Writes Conditions| P[(PostgreSQL)]
    D -->|Reads one snapshot| P
```

The server is read-only. It keeps no session and pushes nothing, so an agent that wants to notice a new Condition at alert asks again.

## Before you start

- Make sure the dashboard is running. These examples run on the dashboard's System with the default address and port.
- Keep the dashboard on your private network. The MCP server has no login, like the pages. Anyone who can open the dashboard can call it.
- For an agent on another System, use an address that System can reach in place of `127.0.0.1:3000`. See [private access](../hosting/README.md#open-the-dashboard-from-another-device).

## Check the endpoint

**On the dashboard's System**, list the server's tools.

```sh
curl -fsS http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

This excerpt from an HTTP 200 response shows the tool names. It omits the titles, descriptions, annotations, and schemas.

```json
{
  "result": {
    "tools": [
      { "name": "fleet_health" },
      { "name": "system_vitals" },
      { "name": "system_services" },
      { "name": "system_jobs" }
    ]
  },
  "jsonrpc": "2.0",
  "id": 1
}
```

If the request fails with 406, check that the `accept` header names both types.

## Connect Claude Code

1. **On the agent's System**, in the project where the agent works, add the server.

   ```sh
   claude mcp add --transport http heimdall http://127.0.0.1:3000/mcp
   ```

   Look for this line in the output.

   ```text
   Added HTTP MCP server heimdall with URL: http://127.0.0.1:3000/mcp to local config
   ```

2. Check the connection.

   ```sh
   claude mcp list
   ```

   Expected output:

   ```text
   heimdall: http://127.0.0.1:3000/mcp (HTTP) - ✔ Connected
   ```

3. Start Claude Code in that project and ask "Which Systems need attention?"

   Claude Code asks for permission before the first call to `fleet_health`.

Another Harness takes the same address in its own MCP configuration. Choose the Streamable HTTP transport. Many accept this form:

```json
{ "mcpServers": { "heimdall": { "type": "http", "url": "http://127.0.0.1:3000/mcp" } } }
```

## Read the answer

`fleet_health` returns one entry per System. With no input, it covers every paired System.

| To read | Pass |
| --- | --- |
| Every paired System | Nothing |
| One System, paired or not | `"system": "laptop-1"` |
| Unpaired Systems as well | `"unpaired": true` |

This excerpt shows a System with one Condition at alert. It omits the other fields.

```json
{
  "now": "2026-12-14T16:00:00.000Z",
  "systems": [
    {
      "system": "server-1",
      "status": "needs_you",
      "lastSeenAt": "2026-12-14T15:59:48.000Z",
      "open": { "alert": 1, "warning": 0, "note": 0 },
      "conditions": [
        {
          "kind": "low_disk",
          "level": "alert",
          "subject": "/",
          "reason": "4.1 GiB free of 100.0 GiB (4.1%).",
          "evidence": "current"
        }
      ]
    }
  ]
}
```

Check these fields before you act on an answer.

| Field | Meaning | A misleading case |
| --- | --- | --- |
| `status` | `needs_you` means an open Condition at warning or alert. | `up` means only that no such Condition is open. Compare `lastSeenAt` with `now`. |
| `lastSeenAt` | The System's [Last seen](../glossary.md). | It advances on a rejected Report. A System the Hub never heard from has `null` here and `never_seen` as its status. |
| `level` | The level the Hub set. | Old evidence never lowers it. |
| `evidence` | `current`, `old`, or `unknown`. | `current` means the evidence is recent, not that it repeated the failure. A Drift, low disk, or job Condition is `current` on recency alone. |
| `open` | A complete count for each level. | `note` includes notes that **Home** leaves to **Services** and **Maintenance**. |

An answer holds at most 100 Systems, 200 Conditions, and 200 evidence gaps. `omitted` counts what the answer left out. To give one System the whole limit, pass `system`. The limit still applies, so check `omitted` in that answer too.

An unknown System name or a database the dashboard cannot read returns a tool error with a one-sentence reason. Neither returns an empty fleet.

## Investigate one System

Use the exact `system` from `fleet_health`, even for an unpaired System. Each call reads a new snapshot. Compare `now` and `lastSeenAt` before you treat an observation as current.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Did CPU or memory use rise in the last six hours? | `system_vitals` | `{"system":"server-1","range":"6h"}` |
| Is the web Service up after its restart? | `system_services` | `{"system":"server-1","service":"web"}` |
| Did the backup run when scheduled? | `system_jobs` | `{"system":"server-1","job":"backup"}` |

For **Vitals**, check `samples` beside each average. A gap means the Hub has no Vitals for those buckets. The bucket containing the end of the window can still be empty and never counts as a gap. To inspect a peak, shorten `range` and set `until` just after it. The `latest` sample can fall outside the window.

For a **Service**, check its own `status`. A Service can be `up` with a `restarted` note. An open Service down takes precedence. If the status is `unknown`, look at `checksAt` and the last checks. Missing or old checks cannot establish that the Service is up.

For a **job**, check `runsAt` and `runsKnown`. If `runsKnown` is false, the Hub cannot judge the latest runs. A job can become `overdue` before its first run. A missed time during sleep can appear before the job is overdue because the Hub waits for awake time.

Check `omitted` before treating a list as complete. If it counts Services or jobs, ask again with the exact `service` or `job`. Each job lists up to 14 runs. `omittedRuns` counts older runs. When history is unknown, `runs`, `missed`, and `omittedRuns` are all `null`.

See the [tool inputs and limits](../reference/http.md#mcp-server) and the [MCP server](../spec.md#mcp-server) contract for every field and the ordering.

[Integrations](README.md) · [User guide](../README.md)
