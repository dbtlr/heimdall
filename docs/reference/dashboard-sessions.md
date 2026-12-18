# Session time and list-price cost

The dashboard estimates what requests would cost at published model prices. The amount depends on the time window and the requests the view includes.

[Trace a list-price estimate](../dashboard/session-costs.md) · [Model prices](../sessions/prices.md) · [Cost rules](../sessions/prices.md#if-an-override-has-no-effect)

## Time windows

| View | What the amount covers |
| --- | --- |
| Home, **Agents** total | Requests since midnight in the viewer’s time zone |
| Fleet, **Agent work** total and project rows | Requests since midnight in the viewer’s time zone, including completed Sessions |
| Home, running Session row | The entire Session |
| Agents | Requests in the selected period, including subagents and retained work from unpaired Systems |
| Project | The project’s requests in the selected period |
| Session | The Session and its subagents, across the Session’s lifetime |
| Session tree | That Session and all the separate Sessions it launched, directly or indirectly |

**Today** starts at local midnight. **7 days** covers the last 168 hours. **30 days** covers the last 720 hours. The Agents page defaults to Today. A direct project link defaults to 30 days.

The chart shows local hours for Today and local days for longer periods. The current bar is incomplete. A trailing period can also begin partway through the first bar. Clock changes can produce a day with 23 or 25 hours.

**Usually by now** compares the current local time with the same time on the previous seven local days. It takes the median of the priced subtotals on days with at least one request. Fewer than three active days give no comparison.

**Running** means a Session had a recent request. The window lasts five minutes. A Session can still count as running just after midnight even if it has no requests today. The Hub and dashboard also allow a small clock difference. A running label alone cannot confirm that a particular process is alive.

## Breakdowns and filters

**Project**, **System**, and **Harness** group Sessions. **Model** groups individual requests. Legend entries show their share of the priced subtotal. An unpriced request can change the ordering once a price is available.

- **At least** gives the subtotal that Heimdall could price.
- **No list price** in a legend row means that none of the row’s requests have prices.
- The legend shows five entries before it folds the rest. Outside the Harness breakdown, lower-ranked entries share a chart segment.

Selecting an entry filters the Session list. Selecting it again, changing the breakdown, or changing the period clears the selection. A model filter finds Sessions that used the model. Each row still includes every model that Session used in the selected period.

The list shows 25 Sessions per page. Running Sessions stay first. A missing project or top model sorts last in either direction. On a phone, the sort choices are **Newest**, **Cost**, and **Duration**. The Session’s start can predate the period. Duration runs from its first request to its latest request in the period.

The Agents URL stores the range and time zone, the breakdown in `by`, the selected entry in `pick`, and the table’s `sort`, `dir`, and `page`. Default settings may be absent.

## Project activity

Heimdall groups work by the repository folder name. Worktrees of one repository share a project. Two repositories with the same folder name also share a page. Outside a repository, Heimdall uses the working directory’s last folder. The Hub uses the latest repository the Collector identified for that working directory on the System. Without a match it falls back to the folder name.

Active time covers the five minutes after each request, limited to the selected period. Overlap counts once. For example, requests at 10:00 and 10:03 cover eight minutes together, from 10:00 through 10:08.

The System lanes show concurrent Sessions separately. Process CPU and peak memory come from the Harness processes whose own working directories name the project. The tools and skills lists show names and counts. The page omits arguments and output.

## Session detail

**Timeline** shows when the main conversation and subagents worked. **Cost** shows how the estimate accumulated. **Trace** lists requests and tool calls in order. Selection and filters travel in the URL as `tab`, `lane`, `request`, `agent`, and `filter`.

The launch card appears when a Session has a role, a launcher, or Sessions it launched. A launcher ID can be missing, refer to multiple Sessions, or point back to the Session itself. When the dashboard cannot resolve the ID, the card explains why.

**Cost by role** groups requests into main, review by seat, and delegated work. A conversation can inherit the role above it. With more than six known seats, the list keeps the five costliest and groups the rest. Review seats use shades of orchid. Hatching marks review work with an unknown seat. A role inferred from a T3 preamble alone supplies no launcher or review seat. See [session tags and roles](../sessions/roles.md).

## Refresh lag

The Hub stores Session totals and refreshes them after requests arrive. A Session entirely within a period can use its stored total. A Session that crosses an edge contributes only requests in the period.

For partial intervals, the dashboard can price individual requests before the Hub has refreshed the corresponding totals. After a price change, a chart bar and a stored total can briefly disagree. The project’s lanes and active time also depend on refreshed data.

The dashboard refreshes visible lists automatically. An open Session page keeps its data until you reload it or open it again. [Hub status](../dashboard/check-the-hub.md) shows whether processing has fallen behind.

[Dashboard reference](dashboard.md)
