---
description: "Connect a coding agent to the dashboard's MCP server to investigate fleet health, Hub statistics, and Session costs, to silence a System's alerts, to test alert delivery, to issue Pairing codes, to unpair a System, to change Condition limits, to change alert delivery, to change model prices, to change retention windows, to purge a retired System, and to apply a configuration document."
---

# Let an agent read fleet health and Session costs

Connect a coding agent to the dashboard so it can ask which Systems need attention and when each last reported. It can check the daily readings shown in **Doctor**, inspect individual refresh passes from the statistics API and estimate Session costs at the list prices shown in **Agents**. Each read uses one snapshot. An agent that you [grant it](#give-the-agent-its-own-identity) can also silence a System’s alerts, test alert delivery, issue a Pairing code, unpair a System, change Condition limits, change alert delivery, change model prices, change retention windows, purge a retired System, or apply a configuration document. The agent needs no database role and no push to parse.

The dashboard serves a Model Context Protocol (MCP) server at `/mcp`. The agent's Harness starts each request, and the dashboard reads the Hub's database to answer.

```mermaid
flowchart TD
    A[Agent's Harness] -->|POST /mcp| D[Dashboard]
    C[Collector] -->|POST /api/v1/reports| H[Hub]
    H -->|Writes Conditions| P[(PostgreSQL)]
    D -->|Reads one snapshot| P
    D -->|Forwards a change| H
    H -->|Sends the test message| N[ntfy]
```

Every tool only reads, except `set_silence`, `clear_silence`, `test_delivery`, `issue_pairing_code`, `withdraw_pairing_code`, `unpair_system`, `change_condition_limits`, `change_delivery_settings`, `change_prices`, `change_retention`, `apply_configuration_document`, and `purge_system`. The Hub decides whether the agent may use those twelve. It also answers `preview_retention` and `preview_system_purge`, which only read. The server keeps no session and pushes nothing, so an agent that wants to notice a new Condition at alert asks again.

## Before you start

- Make sure the dashboard is running. These examples run on the dashboard's System with the default address and port.
- Keep the dashboard on your private network. Reading through the MCP server needs no login, like the pages. Anyone who can open the dashboard can read through it.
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
      { "name": "collectors" },
      { "name": "collector_usage" },
      { "name": "system_vitals" },
      { "name": "system_services" },
      { "name": "system_jobs" },
      { "name": "hub_statistics" },
      { "name": "hub_statistics_daily" },
      { "name": "hub_refresh_passes" },
      { "name": "hub_settings" },
      { "name": "model_prices" },
      { "name": "preview_retention" },
      { "name": "preview_system_purge" },
      { "name": "session_costs" },
      { "name": "set_silence" },
      { "name": "clear_silence" },
      { "name": "test_delivery" },
      { "name": "issue_pairing_code" },
      { "name": "withdraw_pairing_code" },
      { "name": "unpair_system" },
      { "name": "change_condition_limits" },
      { "name": "change_delivery_settings" },
      { "name": "change_prices" },
      { "name": "change_retention" },
      { "name": "apply_configuration_document" },
      { "name": "purge_system" }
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

## Give the agent its own identity

Reading needs no token, so skip this section unless the agent should silence alerts, test their delivery, issue Pairing codes, unpair Systems, change Condition limits, change alert delivery, change prices, change retention windows, purge a System, or apply a configuration document. The read tools need no token. Creating a client needs a browser that is an [approved device](../hosting/approve-devices.md).

1. [Create a client](clients.md#create-a-client) for this agent. Use one client for each agent, so that you can see which one asked for a change and revoke it alone. Grant it only what it needs from `silence`, `delivery_test`, `pairing_codes`, `unpair`, `condition_limits`, `delivery_settings`, `prices`, `retention`, and `configuration_document`. Three more grants let it delete history without asking anyone: `shorten_retention`, `purge_monitoring`, and `purge_transcripts`.
2. **On the agent’s System**, put the token in the `HEIMDALL_CLIENT_TOKEN` environment variable of the account that runs the Harness.
3. If you already added the server, remove it.

   ```sh
   claude mcp remove heimdall
   ```

4. Add the server with the header. Keep the single quotes. They store the variable’s name, not the token.

   ```sh
   claude mcp add --transport http heimdall http://127.0.0.1:3000/mcp \
     --header 'Authorization: Bearer ${HEIMDALL_CLIENT_TOKEN}'
   ```

5. [Check the token](clients.md#check-the-token). A working read tool does not prove that the token is valid.

For another Harness, set the `Authorization` header in its MCP configuration. Do not commit a file that contains the token.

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

## Silence alerts during maintenance

A silence holds alert messages for one paired System. Its Conditions stay visible and still count toward its health. First [give the agent its own identity](#give-the-agent-its-own-identity) with the `silence` grant.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Hold alerts for `server-1` while you upgrade it | `set_silence` | `{"system":"server-1","for":"2h"}` |
| Is `server-1` silenced, until when, and by whom? | `fleet_health` | `{"system":"server-1"}` |
| End that silence now | `clear_silence` | `{"id":"7"}` |

`set_silence` replaces any silence the System has, including one that somebody else set. Ask the agent to check `silence` in `fleet_health` first. Calling it again counts the time from the new call.

`clear_silence` takes the `id` of one silence, so it cannot end a newer one. If `change` is null, that silence had already ended or was replaced. Read `fleet_health` again to see whether another one holds.

If the Hub refuses a change or does not answer, the tool error has a `code`. An input that the tool does not accept, such as a wrong duration, returns one plain sentence instead.

| `code` | What to do |
| --- | --- |
| `unauthorized` | [Check the token](clients.md#check-the-token) and the header in the Harness’s configuration. |
| `forbidden` | Grant `silence` to this client on the **Access** page. |
| `not_found`, `conflict` | Use the exact name of a paired System. |
| `hub_unreachable`, `unavailable` | The change may or may not have happened. Read `fleet_health` before you try again. If the dashboard does not know the Hub’s address, [set it](../reference/configuration.md#hub-address-for-changes). |

## Test alert delivery

First [give the agent its own identity](#give-the-agent-its-own-identity) with the `delivery_test` grant. Then ask it to test alert delivery. It calls `test_delivery` without arguments.

**Each call sends a real, low-priority message** to everyone who receives your alerts. The Hub sends it through the channel it already uses.

If the call succeeds, ntfy accepted the message. Check that **Heimdall test** arrived, because the agent cannot see your device. If the call fails, the tool error holds one of these.

| In the error | Meaning |
| --- | --- |
| `change.outcome` is `failed` | The message did not arrive. `change.reason` says what to check. |
| `change.outcome` is `unknown` | The message may have arrived. Check your device before the agent tries again. |
| `code` is `conflict` | The Hub sent nothing. Delivery is off or not set up, or another test is being sent. `error` says which. |
| `code` is `forbidden` | Grant `delivery_test` to this client on the **Access** page. |
| `code` is `unauthorized` | [Check the token](clients.md#check-the-token) and the header in the Harness’s configuration. |
| `code` is `hub_unreachable` or `unavailable` | The message may have been sent. Check your device before the agent tries again. |

See [what each outcome covers](../reference/http.md#delivery-test).

## Issue a Pairing code

A Pairing code lets one Collector report as the System it names. First [give the agent its own identity](#give-the-agent-its-own-identity) with the `pairing_codes` grant. **The code appears in the agent’s conversation**, which its Harness can keep in a transcript. The code works once and expires after 10 minutes.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Issue a code for `pi-1` | `issue_pairing_code` | `{"system":"pi-1"}` |
| Which codes are waiting? | `collectors` | `{}` |
| Withdraw that code | `withdraw_pairing_code` | `{"id":"12"}` |

On the new System, you or the agent [redeems the code](../collectors/pair.md#pair-the-collector). If `paired` in the answer is true, the System’s Collector keeps reporting until then. Ask the agent to check `collectors` first, because a new code replaces one that somebody else issued.

A withdrawal takes the `id` of one code, so it cannot end a newer code or a working token. If `change` is null, that code had expired, or was withdrawn or replaced. If the `code` is `conflict`, a Collector already used it. For `forbidden`, grant `pairing_codes` to this client. The other errors are those of a [silence](#silence-alerts-during-maintenance). Read `collectors` after an unknown outcome.

## Unpair a System

Unpairing cuts a System off from the Hub and keeps its history. First [give the agent its own identity](#give-the-agent-its-own-identity) with the `unpair` grant. **The System’s token stops working at once.** Only a new Pairing code connects it again, and issuing one needs the separate `pairing_codes` grant.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Which pairing does `laptop-1` have? | `collectors` | `{"system":"laptop-1"}` |
| End that pairing | `unpair_system` | `{"id":"9"}` |
| What did `laptop-1` last report? | `system_vitals` | `{"system":"laptop-1"}` |

`unpair_system` takes `pairingId` from `collectors`, never a name, so it cannot end a newer pairing. It also withdraws the System’s waiting code, ends its silence, and closes its open alert deliveries without a message. Its Conditions stay, so `fleet_health` can still count one at alert. `change.detail` names the code and the silence. If `change` is null, that pairing had already ended or was replaced.

The Collector keeps running until someone [uninstalls it on the System](../hosting/maintenance.md#retire-a-system). To delete the history as well, the agent can [purge the System](#purge-a-retired-system).

For `forbidden`, grant `unpair` to this client. The other errors are those of a [silence](#silence-alerts-during-maintenance). Read `collectors` after an unknown outcome.

## Change Condition limits

The Hub judges Conditions by these limits, for the whole fleet or for one System. First [give the agent its own identity](#give-the-agent-its-own-identity) with the `condition_limits` grant. **Raising a limit can keep an alert from reaching you.**

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Which disk limits does `laptop-1` have? | `hub_settings` | `{"system":"laptop-1"}` |
| Alert at 95% disk use on `laptop-1` | `change_condition_limits` | `{"version":3,"edits":[{"system":"laptop-1","field":"disk.alert","value":95}]}` |
| Let `laptop-1` inherit that limit again | `change_condition_limits` | `{"version":4,"edits":[{"system":"laptop-1","field":"disk.alert","value":null}]}` |

`version` is `conditionLimits.version.storedVersion` from `hub_settings`. A null `system` changes the fleet default. All edits of one call apply together, or none do. If `conditionLimits.active` is true in the answer, the Hub already uses the new limits.

| `code` | What to do |
| --- | --- |
| `invalid_settings` | Nothing changed. `problems` names each System and the limits that conflict. Change both in one call. |
| `stale_version` | Nothing changed. Somebody changed a limit first. Read `hub_settings` again. |
| `locked` | Nothing changed. `locked` names each limit and the manager that holds it. Change it through that manager, or [release it](../hub/README.md#release-a-managed-limit). |
| `forbidden` | Grant `condition_limits` to this client on the **Access** page. |

The other errors are those of a [silence](#silence-alerts-during-maintenance). Read `hub_settings` after an unknown outcome.

An agent that acts as your provisioner can use `apply_configuration_document` with the `configuration_document` grant. **It locks every limit in the managed part under the client’s name**, and releases those it managed before and leaves out. See [what a document does](provision.md#apply-hub-settings).

## Change alert delivery

First [give the agent its own identity](#give-the-agent-its-own-identity) with the `delivery_settings` grant. **An agent with this grant decides where your alerts go.**

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Is alert delivery on? | `hub_settings` | `{}` |
| Turn delivery off | `change_delivery_settings` | `{"version":3,"on":false}` |
| Open another dashboard address from messages | `change_delivery_settings` | `{"version":4,"dashboard":"https://dashboard.example"}` |

`version` is `delivery.version.storedVersion` from `hub_settings`. That tool says only whether a topic and token are set.

**Do not give the agent a topic or a token.** What it sends stays in its transcript, which Heimdall can archive. [Enter the secret yourself](../hub/alerts.md#change-the-channel), or keep it in a [local file](../reference/configuration.md#secrets-in-local-files) and let the agent send `{"localFile":true}`.

The errors are those of [Condition limits](#change-condition-limits), with `delivery_settings` as the grant. `invalid_settings` names each field that is missing or not valid.

## Change model prices

First [give the agent its own identity](#give-the-agent-its-own-identity) with the `prices` grant. **Wrong prices change every cost estimate.** Give the agent the provider’s price page instead of letting it guess.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Which models have no price? | `model_prices` | `{}` |
| What did `example-model` cost in October? | `model_prices` | `{"model":"example-model"}` |
| Price it from 1 October | `change_prices` | `{"version":3,"add":[{"model":"example-model","validFrom":"2026-10-01","contextWindow":200000,"input":2,"output":10}]}` |
| Stop fetching prices | `change_prices` | `{"version":4,"source":"off"}` |

`version` is `version.storedVersion` from `model_prices`. To correct an override that is there, use `change` with every price it should have. If `prices.active` is true in the answer, the Hub already prices by the change. Costs in `session_costs` can still use earlier prices until `recalculation.waiting` in `model_prices` is 0.

The errors are those of [Condition limits](#change-condition-limits), with `prices` as the grant. `invalid_settings` names each override in `field` and the key at fault in `part`.

## Change retention

First [give the agent its own identity](#give-the-agent-its-own-identity). The `retention` grant lets it keep history for longer. The `shorten_retention` grant lets it keep history for less time. **A shorter window deletes history for good, and nobody is asked first.** Without that grant, an operator [confirms it](../dashboard/change-retention.md#keep-history-for-less-time) in an approved browser.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| How long are raw Vitals kept, and who set that? | `hub_settings` | `{}` |
| What would go if I kept them for 7 days? | `preview_retention` | `{"rawVitalsDays":7}` |
| Keep them for 30 days | `change_retention` | `{"version":1,"edits":[{"field":"rawVitalsDays","value":30}]}` |
| Keep them for 7 days only | `change_retention` | `{"version":2,"edits":[{"field":"rawVitalsDays","value":7}]}` |

`version` is `retention.version.storedVersion` from `hub_settings`, or `version` from the preview. If `retention.active` is true in the answer, the Hub already uses the window. The next prune deletes what a shorter window leaves out, within about an hour. To keep it, set the longer window again before then.

The errors are those of [Condition limits](#change-condition-limits). For `forbidden`, the sentence names the missing grant if the agent already holds the other one. A call that shortens one window and lengthens the other needs both grants. A configuration document that shortens a window needs `shorten_retention` as well as its own grant. A problem of the kind `window` names the limit that needs raw Vitals for longer.

## Purge a retired System

**A purge deletes history for good, and nobody is asked first.** First [give the agent its own identity](#give-the-agent-its-own-identity) with `purge_monitoring`, `purge_transcripts`, or both. Each allows one part only. The System must be [unpaired](#unpair-a-system).

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| What would a purge of `laptop-1` delete? | `preview_system_purge` | `{"system":"laptop-1"}` |
| Purge its monitoring history and keep its transcripts | `purge_system` | `{"system":"laptop-1","scope":["monitoring"],"review":"<review>"}` |
| Is the purge done? | `collectors` | `{"system":"laptop-1"}` |

`review` comes from the preview, unchanged. To delete the transcripts too, with their Sessions and costs, the agent must name `transcripts` in `scope`. The answer has the `outcome` `unknown`, because the purge has only started. Keep `change.id` from it. In `collectors`, find the entry of `purges` whose `changeId` is that id. It says `running`, `applied`, or `failed` with a `reason`. A purge that failed deleted nothing. `purges` has only the latest purge of each System, so if the entry has another id, somebody purged the System again. **Recent changes** on the **Access** page has the result of yours.

| `code` | What to do |
| --- | --- |
| `review_required` | Nothing was deleted. The System holds something that was not there at the preview. Look at a new preview before you decide. |
| `conflict` | Nothing was deleted. The System is paired, a Pairing code waits for it, or another purge is running. |
| `forbidden` | On the **Access** page, grant this client `purge_monitoring`, `purge_transcripts`, or both, for the parts in `scope`. The sentence names the missing grant if the client already holds the other one. |

The other errors are those of a [silence](#silence-alerts-during-maintenance). Read `collectors` after an unknown outcome. Before you reuse the name, read [what a new System takes over](../dashboard/purge-a-system.md#before-you-reuse-the-name).

## Investigate one System

Use the exact `system` from `fleet_health`, even for an unpaired System. Each call reads a new snapshot. Compare `now` and `lastSeenAt` before you treat an observation as current.

| Ask the agent | Tool | Example arguments |
| --- | --- | --- |
| Did CPU or memory use rise in the last six hours? | `system_vitals` | `{"system":"server-1","range":"6h"}` |
| Is the web Service up after its restart? | `system_services` | `{"system":"server-1","service":"web"}` |
| Did the backup run when scheduled? | `system_jobs` | `{"system":"server-1","job":"backup"}` |
| Has the new System sent its first accepted Report? | `collectors` | `{"system":"pi-1"}` |
| Does the Collector itself use much CPU or memory? | `collector_usage` | `{"system":"server-1","range":"24h"}` |

For **Vitals**, check `samples` beside each average. A gap means the Hub has no Vitals for those buckets. The bucket containing the end of the window can still be empty and never counts as a gap. To inspect a peak, shorten `range` and set `until` just after it. The `latest` sample can fall outside the window.

For a **Service**, check its own `status`. A Service can be `up` with a `restarted` note. An open Service down takes precedence. If the status is `unknown`, look at `checksAt` and the last checks. Missing or old checks cannot establish that the Service is up.

For a **job**, check `runsAt` and `runsKnown`. If `runsKnown` is false, the Hub cannot judge the latest runs. `state` and `latestRun` never use the run history, whatever `runsKnown` says, so `state` can be `due` while `runs` lists a run. A job can become `overdue` before its first run. A missed time during sleep can appear before the job is overdue because the Hub waits for awake time.

For a **Collector**, check `firstAcceptedReport` and `lastAcceptedReportAt`, not `lastSeenAt`, which a rejected Report or a transcript upload also moves. A `stale` Condition is the Hub's judgment. `asleepInferred` is an inference. The answer never holds a Pairing code or a token.

For the **Collector's own use**, compare each point's `highest` with its `average`. A short spike shows in `highest` and is smoothed in `average`. A gap means the Hub has no Report there, not idle use. CPU is in percent of all `cpuCores`, so 1% on 8 cores is 8% of one core.

Check `omitted` before treating a list as complete. If it counts Services or jobs, ask again with the exact `service` or `job`. Each job lists up to 14 runs. `omittedRuns` counts older runs. When history is unknown, `runs`, `missed`, and `omittedRuns` are all `null`.

## Check whether the Hub kept up

If **Agents** seems behind, ask the agent to check **Doctor**. These levels describe the Hub’s capacity. They do not change System health.

1. Ask for `hub_statistics` with no arguments. Compare `summarizedThrough` with `expectedThrough`. If `pending` is true, the Hub still has time to finish yesterday’s summary.
2. Ask for `hub_statistics_daily` with `{"statistic":"peak_eligible"}` to see each day’s peak number of Sessions waiting after a refresh pass. Check `quality` and `gaps`. A gap means the Hub recorded no reading. A `lower_bound` of 20 means at least 20 Sessions waited.
3. For a recent peak, ask for `hub_refresh_passes` with a window around it. For example, use `{"from":"2026-12-12T00:00Z","to":"2026-12-13T00:00Z"}` for one UTC day. Choose a day in the last 14 days.

Look for consecutive passes where `elapsedMs` reached `budgetMs` and `eligible` stayed above zero. If `summary.skippedOrdinals` is positive, some observations are missing. Use the daily `longest_pressure_run` reading for the Hub’s evaluation.

## Check what the Hub applied

Ask the agent to call `hub_settings` with no arguments. Check `hub.settingsRecorded` and `hub.silent` first. A Hub that recorded nothing reports each `source` as `unknown`. A silent Hub reports the last settings it applied.

For one System's limits, pass `{"system":"laptop-1"}`. Read `conditionLimits.fleet.set` for the limits set fleet-wide, and the System's `set` for its own. A field in neither comes from `builtin`. Each `stored` list says who set a limit. If `conditionLimits.version.state` is `pending`, the Hub does not use the newest stored limits yet. `delivery` has a `version` and a `stored` list of its own.

## Estimate a project’s Session costs

Ask the agent to call `session_costs` with the project name shown on **Agents**. These arguments split the last seven days by model.

```json
{ "range": "7d", "timeZone": "Europe/Berlin", "project": "webapp", "by": "model" }
```

Check `totals.unpricedRequests` first. If it is positive, `costUsd` is null. For example, a `pricedCostUsd` of 12 with three unpriced requests means **at least $12** at list prices. Check the model rows and [model prices](../sessions/prices.md) to see which estimates are incomplete.

If no Sessions match, check the exact project name and period. Allow time for the Hub to [refresh Session totals](../reference/dashboard-sessions.md#refresh-lag). To narrow the result to one System, add `"system": "server-1"`. Retained Sessions still count after unpairing. Open the Session in the dashboard to investigate its requests. The tool returns no transcript content.

See [tool inputs and limits](../reference/http.md#mcp-server). Each tool links to the schema for its answer.

[Integrations](README.md) · [User guide](../README.md)
