---
description: "Connect a coding agent to the dashboard's MCP server and ask which Systems need attention."
---

# Let an agent read fleet health

Connect a coding agent to the dashboard so it can ask which Systems need attention and when each last reported. The agent reads the same snapshot as **Home**. It needs no database role and no push to parse.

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

This excerpt from an HTTP 200 response shows the one tool. It omits the title, description, annotations, and schemas.

```json
{ "result": { "tools": [{ "name": "fleet_health" }] }, "jsonrpc": "2.0", "id": 1 }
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

3. Start Claude Code in that project and ask a question the tool answers, such as "Which Systems need attention?"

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

An answer holds at most 100 Systems and 200 Conditions. `omitted` counts what the answer left out. To give one System the whole limit, pass `system`. The limit still applies, so check `omitted` in that answer too.

An unknown System name or a database the dashboard cannot read returns a tool error with a one-sentence reason. Neither returns an empty fleet.

See the [MCP server](../spec.md#mcp-server) contract for every field, the ordering, and the limits.

[Integrations](README.md) · [User guide](../README.md)
