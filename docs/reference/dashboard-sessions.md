# Session time and list-price cost

The dashboard estimates what requests would cost at published model prices. The amount depends on the time window and the requests the view includes.

[Trace a list-price estimate](../dashboard/session-costs.md) · [Model prices](../sessions/prices.md) · [Cost rules](../sessions/prices.md#if-an-override-has-no-effect)

## Time windows

| View | What the amount covers |
| --- | --- |
| Home, **Agents** total | Requests since midnight in the viewer’s time zone |
| Fleet, **Agent work** total and project rows | Requests since midnight in the viewer’s time zone, including completed Sessions |
| Home running Session row, Agents running strip | The entire Session |
| Agents | Requests in the selected period, including subagents and retained work from unpaired Systems |
| Project | The project’s requests in the selected period |
| Session | The Session and its subagents, across the Session’s lifetime. Opened from Agents or a project, the page also shows the Session’s share of that period. |
| Session tree | That Session and all the separate Sessions it launched, directly or indirectly |

**Today** starts at local midnight. **7 days** covers the last 168 hours. **30 days** covers the last 720 hours. The Agents page defaults to Today. A direct project link defaults to 30 days.

The chart shows local hours for Today and local days for longer periods. The current bar is incomplete. A trailing period can also begin partway through the first bar. Clock changes can produce a day with 23 or 25 hours.

**Usually by now** compares the current local time with the same time on the previous seven local days. It takes the median of the priced subtotals on days with at least one request. Fewer than three active days give no comparison.

**Running** means a Session had a recent request. The window lasts five minutes. A Session can still count as running just after midnight even if it has no requests today. The Hub and dashboard also allow a small clock difference. A running label alone cannot confirm that a particular process is alive.

The Agents page lists running Sessions in a strip above the cost card, only while one runs. Each shows its lifetime cost and its requests in twelve five-minute bins over the last hour. The bins sit on the clock's five-minute marks, and the last one holds the current time. A request stamped up to five minutes ahead of the dashboard's clock counts in the last bin. Every Session in the strip shares one scale. A bin before the Session's first request has no bar and no floor, because no evidence exists for it. With no Session running, the strip is absent and the page heading reads **None running**.

## Breakdowns and filters

The **List-price cost** card opens on **Spend over time**: bars per local hour or day, stacked by **Project**, **System**, **Model**, or **Harness**, beside one row per entry. **Compare models** gives each model a row of bars on one common scale, with its request count and amount. The note under the rows states the scale.

**Project**, **System**, and **Harness** group Sessions. **Model** groups individual requests. Rows show their share of the priced subtotal. An unpriced request can change the ordering once a price is available.

Pointing at a bar gives its amount. Bars, rows, and headline figures use the same words, and so do Cost by role, Fleet’s **Agent work**, Home, the daily cost bars on a System’s page, and a Session’s launch card. Home’s top card gives whole dollars, rounded down after **at least**:

- **At least** gives the subtotal that Heimdall could price when some requests have no price. **At least $0.00** means that the priced requests cost nothing, or less than half a cent. An override of $0 for a local model does this.
- **No list price** means that there were requests and none of them has a price.
- **$0.00** means that there were no requests, or that all of them have prices and together cost nothing, or less than half a cent.

The list shows five rows, then one row that counts and sums the rest, so the rows add up to the period's total. Outside the Harness breakdown, lower-ranked entries share a chart segment.

Selecting a row filters the Session list only. The headline figures, chart, and Cost by role stay the same. Selecting the row again, removing the filter above the list, changing the breakdown, or changing the period clears the selection. A model filter finds Sessions that used the model. Each row still includes every model that Session used in the selected period. Switching between **Spend over time** and **Compare models** keeps a model selection and clears any other.

**Cost by role** shows main, review, and delegated work in one strip. **Review by seat** expands the review seats.

The list shows 25 Sessions per page. Running Sessions stay first in every order. The heading counts the matching Sessions and how many of them run. **Latest start** and **Cost** sit beside the heading at every width. From 640 px, each column heading also sorts. **Duration** and **Requests** show from 1024 px. A missing project or top model sorts last in either direction. The Session’s start can predate the period. Duration runs from its first request to its latest request in the period.

The Agents URL stores the range and time zone, the cost view in `view`, the breakdown in `by`, the selected entry in `pick`, and the table’s `sort`, `dir`, and `page`. Default settings may be absent. Back from a Session restores all of them.

A project opened from Agents keeps the whole Agents address. The project page uses its range and time zone, and its **Agents** link returns to the rest. Changing the project’s period clears the selection and the page, as it does on Agents. A Session opened from Agents or a project carries only the period, as `range` and `zone`.

## Project activity

Heimdall groups work by the repository folder name. Worktrees of one repository share a project. Two repositories with the same folder name also share a page. Outside a repository, Heimdall uses the working directory’s last folder. The Hub uses the latest repository the Collector identified for that working directory on the System. Without a match it falls back to the folder name.

Active time covers the five minutes after each request, limited to the selected period. Overlap counts once. For example, requests at 10:00 and 10:03 cover eight minutes together, from 10:00 through 10:08.

The Sessions list names its amount column for the period, as Agents does. On a phone, each Session shows its last request. The request is dated when it falls on another local day than the Session’s start.

The System lanes show concurrent Sessions separately. Process CPU and peak memory come from the Harness processes whose own working directories name the project. The tools and skills lists show names and counts. The page omits arguments and output.

## Session detail

**Timeline** shows when the main conversation and subagents worked. **Cost** shows how the estimate accumulated. **Trace** lists requests and tool calls in order. Selection and filters travel in the URL as `tab`, `lane`, `request`, `agent`, and `filter`. A reload or a shared link opens the same view.

Select a request mark in **Timeline** or a request row in **Trace** to select that request on all three tabs. **Cost** marks it on the running cost and links to it in **Timeline** and **Trace**. Selecting an agent in **Cost** narrows **Trace** to that agent and keeps the selection.

The totals strip shows the lifetime list-price cost. When the address carries a period, the strip also shows the Session’s share of it. The share counts the requests from the period’s start through the clock tolerance past the page’s read time. The Agents row and the project page count the same requests, so all three agree for a Session that crosses the period’s start or whose Collector clock runs ahead. The title’s **Agents** and project links open on the same period. If a Session crosses midnight, the header dates its end.

The launch card appears when a Session has a role, a launcher, or Sessions it launched. A launcher ID can be missing, refer to multiple Sessions, or point back to the Session itself. When the dashboard cannot resolve the ID, the card explains why.

**Cost by role** groups requests into main, review by seat, and delegated work. A conversation can inherit the role above it. With more than six known seats, the list keeps the five costliest and groups the rest. A class or seat with no priced request reads **No list price** and has no share. Review seats use shades of orchid. Hatching marks review work with an unknown seat. A role inferred from a T3 preamble alone supplies no launcher or review seat. See [session tags and roles](../sessions/roles.md).

## Refresh lag

The Hub stores Session totals and refreshes them after requests arrive. A Session entirely within a period can use its stored total. A Session that crosses an edge contributes only requests in the period.

For partial intervals, the dashboard can price individual requests before the Hub has refreshed the corresponding totals. After a price change, a chart bar and a stored total can briefly disagree. The project’s lanes and active time also depend on refreshed data.

The dashboard refreshes visible lists and running Sessions [every 15 seconds](dashboard.md#page-refresh-and-build-updates). When a read finds no request in the five-minute running window, the Session page keeps that reading. If work resumes, reload the page, open the Session again or change its period.

After a failed refresh, **Retry** reads the Session too. If that read fails, each refresh reads the Session until a read succeeds. [Hub status](../dashboard/check-the-hub.md) shows whether processing has fallen behind.

[Dashboard reference](dashboard.md)
