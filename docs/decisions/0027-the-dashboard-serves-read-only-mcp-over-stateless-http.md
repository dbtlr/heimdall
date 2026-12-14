---
type: adr
title: ADR-0027 - The dashboard serves read-only MCP tools over stateless HTTP
description: "The dashboard answers Model Context Protocol clients at `/mcp` over Streamable HTTP, without sessions or event streams. Each tool is a bounded, read-only answer built from the read a dashboard page uses, with the same trust as the pages."
status: accepted
created: 2026-12-14
modified: 2026-12-14
---

# The dashboard serves read-only MCP tools over stateless HTTP

## Context

An agent that works beside the fleet needs to learn which Systems need attention. Besides the dashboard's pages, the only output that names a Condition at alert is the push the Hub sends through ntfy ([ADR-0020](0020-the-hub-delivers-alerts-through-ntfy.md)), which is written for a person's phone. An agent that parses it depends on its wording and learns nothing about warnings, notes, or how fresh the evidence is.

The dashboard already answers the question on Home, from one snapshot of the Hub's database ([ADR-0015](0015-dashboard-is-its-own-app-reading-the-hubs-database.md)). A second implementation of that read for agents could disagree with it.

Agent Harnesses connect to tools through the Model Context Protocol (MCP). A server speaks it either over stdio, as a process the Harness starts on the agent's machine, or over HTTP.

## Decision

- **The dashboard app serves MCP at `/mcp`,** as one more read route beside its pages and read API. The Hub serves none.
- **The transport is Streamable HTTP, stateless.** Every request is answered on its own with one JSON body. There is no protocol session, no server-sent event stream, and no message the server starts. A client that polls gets what is true now, as delivery sends what is true now.
- **Every tool reads, and none writes.** A tool is a named, bounded question whose answer comes from the read a dashboard page uses, inside one snapshot, so a tool and its page cannot disagree about what the Hub holds. A tool may return more of it than the page shows, and its contract says where. The server offers no resource, no prompt, no SQL, and no transcript content.
- **Every answer is bounded and says what it left out.** A tool caps what it returns, counts what the cap dropped, and offers an input that narrows the question. An unknown is a value in the answer, never an absence: a System the Hub has never heard from reads as never seen, not as healthy, and a read that fails is an error, not an empty fleet.
- **The endpoint has the dashboard's trust.** It needs no token and checks no caller, like the pages and the read API. It relies on a tailnet only its operator can reach.
- **The protocol comes from the official TypeScript SDK,** `@modelcontextprotocol/server`. Heimdall writes the tools, and the SDK owns the wire format and its revisions.

[MCP server](../spec.md#mcp-server) in the spec is the contract for each tool.

## Considered Options

- **A stdio server run on the agent's machine.** It needs the Hub's database URL, and so the Hub's credentials, on every machine an agent runs on. A stdio process that calls the dashboard's HTTP reads instead would be a second program to install that adds nothing to the HTTP endpoint.
- **The Hub serves MCP.** The Hub ingests and derives, and the dashboard serves every read (ADR-0015). The read the tool needs lives in the dashboard.
- **A JSON read route without MCP,** like the statistics API. An agent can call it, but each Harness needs glue to learn that it exists and what it takes. MCP carries the tool's description and its input and output schemas to the client.
- **Sessions and an event stream,** so the server tells a client when a Condition reaches alert. A stream needs a connection the dashboard holds open and state it keeps per client, and a client that reconnects must still ask what is true now. Whether Heimdall pushes events to agents is a separate decision.
- **Writing the JSON-RPC handling by hand.** The protocol has several revisions in use at once, and clients negotiate among them. The SDK serves the current and the earlier ones from one tool definition.

## Consequences

- Anyone who can reach the dashboard can call the tools, as they can open its pages. Authentication for the endpoint arrives with the dashboard's, under Hardening. A tool that changes something needs its own decision.
- The endpoint validates neither the `Origin` nor the `Host` header of a request, as the pages do not. That check arrives with authentication.
- A client learns of a change only by asking again.
- The dashboard's build carries the SDK, and an SDK upgrade can change which protocol revisions the endpoint answers.
- A change to a page's read changes the tool built on it. The tool's answer has its own schema in `packages/schema`, so a change that would alter the contract fails a test.
