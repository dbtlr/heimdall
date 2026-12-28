---
description: "Released Heimdall changes, compiled from changelog fragments at each release cut."
---

# Changelog

Notable changes to the Collector and the Hub, in the format of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Heimdall is pre-1.0, so a minor release can break compatibility.

From the release after v0.10.1, sections group entries as Breaking Changes, Features, and Fixes, and earlier sections use Keep a Changelog's categories.

This file holds released sections only. Pending entries live in [`.changes/`](.changes/README.md) until a release cut compiles them ([Releasing](docs/releasing.md)).

## v0.20.0 - 2026-12-28

### Breaking Changes

- **The binaries ignore `.env` files and `bunfig.toml`** (HMD-448). They used to read both from the folder they started in, which is the home directory for an installed Service. A `bunfig.toml` there could stop a binary from starting.

### Migration

**Affected surface.** A `HEIMDALL_` variable set only in a `.env` file in the folder where a binary starts.

**Why.** An unrelated file in that folder could change a binary's settings or stop it from starting.

**Before and after.** `~/.env` holds `HEIMDALL_DASHBOARD_PORT=3100`.

```text
before  the dashboard Service listens on port 3100
after   the dashboard Service uses the port in dashboard.toml, or its default
```

**Steps.**

1. Move each setting to the file key that the [configuration reference](docs/reference/configuration.md) lists for it. The dashboard reads its database URL from `~/.config/heimdall/hub.toml`.
2. `HEIMDALL_HUB_URL` has no file key. Set it in the environment that starts the dashboard.
3. Restart each Service whose settings you moved.

**Validation.** While the Hub or dashboard Service runs, the `health` line of `service status` starts with `ok` and holds the address and port you set. For the Collector, the `system` line names its Hub.

### Features

- **Choose how long monitoring history is kept** (HMD-387). An approved browser sets how long the Hub keeps raw Vitals, from 2 to 90 days, and five-minute rollups, from 90 to 3,650 days, without a restart. The defaults stay 14 and 365 days. See [Change how long history is kept](docs/dashboard/change-retention.md).
- **See what a shorter window deletes before you confirm it** (HMD-387). Hub settings draws the days that would go, counts the rows and Systems, and asks once. The next hourly prune deletes them, and setting the longer window again before then keeps them. Raw Vitals always stay at least a day longer than the longest Condition window.
- **Set retention from a script, an agent, or a provisioner** (HMD-387). `heimdall-hub settings set` takes `retention.rawVitalsDays` and `retention.rollupDays`, a configuration document takes `[initial.retention]` or `[managed.retention]`, and a client with the new `retention` grant can lengthen a window. `heimdall-hub settings apply` needs `--shorten-retention` to shorten one.
- **Large prunes no longer risk the statement timeout** (HMD-387). The Hub deletes old Vitals in small batches and goes on until its backlog is gone.
- **An older Hub ignores longer windows** (HMD-387). It prunes at 14 and 365 days as soon as it starts. Back up the database before you [run an older Hub again](docs/reference/configuration.md#run-an-older-hub-again).

- **Purge a retired System from the dashboard** (HMD-388). On **Collectors**, an approved browser sees what a purge of an unpaired System deletes and keeps, with counts, sizes and dates, and confirms it once. Its transcripts and Sessions stay unless you choose them too, and you can delete them later. See [Purge a retired System](docs/dashboard/purge-a-system.md).
- **Kept Sessions keep their project** (HMD-388). A purge used to drop the repository of every Session it kept, so their cost left the project's totals. It now keeps each working directory's repository with the transcripts. Systems purged by an earlier release cannot be repaired.
- **A purge survives a closed page and a stopped Hub** (HMD-388). It leaves a change record, from `heimdall-hub purge system` too, that says whether it finished. One that stopped midway deleted nothing and reads as failed.
- **No upload brings a purged System back** (HMD-388). The Hub now refuses a Report or a transcript that arrives with a token which ended before it was stored, and nobody can pair the name while its purge deletes. An expired Pairing code no longer holds up a purge.

- **Let a program delete history without a browser** (HMD-389). Three new client grants on **Access** allow one deletion each: `shorten_retention`, `purge_monitoring`, and `purge_transcripts`. None includes another, no other grant includes one, and no existing client gains any. See [Give an agent or provisioner its own identity](docs/integrations/clients.md#create-a-client).
- **Agents can preview and purge a retired System** (HMD-389). The MCP server adds `preview_system_purge` and `purge_system`. It also adds `preview_retention` and `change_retention`, which lengthens or shortens a window as the client’s grants allow. The Hub refuses a purge if the System was paired again or holds something new since the preview.
- **`collectors` tells what purges left** (HMD-389). The MCP tool lists purged Systems whose transcripts are kept, and how the latest purge of each System ended.
- **Recent changes names each deletion** (HMD-389). A purge says which history of which System it deleted, and a configuration document says which window it shortened.

- **Each change opens in front of the page, and the page stays still** (HMD-431). A question or a short form opens in a dialog, and on a phone as a sheet with its buttons within reach of the thumb. From 1024 px, a longer editor, such as a client's grants or a Hub setting, opens in a panel on the right with the page readable beside it. Buttons no longer turn into questions in place. **Escape** closes a dialog and returns you to the button that opened it.
- **A notice says what a change did** (HMD-431). It shows over the page and leaves by itself, or stays until you dismiss it when there is a next step. If the Hub refuses a change, the dialog stays open with the reason above its buttons and what you typed.
- **One place to set, change, and clear a silence** (HMD-431). **Silence alerts** and **Change silence** open the same dialog, and one line on the System's page says who holds the silence and until when.
- **On a phone, a Hub setting opens its own page first** (HMD-431). The page shows the value in use and where it came from. **Change** opens the editor over it. Keyboard and screen reader focus follows to the page, and back to the row.

### Fixes

- **Saving a client's grants never restores one that another device just removed** (HMD-432). **Access** now sends only the boxes you changed, and the Hub applies them to the grants it holds at that moment. A removal that landed just before a save used to be undone. Upgrade the Hub with the dashboard: the new dashboard cannot save grants on an older Hub, and says so.
- **A program can add and remove a client's grants without sending the whole list** (HMD-432). `PUT /clients/<id>/grants` also takes `added` and `removed`. See [Client endpoints](docs/reference/http.md#client-endpoints).

- **The dashboard no longer sends a device’s or client’s token to a proxy** (HMD-434). It ignores `http_proxy` and `https_proxy` when it forwards a change to the Hub, and connects straight to the Hub’s address. If the dashboard reached the Hub only through such a proxy, set `HEIMDALL_HUB_URL` to an address it can reach directly.

- **A long purge no longer delays the Conditions of other Systems** (HMD-433). While a purge deleted a System, several of the Hub's Condition checks each waited up to 30 seconds for it, so problems on other Systems surfaced late. The Hub now skips a System while its purge deletes.
- **A purged System stays purged** (HMD-433). A Hub that was judging a System while someone unpaired and purged it could bring it back with a Stale System alert. The purge now waits for that check and deletes what it left.

- **Revoking a device or client also withdraws the Pairing codes it issued** (HMD-445). A code it left waiting used to work for the rest of its 10 minutes, so whoever held it could take over that System's Reports. **Access** names the codes before you confirm and after they are withdrawn, and so do **Recent changes** and `heimdall-hub access`. Systems already paired stay paired. Upgrade the Hub with the dashboard: an older Hub leaves the codes working, and the dashboard says so.

- **The dashboard no longer states a cost, a run count or a healthy state that it cannot know** (HMD-435). A cost bar with unpriced requests says **No list price** or **At least**, and so does its screen-reader text. A Session with no priced request no longer says what $0.00 paid for. The **Run history** strip on **Jobs** counts missed times apart from runs. **Intake** on **Hub status** reads **Unknown** while the Hub is silent. A failing job stays marked as failing after the Hub drops its latest result, instead of reading as a job that never ran.

- **A busy project's page opens faster on Today** (HMD-438). With many long Sessions running across local midnight, the page read every request since midnight, twice, to find where each Session's activity began. It now reads only the first one. At fleet scale, a project with 40 such Sessions opens in about 0.7 seconds instead of about one.

- **Every dashboard page has its own browser title, and opening one moves keyboard and screen reader focus to it** (HMD-436). Tabs, history and bookmarks read **Jobs · Heimdall** or **dev-db on server-1 · Heimdall** instead of **Heimdall** alone. After a link, a jump or Back, focus lands on the title of the page that opens. It used to stay on a link in the top or bottom bar, and to fall back to the start of the document after a link inside a page. A Service opened from **Maintenance** leads back to **Maintenance**. On a Service page, a screen reader no longer calls the link to its System the current page.

- **Harnesses that run at once are both visible in Trends and Activity** (HMD-443). Each Harness has its own row under a System's CPU line, in the same place on every lane, and the legend shows which row is whose. The bars used to share one strip, so a later Session could hide another Harness and make it look finished.

- **Heimdall runs on Loom 0.23** (HMD-447, HMD-448). The Hub, Collector, and dashboard read the same configuration files, take the same commands, and print the same help pages as on Loom 0.21. The error for an option typed before its command's name no longer suggests `service status`, which takes `--host`, `--port`, `--hub`, or `--state-dir` only as a hidden option. The exit code is still 2.

## v0.19.0 - 2026-12-23

### Breaking Changes

- **Change Condition limits while the Hub runs** (HMD-382). The Hub now keeps Condition limits in its database. A change applies without a restart, and a restart never undoes it. Use the new `heimdall-hub settings set`, the operator API, or the MCP tool `change_condition_limits`. A client needs the new grant `condition_limits`. Several limits can change in one step. If one System's own limit conflicts, nothing changes and the refusal names that System.
- **See who set each Condition limit, and whether the Hub uses it** (HMD-382). **Hub settings**, the `hub_settings` MCP tool, and `heimdall-hub settings show` give each stored limit's origin. They say when a stored change is still pending and why.
- **`[conditions]` in `hub.toml` is read only once** (HMD-382). The first start after this upgrade imports it, so every limit stays as it was. Later edits to the section have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.

### Migration

**Affected surface.** The `[conditions]` section of `hub.toml`, and any provisioner or script that edits it to change a limit.

**Why.** A limit changed in the running Hub must survive a restart, so an older file cannot overwrite it.

**Before and after.** Before, you edited `hub.toml` and restarted the Hub.

```toml
[conditions.disk]
alert = 92
```

Now you store the limit, and the running Hub uses it within seconds.

```sh
heimdall-hub settings set disk.alert 92
```

**Steps.**

1. Upgrade the Hub and start it with your current `hub.toml`. It imports the section.
2. Remove `[conditions]` from `hub.toml` when convenient. An unchanged section does no harm.
3. Change limits with `heimdall-hub settings set` from now on. A provisioner can call the [Condition limits endpoint](docs/reference/http.md#condition-limits-endpoint) with a client that has the `condition_limits` grant.
4. Before you return to an older Hub, replace `[conditions]`, `[delivery]`, and `[prices]` with the output of `heimdall-hub settings export`, and add what the output says it left out, such as the topic and token. An older Hub reads only the file. See [Run an older Hub again](docs/reference/configuration.md#run-an-older-hub-again).

**Validation.** Run `heimdall-hub settings show`. It lists your limits as imported and says that the Hub that started last recorded that it uses the stored version.

- **Set up and change alert delivery while the Hub runs** (HMD-385). The ntfy server, topic, access token, and dashboard address are now stored settings. Change them on **Hub settings**, with the new `heimdall-hub delivery set`, through the operator API, or with the MCP tool `change_delivery_settings`. A client needs the new grant `delivery_settings`. Delivery turns on, off, or to a new server without a restart. See [Send alerts through ntfy](docs/hub/alerts.md).
- **The topic and access token go in and never come out** (HMD-385). The Hub stores them encrypted, with a key in a file on its own System. Every read says only whether each is set. If you change the server, you must enter both again, so neither reaches a server it was not entered for.
- **Turn delivery off and keep the channel** (HMD-385). Turning it on again needs no typing.
- **Let a provisioner manage the delivery channel** (HMD-385). A configuration document can set the server, topic, and token under one lock, and leave the dashboard address and Condition limits to you. It can take a secret from a file on the Hub's System instead of holding it. A document that covers limits and delivery now applies whole or not at all.
- **`[delivery]` in `hub.toml` is read only once** (HMD-385). The first start after this upgrade imports it, so alerts keep going to the same topic. Later edits to the section have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.
- **`heimdall-hub delivery test` uses the stored settings** (HMD-385). It says which version it used, and it needs the database.

### Migration

**Affected surface.** The `[delivery]` section of `hub.toml`, any provisioner or script that edits it, and the Hub account's state directory.

**Why.** A channel changed in the running Hub must survive a restart, so an older file cannot overwrite it. A copy of the database must not reveal the topic or the token.

**Before and after.** Before, you edited `hub.toml` and restarted the Hub.

```toml
[delivery]
url = "https://ntfy.example"
topic = "replace-with-your-topic"
token = "replace-with-your-token"
dashboard = "https://dashboard.example"
```

Now you store the change, and the running Hub uses it within seconds. This command asks for the token without showing it.

```sh
heimdall-hub delivery set --token-from -
```

**Steps.**

1. If `url` in `[delivery]` has a query, such as `?auth=`, remove it and put the credential in `token`. The Hub refuses to import a query.
2. Upgrade the Hub and start it with your current `hub.toml`. It imports the section and creates `~/.local/state/heimdall/hub-secrets.key`.
3. Keep that key file with the Hub's state. If you restore the database without it, enter the topic and token again.
4. Run `heimdall-hub delivery test` as the account that runs the Hub.
5. Remove `[delivery]` from `hub.toml`. **The topic and token stay in that file as plain text until you do.** Keep them elsewhere if you may return to an older Hub, which delivers only by the file. An older Hub does not start if the file has `[delivery_secrets]`, so remove that section before you [run an older Hub again](docs/reference/configuration.md#run-an-older-hub-again).
6. Change delivery with `heimdall-hub delivery set` from now on. A provisioner can use a [configuration document](docs/integrations/provision.md#manage-the-delivery-channel).

**Validation.** Run `heimdall-hub settings show`. Under **Delivery**, it lists the server, says that the topic is set, and says that the Hub that started last recorded that it uses the stored version.

- **Change model prices while the Hub runs** (HMD-386). The price source and each dated override are now stored settings. Change them on **Hub settings**, with the new `heimdall-hub prices source` and `heimdall-hub prices override`, through the operator API, or with the MCP tool `change_prices`. A client needs the new grant `prices`. See [Correct a model price](docs/sessions/prices.md).
- **See which price applies on each day** (HMD-386). Each model on **Hub settings › Prices** shows its history by day, prompt tier, and source, and a new override is drawn on it before you apply it. A model that no source prices says so. Agents read the same with `model_prices`.
- **Know when costs have caught up** (HMD-386). A price change is active within seconds, once the running Hub loads it. The page and `model_prices` count apart from that how many Sessions’ stored totals are still being recalculated.
- **Follow a new price list without waiting a day** (HMD-386). The Hub fetches within seconds of a price change, such as another list or a removed override. Turning fetching off keeps the prices it has. **Last fetch** is now when a list was last applied, and it survives a restart.
- **Let a provisioner set or lock prices** (HMD-386). A configuration document takes a price source and overrides. An operator’s edit or removal of an initial override stays when the document is applied again.
- **`[prices]` in `hub.toml` and the overrides file are read only once** (HMD-386). The first start after this upgrade imports them with their flags and variables, so every estimate keeps its price. Until that start, a command that changes prices is refused. Later edits have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.
- **`heimdall-hub prices update` uses the stored settings** (HMD-386). It ignores a changed `--price-source` or `--price-overrides` and says so.

### Migration

**Affected surface.** `[prices] source` and `[prices] overrides` in `hub.toml`, the JSON file that `overrides` names, `--price-source`, `--price-overrides`, `HEIMDALL_PRICE_SOURCE`, `HEIMDALL_PRICE_OVERRIDES`, and any provisioner or script that edits them.

**Why.** A price changed in the running Hub must survive a restart, so an older file cannot overwrite it.

**Before and after.** Before, you edited the JSON file and ran `heimdall-hub prices update`, or edited `hub.toml` and restarted the Hub. Now you store the change, and the running Hub uses it within seconds.

```sh
heimdall-hub prices override example-model --from 2026-10-01 --input 2 --output 10 --context-window 200000
heimdall-hub prices source off
```

**Steps.**

1. Check that the Hub can read the overrides file. If the file is missing or not valid, the first start after the upgrade stops and names it.
2. Upgrade the Hub and start it with your current `hub.toml`, flags, and variables. It imports the price source and every override.
3. Run `heimdall-hub settings show`. Under **Prices**, it lists each imported setting.
4. Remove `[prices]`, the flags, and the variables. Keep the file only if you may return to an older Hub. `heimdall-hub settings export --overrides` prints a current one.
5. Change prices on **Hub settings** or with `heimdall-hub prices` from now on. A provisioner can use a [configuration document](docs/integrations/provision.md#manage-prices).

**Validation.** On **Hub settings › Prices**, the price source and the overrides read **Imported**, and the models show the prices you expect.

### Features

- **The Hub records archive growth and refresh pressure** (HMD-341). It keeps individual refresh passes for 14 days and daily summaries for a year. These aggregate measurements survive transcript deletion and System purge until they expire.

- **The Hub records nightly scale levels** (HMD-342). A Session with 10,000 requests reaches warning and one with 30,000 reaches alert. Missing samples preserve the last known level. These levels have no effect on System health or push delivery.

- **Doctor shows Hub capacity and its history** (HMD-343). Open Doctor from More or the desktop footer to see nightly measurements, warning and alert limits, and when levels changed. Missed checks leave gaps and preserve the last known level.

- **The Collector can archive Antigravity CLI Sessions** (HMD-360). Add `harness = "antigravity"` under `[[sessions.sources]]` to see them on the dashboard with their originating System. For a separate profile, set `dir` to the directory containing `brain/`.

- **Agents can read Hub capacity statistics over HTTP** (HMD-344). `GET /api/v1/statistics` on the dashboard returns each statistic's latest reading and level, `/api/v1/statistics/daily` returns the stored daily history a page at a time, and `/api/v1/statistics/passes` returns the refresh passes the Hub keeps for 14 days. The answers hold aggregates only.

- **Agents can ask the dashboard which Systems need attention** (HMD-370). The dashboard serves an MCP server at `/mcp`, where the read-only tool `fleet_health` lists paired Systems, each with its status, its Last seen, and its open Conditions with the level and reason the Hub set and how fresh the evidence is. Reading needs no token and has the same trust as the pages. `docs/integrations/agents.md` shows how to connect Claude Code, and `docs/reference/http.md` lists tool inputs and limits.

- **The dashboard can show Daylight from its first frame** (HMD-398). A browser that stores `light`, `dark`, or `system` under `heimdall:appearance` gets that theme before the page paints, with no flash on load or reload. Under `system`, the page follows the device’s light or dark setting. The installed app’s title bar now matches the plum header. `docs/reference/dashboard.md` describes the stored values.

- **Services filters are easier to adjust in Daylight and Dusk** (HMD-399). Choose filters and press **Show** to apply them. **Cancel** or Escape discards the draft. Remove individual filters above the list, or use **Clear all** when two or more are active. Each Service row now shows **View checks** beside its status, and long System names and versions wrap on phones. Range, breakdown and Session Trace choices share a compact design with 44 px tap targets.
- **The phone tab bar matches Daylight** (HMD-399). In Daylight, the bottom navigation now uses the page's warm white surface under a fine rule, and the current tab is bolder with a heavier icon. Dusk keeps the plum bar.

- **Agents can investigate one System through MCP** (HMD-371). Use `system_vitals` to find peaks and gaps, `system_services` to check whether a Service is up after a restart, and `system_jobs` to check run outcomes and missed times. The [agent guide](docs/integrations/agents.md#investigate-one-system) explains how to narrow a result and recognize missing evidence.

- **Agents can check Hub statistics and Session costs over MCP** (HMD-372). Ask for Doctor’s latest readings, gaps in daily history, or refresh passes. Estimate list-price cost by project, System, model, or Harness and see how many requests lack a price.

- **View runs opens one job and keeps its failures findable** (HMD-401). Selecting a job on **Jobs**, a job on Home, **View runs** on a System's **Records** tab, or **View runs** on a Job failing or Job overdue Condition opens that job on that System at the top of **Jobs**. It shows the job's status, its last 14 runs newest first with start, outcome, duration and exit status, and when it is next due. After a retry passes, the job reads **Recovered**, and the earlier failure stays in the list with a striped mark. An overdue job shows its deadline and its last success. A link to a job that is gone says so and offers the same job on other Systems.

- **Fleet leads the dashboard from 1024 px** (HMD-403). The landing page shows each count against its whole, then open alerts and warnings with a link to their runs, checks, or Condition, then a row per paired System with six hours of CPU, memory, disk, Services, jobs, and active projects. Agent work, **Latest runs**, and **Disk outlook** follow in their own frames, and each capped list counts what it leaves out and links to all of it. Phones and narrower windows keep the **Home** briefing.
- **Desktop navigation follows Fleet, Services, Jobs, Agents, Maintenance, and Activity** (HMD-403). **Jobs** has its own place in the top bar, and the Services and Jobs sub-tabs are gone. Below 1024 px the bottom tabs carry navigation, with **Jobs** under **More**. A `/systems` bookmark opens the landing page and keeps `?unpaired`.

- **Choose System, Light, or Dark under More** (HMD-404). The dashboard now follows the device's light or dark setting by default. **Appearance** in **More** keeps **Light** or **Dark** in this browser, and the choice applies before the first frame, on reload, and after **Update**. From 1024 px, **More** is a button with three dots at the end of the top bar. It opens **Appearance**, the running dashboard version with **Reload** or **Update**, and pages such as **Hub status** and **Doctor**. Below 1024 px the **More** tab holds the same groups under **Jobs**, **Maintenance**, and **Jump to**. A browser that blocks storage follows the device, and a choice made there lasts for the open page only.

- **Agents combines running work, spend, model comparison and Sessions** (HMD-408). While a Session runs, a strip shows it with its lifetime cost and its requests per five minutes over the last hour. Bins before the Session began stay empty. **List-price cost** opens on **Spend over time**, with the chart beside one row per project, System, model or Harness. Rows past the fifth add up in one row, so the list matches the period's total. **Compare models** puts each model's bars on one scale. A row's selection narrows only the Sessions list and stays in the address, with the view, sort and page, so Back from a Session restores them. **Cost by role** keeps the review seats behind **Review by seat**. The Sessions list keeps running Sessions first, offers **Latest start** and **Cost** at every width, and shows each Session's last request.

- **Project and Session pages keep the Agents period and selection** (HMD-409). A project opened from Agents keeps the Agents period, breakdown, selection and sort, and its **Agents** link returns to them. A Session opened from Agents or a project shows its lifetime cost and, below it, its share of that period, which matches the Agents row for a Session that crosses the period's start. Its title links back to Agents and the project on the same period. Selecting a request in **Trace** selects it in **Timeline** and **Cost** too. **Cost** marks it on the running cost, and a reload keeps it. **Timeline**, **Cost** and **Trace** use the compact view selector. A Session amount with no priced request reads **No list price**. On a phone, a project's Session shows its last request, dated when it falls on another day than the start. The Session header dates its end the same way. The Session chart and the role split share one hatch for an unknown review seat.

- **Fleet compares every System's CPU and agent Sessions over six hours** (HMD-405). **Trends** beside **Systems** keeps the same Systems, counts, and exceptions, and draws each System's CPU over its Session bars on one shared axis. Hatching marks missing Reports, and a moon marks only the sleep since a System was last heard from. A pinned moment runs across every lane, lists the Sessions running then, and links to the nearby changes in Activity. The view and pin stay in the address, so Back and a refresh keep them.
- **Home's System tiles show the same six hours of CPU as Fleet** (HMD-405). The phone tile's trace moved from 24 hours to six, so every CPU trace on the landing page covers one window.

- **A System's CPU and memory share one chart, and its Harnesses each get a lane** (HMD-406). CPU busy, with its low–high band, and memory used overlay on one 0–100% scale with each resource's own limit, and the reading beside them keeps memory in GiB. **Separate** restores a chart each. Harness processes start in a labelled lane per Harness on one scale in cores, and **Overlay** draws them together with a dash pattern per Harness. Each group keeps its own choice in the address. Dragging across the charts moves every reading, the arrow keys step a bucket, and **Inspect** names the sample time. Hatching marks missing Reports and only the time since a sleeping System was last heard from counts as sleep, on the wide page and on the phone's Vitals and Sessions tabs.

- **Activity keeps its range, filters and pin through Service and Condition pages** (HMD-407). A Condition or Service opened from Activity leads back to the same view, and a refresh or shared link keeps it. A stop opens its Service with that stop's Vitals window. Each line's time, subject and System are separate targets, and the time's accessible name includes its day. The pinned card dates an alert or sample on another day than the pin.
- **Activity lanes break where Reports are missing** (HMD-407). Hatching marks missing Reports, and only the sleep since a System was last heard from is shaded with a moon. Tick rules run across every lane, and each lane names its window.
- **Activity filters are removable and the System selector is labeled** (HMD-407). Each applied kind or System filter has its own remove button, two add **Clear all**, and a System with nothing to show keeps its zero count.
- **Condition pages show what became of their alerts** (HMD-407). **Delivery** lists the pushes and recoveries that span the occurrence, an active silence, and failed Hub delivery with a link to Hub status. The reading no longer outweighs the title, and section headings are 16 px.
- **Service availability labels the summary and the daily history separately** (HMD-407). The percentage and stop counts cover up to 90 days. The daily strip shows 30 days on a phone and 90 on wider screens.

- **The header no longer calls the fleet all clear** (HMD-410). With no alert or warning open, it says **No alerts or warnings**, so it never disagrees with Home when a Service is unknown. Home's verdict says whether the fleet is healthy.
- **Maintenance names each System and shows versions as literals** (HMD-410). Each card's System is a link, and up-to-date cards are no longer faded. Installed and available versions appear in monospace, with the available one labeled **Update**. A Service update links to its Service page. **Security update** and **Reboot pending** are neutral facts, and a failed package check says how long ago it failed.
- **A Service page shows the same evidence at every width and keeps the Services filters** (HMD-410). A phone shows the same checks, record, versions and failed upstream check as the wide side panel. **‹ Services** returns to the filters the Service was opened from.
- **Hub status states each part in words, and Doctor returns to the selected measurement** (HMD-410). Each Hub part reads **Current**, **Needs a look**, or **Unknown** beside its mark, and the phone's **‹ More** is a 44 px target. **‹ All measurements** returns focus to the measurement's row in the same range. On a phone, Hub status now marks the **More** tab.

- **A failed refresh keeps the page you are reading** (HMD-411). When the dashboard can’t reach its server, the page keeps its readings, header counts, navigation and open panels. A line above it says **Couldn’t refresh this page**, gives the time of the oldest readings on the page, and offers **Retry**, also when only the header’s counts failed to refresh. The next refresh that succeeds removes the line, and so does a page opened once the server answers again. A **Retry** from the keyboard leaves focus on the page’s title. Another System, range or item opened while the server can’t be read shows **Couldn’t load this page** rather than the previous page’s readings, and so does the landing page when the window crosses 1024 px.
- **The bridge keeper marks pages with nothing to show** (HMD-411). A new fleet shows **Welcome to Heimdall** with the pairing guide. A fleet with only unpaired history links to that history in **Activity**. While no paired System has reported, **Fleet** and **Home** show **Waiting for the first Report**, with what to check, and each paired System that has not reported shows it on its own page. Failing alert delivery stays in a line beside the drawing, with a link to **Hub status**. An unknown address shows **Page not found** with a way to the overview. A page whose first read fails shows **Couldn’t load this page** with **Try again**, troubleshooting and the error details, inside the usual navigation. A **Try again** from the keyboard leaves focus on the title of the page that replaces it.

- **See what the running Hub applied, and where each value came from** (HMD-375). **Hub settings** under **More** shows delivery, Condition limits from built-in to fleet default to each System, prices, retention and storage, timer passes, and startup values. **Startup** labels name the source: built-in, hub.toml, flag, environment, or unknown for an older Hub. Stored settings show their origin. The `hub_settings` MCP tool answers the same, but lists at most 100 Systems' own limits and counts the rest in `omitted.systems`. Neither shows a database URL, an ntfy topic or token, or a file path.

- **Collectors shows each pairing and whether its Reports arrive** (HMD-373). A new page under **More** groups Systems by what they need next: stale, awaiting their first accepted Report, reporting, likely asleep, or unpaired with history kept. It lists every Pairing code waiting by System and expiry, never the code, and shows a replacement code on the System it replaces. The Hub now records each pairing's first accepted Report, which is unknown for pairings it heard from before this release. Agents can read the same facts with the `collectors` MCP tool.

- **Collectors graphs each Collector's own CPU and resident memory** (HMD-374). Under a selected Collector's facts, **Collector process** charts its process CPU, in percent of all the System's cores, and its resident memory over the System page's ranges. Each lane shows the bucket average, the highest sample, the latest sample, and **No Reports** where none arrived, so it never reads as the whole System's Vitals. Agents can read the same measurements with the `collector_usage` MCP tool.

- **A browser can change what the Hub holds only after you approve it** (HMD-376). `heimdall-hub access approve` prints a one-use approval code, `access devices` lists the approved browsers, and `access revoke` ends one at once. All three work while the Hub and the dashboard are stopped, so losing every device never locks you out. The Hub records who made each change. Reading the dashboard still needs no login. On the dashboard, **Approve** under **More** makes a browser an approved device, and the new **Access** page approves another, renames or revokes one, and lists recent changes in plain words. See [Manage the browsers that can change Hub state](docs/hosting/approve-devices.md).
- **The dashboard forwards changes to the Hub** (HMD-376). It finds the Hub from `hub.toml`, or from the new `HEIMDALL_HUB_URL`. Set that variable if you also set `HEIMDALL_DATABASE_URL` for the dashboard, or if the Hub takes its address from a flag or a variable.

- **Each agent or provisioner can have its own token, and changes only what you grant it** (HMD-377). A new client can only read. An approved device creates it, sets its grants one by one, replaces its token, or revokes it, and each applies to the client's next change. The Hub records which client asked for a change, including one it refused. `heimdall-hub access clients` lists clients, and `access revoke-client` ends one while the Hub and the dashboard are stopped. On the dashboard, **Clients** under **More › Access** does this. See [Give an agent or provisioner its own identity](docs/integrations/clients.md).

- **Approved browsers and granted clients can silence a System's alerts** (HMD-378). In an approved browser, a System's page has **Silence alerts**, then **Change end** and **Clear silence** while the silence holds. A client you grant only `silence` can make the same changes through the operator API. A coding agent uses the new MCP tools `set_silence` and `clear_silence`, and a provisioner calls the Hub directly. A silence holds alert messages only, so Conditions and health stay as they are, and the next pass after it ends sends what is still true. `heimdall-hub silence` works as before. See [Pause delivery during maintenance](docs/hub/alerts.md#pause-delivery-during-maintenance).
- **Each silence shows who set it and when** (HMD-378). The System page says it to every browser. The Hub records every silence set or cleared, including from the command line. The `fleet_health` MCP tool gives a silence as `silence`, with its `id`, end, setter, and start. A silence from before this release has an unknown setter.

- **Approved browsers and granted clients can test alert delivery** (HMD-379). In an approved browser, the **Delivery** card of **Hub settings** has **Send test message**. A client you grant only `delivery_test` can send the same test through the operator API. A coding agent uses the new MCP tool `test_delivery`, and a provisioner calls the Hub directly. Each test sends one real, low-priority message through the channel the running Hub uses. The answer says whether ntfy accepted it, refused it, or may have received it, and what to check, without the topic or the token. An accepted message ends the delivery failure on **Hub status**, and a failed test never causes one. See [Test delivery again](docs/hub/alerts.md#test-delivery-again).
- **`heimdall-hub delivery test` leaves a change record** (HMD-379). Its result reads as before. It now records each test like the other callers, and sends nothing while another test is being sent.
- **A failed send never logs the ntfy server's full address** (HMD-379). A redirect now logs its status, and a certificate for another host name logs its error without the address, which can hold a credential.

- **Approved browsers and granted clients can issue and withdraw a Pairing code** (HMD-380). On **Collectors**, an approved browser issues a code for a new System or a replacement for a paired one, copies its command, and withdraws a code that waits. The page shows the code once and says when a Collector uses it. A client you grant only `pairing_codes` can do both too. A coding agent uses the new MCP tools `issue_pairing_code` and `withdraw_pairing_code`, and a provisioner calls the Hub directly. The Hub shows a code once and still issues every one itself. A Collector pairs as before, whatever its version. See [Pair a new System with the Hub](docs/collectors/pair.md).
- **You can withdraw one Pairing code and leave the Collector connected** (HMD-380). `heimdall-hub pair <system> --withdraw` ends the code that waits for a System, and a paired System keeps its token. A late request never ends a newer code or a working token. `heimdall-hub pair` otherwise works as before, and the Hub now records each code issued or withdrawn. The `collectors` MCP tool gives each waiting code's `id`.

- **Approved browsers and granted clients can unpair a System and keep its history** (HMD-381). On **Collectors**, an approved browser unpairs a System after it reads what changes and what stays, and then finds the System with its history on the same page. A client you grant only `unpair` can unpair one too. A coding agent uses the new MCP tool `unpair_system`. Unpairing ends the System's token, its waiting Pairing code, its silence, and its open alert deliveries at once. A late request never ends a newer pairing. The Collector keeps running until you uninstall it on the System, and only `heimdall-hub purge` deletes history. See [Retire a System](docs/hosting/maintenance.md#retire-a-system).
- **The Hub records each unpairing** (HMD-381). `heimdall-hub unpair` works as before and now leaves a change record. It waits for an alert message that is already being sent, so none about the System follows. The `collectors` MCP tool gives each pairing's `pairingId`.

- **Let a provisioner set Condition limits without overwriting your edits** (HMD-383). A provisioner applies a configuration document with `heimdall-hub settings apply FILE --manager NAME`, the operator API, or the MCP tool `apply_configuration_document`. An initial value is a starting point: once you change the limit, applying the document again leaves your value. The answer says what became of each limit and whether the running Hub uses it. A client needs the new grant `configuration_document`. See [Apply Hub settings](docs/integrations/provision.md#apply-hub-settings).
- **Lock a limit so that only its provisioner changes it** (HMD-383). A managed value is locked under the provisioner's name. The operator API, `heimdall-hub settings set`, and the MCP tools refuse to change it and name who holds it. A lock covers one limit for the fleet or for one System, so the rest stays editable. `heimdall-hub settings show` and the `hub_settings` MCP tool name each limit's manager.
- **Release a lock and keep the value** (HMD-383). Use `heimdall-hub settings release`, or the operator API from an approved browser. A provisioner releases a limit by leaving it out of its next document. If that document still manages the limit, it locks it again.

- **Change Condition limits on Hub settings** (HMD-384). An approved browser changes limits for the fleet and for single Systems, several in one step. Disk and clock offset limits are drawn on a scale with the draft beside the limit in use, so a conflict such as an 88% alert over one System's 84% warning shows before you apply it. See [Change a Condition limit](docs/dashboard/change-a-limit.md).
- **Keep your draft when the Hub refuses a change** (HMD-384). The refusal names the System and both limits and suggests values that work. If somebody else changed the limits first, it says who, when, and what they were.
- **See who set or locked each limit** (HMD-384). Each value names the device, client, or provisioner behind it. An approved browser can release a provisioner's lock in place. A stored change reads as pending until the running Hub uses it.
- **Hub settings opens one section at a time from 1024 px** (HMD-384). The navigation beside it opens the others. Existing addresses still work.

### Fixes

- **Session-archive reads look up only the rows they need** (HMD-340). The Session page's tree, the jump index's projects, the latest statistics behind Doctor and the statistics API, and the refresh pass's range expansion no longer read every Session or the whole statistics history, and finding a transcript request's generations no longer scans every generation; each now probes an existing index. At 10,000 Sessions and 10 million requests, the Session page's read drops from about 96 ms to 19 ms, and expanding 500 stale ranges from about 420 ms to 20 ms.

- **Jobs and System history load faster** (HMD-361). On a six-System benchmark with 338,532 job runs, the median Jobs read fell from 1.28 seconds to 34 ms. The dashboard looks up recent Conditions, processes and disk trends more efficiently, and the Hub reads less history when checking whether a job is overdue. Agents querying `insight.sessions` and `insight.vitals_sessions` get faster repository and process lookups.

- **The Hub drops two indexes that wider ones already cover** (HMD-362). `harness_processes_by_cwd` and `projected_requests_by_session` each lead another index on the same table, which now serves their reads. At 10,000 Sessions and 10 million requests, reads return the same results within their usual timing, and inserting requests is about a quarter faster.

- **Heimdall uses the bridge and star in browser tabs and on home screens** (HMD-363). The dashboard icons now match the artwork on dbtlr.com.

- **Agents page role split stays sub-second with large crossing Sessions** (HMD-354). While a crossing Session's stored intervals are current, its role split now classifies only the conversations that made requests in the cut five-minute edge bins (and when stale or unstored, only those in the requested window) instead of scanning every request of the Session, and whole-Session role totals probe per span instead of scanning all Sessions and role totals. On a 10,000-Session / 10M-request benchmark with linked processes and a 2.24M-request crossing Session, the 30-day Agents read dropped from 3.68 s median (3.90 s p90) to 725 ms median (757 ms p90), and Today's role split dropped from 27 ms to 3.7 ms.

- **Services shows a status word beside each mark** (HMD-397). You can distinguish a failed check, a restart and missing evidence without relying on color. Linked process labels are easier to read, and Antigravity has a distinct color from unknown Harnesses.

- **Steadier dashboard while fonts load** (HMD-316). On a 390 px phone screen, a late font could move the Activity time axis up by 128 px. The dashboard now requests Inter earlier and uses a fallback with similar text measurements.

- **Home no longer shifts when Inter loads beside an idle Session** (HMD-399). On a phone, “The latest ended … ago” now starts its own line, so a two-digit age no longer changes how the sentence wraps as the font arrives.

- **Heimdall runs on Loom 0.21** (HMD-414). The Hub, Collector, and dashboard read the same configuration files and take the same commands as on Loom 0.20. Help pages now separate an option's facts with semicolons, as in `(required; env: HEIMDALL_DATABASE_URL; config: database.url)`; the rest of their output is unchanged.

- **System detail shows an overdue job before its first run** (HMD-357). The job's Records row and its Jobs card on the System page now show the warning mark and say "No run recorded yet. Overdue.", matching Home and Jobs. Before, they showed only that no run was recorded.

- **Doctor shows incomplete coverage after a lost refresh observation** (HMD-416). If PostgreSQL is unavailable before the Hub can reserve an observation ID, the Hub remembers the gap through a restart. Keep the [Hub’s local state](docs/hosting/maintenance.md#upgrade-the-binaries) when upgrading.

- **A System tile colors its CPU trace only for a CPU Condition** (HMD-359). On Home and Systems, a failing or overdue job no longer turns the CPU trace red or orange. The trace takes a level's color only for an open High CPU Condition, and its screen-reader label names that level. The tile's mark, status line, and border still show the job.

- **Home no longer calls the fleet healthy while a Service is unknown** (HMD-358). When a Service has no confirmed up check and no alert or warning is open, Home says, for example, "No alerts or warnings, but 1 of 1 Services is unknown." The card's edge is muted instead of green, and the unknown count appears beside Services up. Beside an open alert or warning, the same count joins the supporting line. Unknown raises no Condition. A sleeping System's Services count as up only on last known passing checks that arrived within two hours of Last seen.

- **Recovered restarts no longer count as Services needing attention** (HMD-356). The Services badge counts only down Services, and a recovered Service reads Up on current checks with its restart noted beside it, no longer sorted ahead of other Services. A Service on a sleeping System reads "Last known up" when the checks it last held all passed and arrived within two hours of Last seen. On the Services page and in Home's figures alike, any other Service without current passing checks reads Unknown.

- **Keep your place when filtering the dashboard** (HMD-412). Removing filters on Services and Activity keeps keyboard focus on the remaining filters or returns it to the filter controls. On phones, focused controls scroll above the tab bar. Screen readers announce the day and time of each Activity marker.

- **Forgetting one job no longer hides another job's missed times** (HMD-417). The **Jobs** page and the `system_jobs` MCP tool keep the history of a System's other jobs while the Hub's run history holds any run from that System.

- **Refresh pass windows are exact** (HMD-419). `GET /api/v1/statistics/passes` and `hub_refresh_passes` honor fractional digits in `from` and `to`, so a window never returns a pass that finished just before `from`. `skippedOrdinals` counts only ordinals that no stored pass has, so a pass that finished outside the window, as can happen after a clock step, is not counted as lost.

- **The Hub stops promptly while it applies migrations** (HMD-418). Stopping or restarting the Hub during a migration now asks PostgreSQL to cancel it. Before, the Hub used its whole 10-second shutdown and left the migration running, so the next start waited for its lock. A cancelled migration leaves no partial change, and the next start applies it. If the database does not answer within 3 seconds, the Hub exits anyway and the migration can keep running.

- **The import of a dashboard address leaves out the ntfy topic** (HMD-427). If `dashboard` under `[delivery]` in `hub.toml` holds the topic in its path, the one-time import leaves the topic out and says so. It misses a topic beside an encoded slash (`%2F`), so correct that address in `hub.toml` before you upgrade. Check that the address in alert messages still opens the dashboard.

- **Agents stays fast after a price change** (HMD-428). Only Sessions that used a changed model and were active on or after the first day a changed price applies are recalculated, whether you change a price or the daily fetch does. Until a Session is recalculated, pages show its stored costs at the earlier price instead of pricing its requests again. Before, every price change slowed Agents until every Session was recalculated.

- **Pricing takes the same time however many prices the Hub has** (HMD-429). With about 200 overrides or fetched prices, recalculating a Session took up to nine times longer.

## v0.18.0 - 2026-11-26

### Features

- **Session insight reads each conversation's session tag** (HMD-302). `insight.sessions` and `insight.subagents` gain `role`, `seat`, `launching_session_id`, and `role_source`. The parsers read them from the `session-tag:` line in a Session's or subagent's opening messages, or from T3 Code's sub-agent preamble when there is no tag. A Codex subagent has none of its own. Both parsers' versions move forward, so the Hub rebuilds Session insight once and fills these columns for every transcript it already holds.

- **Session insight links each Session to the Session that launched it** (HMD-303). `insight.session_parents` resolves a Session's `launching_session_id` to the one held Session with that id, on any Harness, System, or source, or to the Session of a Codex subagent whose thread it names, and keeps the raw id with a `parent_state` when it cannot. The functions `insight.session_tree` and `insight.session_tree_total` read one Session's tree: the tree function lists every Session under it with each one's parent and depth, and the total function sums their stored totals, with no list-price cost while a member's totals are missing or a request is unpriced. A read is indexed lookups over the tree's members, their Codex subagents, and the Sessions that name them, never a scan of every Session held. A parent that arrives later resolves with no reparse.

- **Session insight splits list-price cost by role and review seat** (HMD-304). `insight.sessions` and `insight.subagents` gain `effective_role`, `effective_seat`, and `role_class`. A conversation's effective role is its own role, else the role of the nearest parent subagent that has one, else the role of the Session's main conversation. Only a review carries an effective seat. `role_class` is `review` for an effective role of `review`, `delegated` for any other role, and, when there is no effective role, `main` for a main conversation and `delegated` for a subagent. The new view `insight.session_role_totals` holds each Session's request counts and list-price cost per role class and review seat, with the priced subtotal and a count of unpriced requests when some have no price. The Hub stores the split and refreshes it with the Session's other stored totals, so it can lag a change by the same 15 seconds.

- **The Agents page splits its period's cost by role** (HMD-306). A Cost by role card shows the period's list-price cost as main, review by seat, and delegated work, with one strip and a column per class. Its classes sum to the period's total, and a Session that crosses the period's edge counts only its requests inside the period. The card also counts the T3-delegated Sessions that had no session tag and took their role from T3's preamble.

- **A project page splits its cost by role** (HMD-307). Under the figure tiles, the Cost by role card from the Agents page shows the project's list-price cost for the page's period as main, review by seat, and delegated work. It counts the same Sessions and requests as the page's cost figure, so its classes sum to that figure.

- **The Session page shows who launched a Session and what it launched** (HMD-305). A Session with a role carries it as a pill beside its title. A card under the totals links the launching Session, or shows its raw id while the Hub holds no single Session with it, and outlines every Session it launched, directly or through others, with each one's cost and the tree total: a list-price total, a lower bound while a request is unpriced, or a priced subtotal while a member is not totaled yet. The Cost tab's running cost splits subagents by effective role: review by seat, and delegated.

### Fixes

- **The Hub no longer mirrors a run stamped past its clock** (HMD-310). A job whose latest run, or latest success, starts or finishes more than 5 minutes after the Hub's clock when the Report arrives now counts as unreadable, and the Hub keeps the latest runs it held for the job, so the dashboard shows its last readable run instead of a job that never ran. The same holds for every job a runs section counts unreadable. Its Conditions are not judged on that run and keep their state until a Report carries runs within the tolerance.

- **An overlapping price fetch no longer applies an older list over a newer one** (HMD-308). When a `serve` pass and `heimdall-hub prices update` overlapped, the fetch that started first could apply last and keep its older prices for up to a day. The Hub now numbers each fetch from a database sequence before it requests the list and skips a fetch that started before the last applied one, so a clock that steps cannot reorder them.

- **A bad `[conditions]` value stops the Hub with one sentence** (HMD-311). The error names the setting, such as `conditions.disk.noet: not a setting`, as `[delivery]` errors already do, instead of a JSON issue list.

- **Activity dates a line's alert and recovery times against its day heading** (HMD-313). When changes merge into one line, a time on a later day than the line's heading, such as an alert pushed just after midnight, now names its day.

- **Agents and Home count a Session as running only when the sessions table marks it running** (HMD-314). Running, the sessions table, the totals, the cost chart, and Home's latest request all read requests up to 5 minutes past the dashboard's clock. A Collector whose clock runs far ahead no longer keeps a Session running, Running no longer counts a Session the table leaves unmarked, and the chart still sums to the total.

- **The Pending update page reads its packages and their labels in one statement** (HMD-317). A Report landing mid-read can no longer let one pass's package census label another pass's packages.

- **Activity's time axis no longer pushes the page down on a very narrow phone when Systems are unpaired** (HMD-315). The room held for the axis while the page loads counted the "Unpaired, history kept" divider as one line, so on a screen narrow enough for the divider to wrap onto two lines, the page grew by about 19 px when the axis replaced it. The held room now shows the divider itself, which wraps as the axis's does at any width.

- **The Agents overview reads in under a second at production scale across all three ranges** (HMD-324). The Hub now stores each Session's first and last request, readable as `insight.session_spans`, and its cost in five-minute intervals per model, so a Session crossing a chart bar's or the period's edge prices only the requests in the partial intervals at that edge, and all its requests while it awaits a refresh.

- **The project page reads in under a second at production scale** (HMD-325). The Hub now stores each Session's bursts, its requests joined while each follows the last by at most 5 minutes, readable as `insight.session_bursts`, and its tool calls counted by tool, and adds `insight.request_agents`, each request's conversation and time without its price; the page draws its lanes, active time, subagent count, and tools from them, so lanes, active time, the subagent count, and which Sessions' branches and tools it lists trail new requests until the next refresh. The 30-day page reads on a second connection in the same snapshot, and takes about 1.25 s median on one when another 30-day read already holds that connection.

- **A Service that refuses its config file stays stopped on Linux instead of restarting every 10 seconds** (HMD-312). The systemd unit no longer restarts the binary after exit code 2, Loom's refusal of the config file or invocation, so the refusal is logged once instead of growing the log past its rotation limit in about six days. Run `service install` once after updating to rewrite the unit, then `service restart` after fixing the file. Other failures still restart, and macOS's launchd agent still retries every exit.

- **A conversation's role class is defined once, in `insight.conversation_roles`** (HMD-323). The view classes each conversation of a Session, including a subagent the Hub holds no row for, which takes the main conversation's effective role read as a subagent's. The Session totals, the Agents page's split, and the Session page's running cost read it instead of each carrying a copy of the rule.

- **The Agents page reads its 30-day overview in about 0.6 s on one connection** (HMD-327). The Hub's stored five-minute intervals now also hold each model's split by conversation class and seat, so the Cost by role card reads a Session crossing the period's start from stored prices, and the cost chart takes a Session wholly inside a bar from the model totals its row already read and reads a Session crossing bars once for all of them. What was usually spent by now prices, in the interval each earlier day's cutoff cuts, only the requests up to the cutoff. At 10,000 Sessions the 30-day read drops from about 0.85 s to 0.52 s median, and 0.92 s to 0.57 s p90, on one connection, and the page no longer borrows a second connection.

- **The project page reads in under a second on one connection** (HMD-328). The Hub now gives each Session one integer key, which every stored row of it carries and which a purge or a transcript delete that leaves the Session no generation removes, and stores with each Session's totals how many subagents have bursts of their own and the bounds of those bursts and of its tool calls. The page picks its Sessions and reads its history and branches in one statement, then matches the stored bursts and tool counts by that key. Its 30-day read for a project with 9,000 Sessions in the period (the heavy scenario) takes about 0.63 to 0.70 s p90 on one connection, against about 0.81 s p90 for the previous default read, which borrowed a second connection, and about 1.1 to 1.3 s on one connection. It no longer borrows a second connection. On 10,000 Sessions with 10 million requests, migrations 57 to 59 take about 2 to 4 minutes, most of it filling the stored intervals' class split (HMD-327). With migrations 53 to 56 (HMD-324, HMD-325, about 3.5 minutes), the upgrade from v0.17.0 takes about 6 to 8 minutes, and the Hub serves nothing until it finishes. On a restored copy of a production database with about 4,800 Sessions and 560,000 requests, migrations 49 to 59 took about 98 seconds on an Apple M4 host; expect about 2 minutes or more on a slower database server.

## v0.17.0 - 2026-11-23

### Breaking Changes

- **A mistyped configuration key stops the binary** (HMD-298). A key that `hub.toml`, `collector.toml`, or `dashboard.toml` does not declare, a value its schema rejects, or a file that is not valid TOML now stops the Hub, Collector, or dashboard with exit code 2 and a message that names the key or the line, in every command, instead of running on the default or, for an unparseable file, with a warning and no file. A value only an option refuses, such as `port = "eighty"`, stops every command that takes that option. A Service whose file holds one does not start until the file is corrected, and `service status` exits 2 instead of 0, so Fleet stops on that System with the key named.

### Migration

**Affected surface.** A `hub.toml`, `collector.toml`, or `dashboard.toml` that holds a key the binary does not declare, such as a misspelling or a key from an older release, a value of the wrong type or one an option refuses, or a file that is not valid TOML. A binary also exits 2 on a key a newer Heimdall adds, so a provisioner must not render a new key before the binary that declares it is installed.

**Why.** A mistyped setting used to be dropped silently, so the binary ran on a default the operator never chose.

**Before and after.**

```text
heimdall-collector service status    # before: exit 0, state_dir ignored
heimdall-collector: Unknown key state_dir in .config/heimdall/collector.toml. Check its spelling, or remove it.
                                     # after: exit 2
```

**Steps.**

1. After updating, run `service status` for each binary on each System, from the home directory, where each Service runs. Run from a project, the lookup can find a `.config/heimdall/` file there first and check that file instead.
2. Where it exits 2, correct or remove the key it names, or fix the TOML at the line it names, in the provisioner's template when a provisioner renders the file, then render the file onto the System.
3. Restart each Service, whether or not its file changed: the install scripts replace a binary without restarting its Service, so the old binary keeps running until then.

**Validation.** `service status` exits 0 for each binary, and each Service starts. `status` checks the file's keys and the settings it reads itself, but not what only `serve` or `run` checks: a key or value inside the Hub's `[conditions]` or `[delivery]` section or the Collector's `[sessions]` or `[updates]` section, or a value such as `[prices] source`. A Service that does not start names its reason in its log.

### Features

- **`-v` names the configuration file the binary read** (HMD-297). At `-v`, each start now writes `› Read configuration from <file>.` to the Service log, so the log shows which `hub.toml`, `collector.toml`, or `dashboard.toml` a Service used.
- **Heimdall runs on Loom 0.20** (HMD-297). The binaries read the same TOML and JSON files as before. A run that reads a YAML file named by `--config` now fails with code 2, where 0.18 read it. Words after a bare `--` now fill a command's arguments, so `heimdall-collector forget application -- demo` forgets `demo`; they used to be dropped, and a word with no argument left to fill now fails with code 2.

### Fixes

- **Activity lines say what each change was when it happened** (HMD-295). An earlier change to a Condition that is still open no longer reads as open, so a note raised before the Condition rose to alert stops looking like an open note; only the Condition's latest change carries the open marker. A line that merges several changes now shows, and sorts by, the time of the change its sentence leads with, instead of the newest change it holds.

- **The Hub drops a job run that finishes more than 5 minutes past its clock** (HMD-291). A run whose `finished` time was far in the future, such as year 9999, used to be stored in the run history as sent, with a vast duration. The Hub now drops it from the run history on arrival, as it already did a run that starts that far ahead. The latest run Jobs shows for a job is not bounded yet.

- **The Agents page counts a Session that ran up to midnight as running** (HMD-290). In the 5 minutes after local midnight, a Session whose last request came just before midnight was missing from Running on the Today range, because it belonged to yesterday's period. Running now reads Sessions by their last request, as Home does, so it no longer depends on the range.

- **An alert's recovery on a later day now names the day** (HMD-292). An Activity line for an alert pushed late in the evening and recovered after midnight read "recovery at 00:10", as if it were the same day. The recovery now carries its weekday, as in "recovery at Fri 00:10", and its date too when it is a week or more later, as in "recovery at Thu 19 Nov 23:55". This holds for the alert's own line and for an alert merged into another change's line; a recovery on the alert's own day still shows only the time.

- **Activity's time axis no longer pushes the page down when it appears on a phone** (HMD-294). The room held for the axis while the page loads counted the legend as one line, so on a phone, where the legend wraps onto several, the page grew by about 68 px when the axis replaced it. The held room now ends in the legend itself, which wraps as the axis's does at any width.

- **The Pending update page names packages as Maintenance does** (HMD-293). Before, a package row on a Condition page showed the manager's full identity, so an APT package on the System's own architecture read `libfoo:amd64` and a Homebrew formula read `formula:git`. Now the row shows the short name, `libfoo` or `git`, with the full identity as its tooltip and a `cask` mark on casks, as Maintenance does.

- **A System or Service purge no longer stalls on a large history of Conditions and Harness processes** (HMD-296). When PostgreSQL's statistics counted almost none of those rows, as an `ANALYZE` during a bulk insert leaves them, the purge's history deletes could run for minutes or hit the statement timeout and delete nothing. A System purge now refreshes the statistics on its Conditions and Harness processes, and a Service purge on its Conditions, before it deletes from them.

## v0.16.0 - 2026-11-20

### Features

- **The Hub keeps list prices current from LiteLLM's public price list** (HMD-287). `serve` fetches the list as it starts and about once a day, so a new model is priced, its earlier requests included, without a release, and a price change applies from the day it is found without repricing earlier days. `heimdall-hub prices update` loads the bundled and configured prices and fetches the list on demand, and `[prices] source` names another list or turns fetching `off`. The Hub status page counts the fetched models and warns when the fetch keeps failing.
- **An override now wins in its tier over later bundled prices** (HMD-287). A configured price lasts until it is removed from the overrides file, even when a later release bundles a newer price for its tier.

### Fixes

- **Maintenance no longer flags a package manager a System does not have** (HMD-284). An apt-only System lists APT alone and can read up to date, instead of saying its Homebrew check failed because the executable is missing. The Collector leaves out a default Homebrew prefix that has no Homebrew, and APT on a Linux that is not Debian-family; a prefix named in `homebrewPrefixes` is still expected, and a missing executable there still reads as a failed check. The Hub retires a package source a Collector stops reporting, with its pending packages and its Pending update Condition, whatever its level, so a removed Homebrew installation no longer keeps its System from reading up to date. Removing a prefix from `homebrewPrefixes` now retires it the same way, where before its pending packages stayed. A Service whose `apt:` or `brew:` package source is retired goes back to its recorded version.

## v0.15.0 - 2026-11-16

### Features

- **A page that takes a while to load shows that it is loading** (HMD-282). After a link, the jump box, back or forward, or a range picker, a thin line runs along the top edge and the page you are leaving dims until the next one arrives. A page ready within 150 ms changes as before, and the background refresh shows nothing.

## v0.14.0 - 2026-11-16

### Features

- **Home on a desktop lays its cards in full-width bands** (HMD-278). From 1024 px each card spreads sideways before it grows taller: Needs attention is one line when nothing is open and the line fits, or columns when something is, the Agents card lists every running Session in a grid beside the cost, and the three cards at the bottom match in height. A phone is unchanged.

- **The dashboard notices a new version and updates itself** (HMD-279). A dashboard kept on a phone's home screen, or left open in a tab, now asks the dashboard server which build it runs. Coming back to it after a new build shipped reloads it at once; a new build that lands while it is in use shows a "New version ready · Reload" pill instead. More gains a Dashboard version row with the running and ready versions and an Update or Reload button, since a home-screen app has no reload of its own. A web app manifest names the app and its icon for the home screen, and pages are now served no-cache and failed answers no-store.

### Fixes

- **A large `heimdall-hub transcripts delete` or `purge <system> --transcripts` no longer stalls on stale statistics** (HMD-209). Statistics that counted almost none of a table's rows, as an ANALYZE during a bulk upload leaves them, made the planner pair every row of one table with every row of another. 140,000 generations took 40 seconds to lose their chunks, and a purge of 30,000 generations took 85 seconds. Around 500,000 generations, a delete would pass its 10-minute statement timeout and remove nothing. The delete and the purge now run ANALYZE inside their own transaction on the transcript and Session insight tables their joins read, so a delete of 250,000 generations takes under a minute whatever the statistics said before. Resetting the progress of Sessions that keep another generation also slowed down on accurate statistics: past two minutes for 200,000 Sessions. It now joins them instead. Refreshing statistics costs about a second on each delete, even one of a single generation.

## v0.13.1 - 2026-11-15

### Fixes

- **A project page loads for a project with real history** (HMD-276). The page's activity lanes, tools, branches, and subagents asked whether each Session had a request in the range in a form that priced every request in the archive first. On a few hundred thousand requests that ran past the dashboard's 30-second statement timeout, and the page failed with `canceling statement due to statement timeout`. Each Session and subagent now looks for its first request in the range by its own index.

## v0.13.0 - 2026-11-15

### Features

- **The load chart shows the System's current core count** (HMD-236). Collectors report the operating system's logical CPU count, and the System overview's 1-minute load chart names it in its note and draws a labelled dashed line at it; Systems without a count keep their existing chart. Upgrade the Hub before the dashboard, since a dashboard upgraded first fails every System page until migration 45 adds the column it selects; Collectors can be upgraded in any order.

- **A High memory Condition names the processes holding the memory** (HMD-223). When the Hub raises or re-raises a High memory Condition, including one recorded from delayed Reports, its reason, shown on Activity and wherever the Condition's reason appears, now ends with the largest processes, such as `largest: postgres 3.1 GiB, node 1.2 GiB`, when a recent sample carried them.

- **Each project has a page** (HMD-271). Open a project from the Agents breakdown, a Session's title, or the jump box to see its cost per day, active time, Sessions and subagents, Systems, models, tools and skills, branches, Harness process CPU and peak memory, and its newest Sessions, with a link to all of them on Agents. Active time counts the 5 minutes after each request, once however many Sessions overlap, so it never exceeds the range. Projects use repository folder names, so two repositories with the same folder name share a page.

- **The System page reaches back 30 days and a year** (HMD-270). The range picker adds 30 d and 1 y, read from the Hub's 5-minute rollups re-binned in SQL into local days or 3 hours of the local clock in the viewer's time zone, so a year-long page draws a few hundred points per chart and its days are the days Home and the Agents page count. CPU, memory, and load draw each bucket's average inside its low–high band; load is the 1-minute load alone, since the rollups keep no 5- or 15-minute load. Agent Sessions show as list-price cost per day, priced by the Agents chart's own read, Harness process CPU reads the process rollups with the 8 busiest drawn by name, and Conditions and changes fold to one row per kind, with changes counted per day or week and a ring at each reboot. A pin inspects its bucket instead of the nearest raw sample, a 3-hour bucket naming its day's cost too, and a bucket older than 14 days says its top processes and memory holders are not kept that long. Service stops are pruned after 90 days, so restarts older than that are absent from the change marks.
- **An Activity pin older than 7 days opens a System page that shows it** (HMD-267). The pinned card's link to the System page now opens 30 d or 1 y for an older moment, where it used to open 7 d, which left it out.

- **Hub health behind the version number** (HMD-272). The desktop footer, which now shows the dashboard and Hub versions, and the phone's More page link to a Hub checklist: listening, database, intake, Session insight, stored Session totals, Conditions, alert delivery, upstream checks, prices, and retention, then Systems and Collectors, Session insight, and storage. The Hub records when each timer pass last started, finished, and succeeded, so the page tells a pass that is running, running too long, failing, or late from one that is current, and, once the Hub has recorded nothing for 90 seconds (no listening heartbeat and no pass record), says once that it may be stopped or stuck. Upgrade the Hub before the dashboard to populate the new status table; a newer dashboard with an older Hub shows unknown runtime fields and keeps the rest of the page available.

### Fixes

- **Disk forecasts follow the current volume** (HMD-274). The System page and the Low disk Condition page now share one growth fit, which starts afresh only when a mount's total size changes by more than 1%, so a replaced volume no longer reads as sudden growth. Both pages name the span the fit covers, say why there is no forecast after a recent size change or for a zero-size mount, and date a quiet System's rate and countdown from its newest reading. A write of more than 1% elsewhere on a ZFS pool changes a dataset's reported size, so that dataset's forecast is blank for a day afterwards.

## v0.12.1 - 2026-11-15

### Fixes

- **Home and a System's page word a stop as Activity does** (HMD-264, HMD-258). A finished stop reads "stopped for 4 min", and several read "stopped 3 times", instead of "restarted". On Activity, an alert merged into a line says when its recovery went out, next to that alert.

- **A job that was removed and recorded again no longer shows missed runs for the time it was gone** (HMD-259). The Jobs page counts its missed runs from when it was recorded again, once the Hub has seen it removed.

- **Maintenance and Home count packages correctly** (HMD-253, HMD-260, HMD-263). A package pending in two Homebrew installations now lists once for each, naming its installation. A System with no installed-package census no longer hides a foreign architecture's suffix. Home no longer counts a Service's own package as a package as well as a Service update: its Service updates row marks such an update as security when its package is one, and a System left with no other package drops out of the package count. A Service's package is now matched only from its own package manager, so an `apt:` Service never claims a Homebrew formula.

- **Chart fixes** (HMD-254, HMD-255, HMD-261, HMD-262). A Condition's Vitals shading now takes the Condition's level color. A Service's availability strip shows the days before the Hub had any evidence of the Service (its record, a version, a stop, or a Service down) as not seen yet, and its percentage and counts cover only the time since, up to 90 days. Limit-line labels clear the scale numbers exactly. Before the time zone is known, the Activity page holds the room of its lanes, divider, time axis, and the legend's first line, so it shifts only when the legend wraps; its change marks get 24 px tap targets.

- **One bad job run no longer costs the whole Report** (HMD-257, HMD-256). The Hub drops a job run with a broken field, or one that repeats the job and start time of an earlier run in the same Report, logs a warning, and stores the rest of the Report. Before, the Hub refused the whole Report, so that Report's records, latest runs, and checks were lost until the next hourly resend, and the same held job runs were refused again each hour. The Hub also now drops a job run that starts more than 5 minutes ahead of its clock, so a System whose clock runs that far ahead loses those runs from its run history. A dropped run shows only as a warning in the Hub's log.

## v0.12.0 - 2026-11-14

### Features

- **A Maintenance page lists what can wait on each System** (HMD-244). The dashboard's Maintenance item and Home's Maintenance card open `/maintenance`: a sentence counting package updates, security updates, pending reboots, and Service updates, then a card per System, the ones with the most security updates first. Each card shows the System's package managers, a pending reboot and how long it has been required, its pending packages with security updates first, their installed and available versions, and how long each has been a security update, and the Services with an update, with when the update was found and from which upstream. A Service that updates from an APT or Homebrew package is listed once, as a Service update marked security when its package is a security update, and its package is left out of the package count. A System with nothing pending is called up to date, with when it was last checked, only when every package source's latest check ran within a day and succeeded on recent package metadata; otherwise its card says why its checks cannot show it. A card that lists something pending under a check that is not current says its list may be out of date, and why, and the summary counts the Systems with no current package check.

- **A Service page shows 90 days of availability, and its stops come with the Vitals around them** (HMD-247). The page leads with one cell per calendar day in your time zone, marked up, restarted, down, or no Reports, with the availability percentage over the time the Hub knows about and the count of down periods and other stops. A Service down that began before the 90 days counts from their first day. A stop whose end the Hub never heard counts as downtime until the System's next Report, or to the end of its day when none came. Select a stop in the table to see the System's CPU, memory, and load for 30 minutes either side with the stop shaded; the selection is in the URL, so the view can be linked. A Condition page for any kind that does not chart its own reading, such as a Service down or an overdue job, now shows the same Vitals window while it was open. Each window draws at most 180 averaged points however long it runs, so a Condition open for months opens as fast as a short one, and a window of months labels its axis by date. Low disk, high CPU, high memory, and hot process keep their own charts. The stops no longer repeat in the Service history below, and the table no longer shows each stop's sent and received times.

- **Activity lists what changed across the fleet** (HMD-245). The new `/activity` page lists Conditions being raised, changing level, and clearing, Drift, Service version changes, Service stops, and alerts sent with their recovered messages, newest first under day headings. Changes on one System within 2 minutes share a line, so a Service going down, its stop, and its alert read as one. A finished stop reads as how long the Service was stopped, such as "web stopped for 4 min", with how often it restarted. Filter by kind and System, each chip counting the lines it would show, and look back 24 hours, 7 days, or 30 days. Activity replaces the Timeline page: `/timeline` redirects to it, and a System's Timeline tab is now its Activity tab, the same list for that System over 7 days. Home's Needs attention card opens its "+N more" in place, and its heading links to Activity. The Hub records when it sends each recovered message, and indexes Condition transitions, deliveries, and Service stops by time. Upgrade the Hub before the dashboard: System pages and Activity read when each recovered message went out.

- **The Hub keeps each job's run history** (HMD-242). The Collector now sends every job run it keeps, not only each job's latest, and holds a run until the Hub takes it, so runs made between Reports or during a Hub outage still arrive. The Hub stores them in a new `job_runs` table and keeps 90 days of runs, and each job's latest 14 however old. Upgrade the Hub before its Collectors: a Hub that predates the history drops the runs, and `heimdall-collector pair` sends a Collector's kept runs to the Hub again once the Collector restarts.

- **Activity opens on a shared time axis, and pins a moment that names the Sessions running and their cost** (HMD-246). Above the list, each System gets a lane on one axis over the range: its CPU busy with a dashed line at the limit the Hub stores, a bar for each stretch of an agent Session colored by Harness, and a mark for each change in the list. Drag across a lane, use the arrow keys on it, pick a mark, or pick the time of a line in the list to pin a moment. The pinned card shows the changes within 15 minutes on that System, the Sessions running then (a stretch reaching within 5 minutes of the moment, as Home counts running Sessions) with each one's list-price cost and whole length, and that System's CPU, memory, and load, with a link to its page at that sample on a range that shows it. The pin is in the URL, so the view can be linked. The axis draws about 144 CPU buckets a lane whatever the range, so the 30 day range reads no more than the 24 hour one, and joins Session stretches closer than the lane can tell apart. Unpaired Systems' lanes sit greyed below the paired ones, and the 30 day axis labels its weekly ticks by date. Activity replaces Compare: `/compare` redirects to `/activity`, on 7 d for Compare's 7 d and on 24 h otherwise, and Home's link to it now opens Activity.

- **A Jobs page lists every job across the fleet** (HMD-243). Jobs sits beside Services in the dashboard, under a Services | Jobs sub-tab, and under More on a phone; Home's Jobs card links to it. Failing jobs come first, then overdue ones, then the rest. Each job shows its schedule and scheduler, with its System's time zone when it differs from the viewer's, a strip of its last 14 runs (succeeded, failed, or a scheduled time no run followed before the next one or within the job's grace period), its latest run with when it started, how long it took, and its exit status, and when it is next due. The latest run and the job's state come from the same latest run and job Conditions as Home, and the strip adds that run when the run history does not hold it yet. A scheduled time older than the run history the Hub holds is never shown as missed. On a System whose Collector has sent no run history, a job shows its latest run and a strip marked as having no run history, not missed runs. A job that has never run shows an unknown level, not OK.

- **Maintenance shows packages by the names people know, and one unreadable package check no longer breaks Home or Maintenance** (HMD-250). Homebrew packages drop the `formula:` prefix and casks are marked "cask"; APT packages drop the architecture when it is the System's own or `all`. A card lists packages by the name it shows, and hovering a package shows its full identity. When a stored package check cannot be read, that source has no current check and its Maintenance card says why, while every other source and System still shows. A stored pending package that cannot be read stays listed with its versions unknown. On Home, an unreadable package or reboot check makes that item's evidence old, and its note says the latest check could not be read rather than that none arrived.

### Fixes

- **Chart scales stay readable** (HMD-251). A dashed limit line now starts right of a plot's scale labels instead of running through the 100 label, the Vitals window's shade lies under the scale labels instead of across them on a phone, and the Activity axis puts change marks in a strip above each lane's plot, with the System name above the lane on a phone.

## v0.11.1 - 2026-11-13

### Fixes

- **The Hub prices Claude Fable 5.2 and Claude Mythos 5.2** (HMD-239). Their requests showed no cost because the bundled price table did not list them. Both are now priced at $8 input, $40 output, $0.20 cache reads, and $10 or $16 cache writes per million tokens, with a 1M context window.

## v0.11.0 - 2026-11-12

### Features

- **A System's page opens on one overview** (HMD-231). On a wide screen, CPU busy, agent Sessions, memory used, 1-minute load, and the System's Conditions and changes share one time axis with one pinned sample, which the arrow, Home, and End keys move along the axis as a click does, and the sample's inspector, open Conditions, Services, and jobs with their next run sit in a rail beside them. The CPU and memory charts draw the limits the Hub judges the System by, and the line of events under Conditions and changes lists the latest first, with the earlier ones behind a disclosure. The memory limit is a share of the memory the System has, even under the chart's 1 GiB floor. The most recently active Sessions keep their lanes, and the System's Harness process plots, when it ran any, open from a disclosure under them. The load chart has no line at the core count yet, because no Collector reports one. Disks, installed Harnesses, and the Maintenance line sit under the charts: the disks name their sample's time when it is old, and each maintenance note links to its Condition. Records and Timeline stay as tabs beside the overview. The phone keeps its Now, Vitals, and Sessions tabs.

- **Agents charts the cost per day and picking a key filters the Sessions** (HMD-233). One stacked chart shows the cost of each local day in your time zone, or of each hour since midnight on Today, split by Project, Harness, Model, or System. The legend lists each key's total and share, with a hint that picking a key filters the Sessions; a tap on a key dims the rest and filters the Session list, and a dashed mark on today's bar shows what is usually spent by now. The 7- and 30-day charts say from what time their first bar counts. Today against usual by now, the range total, and the Sessions running now sit beside the title; on a phone, they sit in a card under it.

- **Agents lists Sessions in a sortable, paged table** (HMD-234). The table shows when each Session started, its project and branch, Harness, top model, System, duration, requests, and cost, newest first. Any column header sorts it, 25 Sessions show per page, and the sort and page are in the address so a view can be linked. Sessions with a request in the last 5 minutes stay at the top on every sort, and picking a key in the chart legend still filters the table. On a phone the Sessions are cards with a Newest, Cost, and Duration switch.

- **A System's page shows each Service's version and each disk's growth** (HMD-232). The Services list beside the overview gives every Service's installed version, or a muted "unknown" as on the Services page, and, when one is on offer, an update tag with its version; the count says how many have one. The Disks card shows each mount's use with a tick at the Hub's note, warning, and alert limits, how fast it grew per day over the 7 days up to its newest reading whatever range the page shows, and how long until it reaches the next limit or is full, in the words the Low disk Condition page uses. A mount growing under 1 MiB a day, or with under a day of readings, says there is no forecast. A full mount that still grows reads "full now", on the Condition page too, where it read "in under a day". The phone shows the same under Vitals (disks) and Records (Services).

### Fixes

- **A time a week or more ago carries its date** (HMD-231). Where the dashboard writes a past time as a weekday and clock time, one from a week or more before today now reads "Tue 3 Nov 06:04", so it no longer reads as this week.

## v0.10.2 - 2026-11-11

### Features

- **Release notes group entries as Breaking Changes, Features, and Fixes** (HMD-133). Sections written from the next release on use these groups, and a breaking change carries a migration section. Earlier sections keep Keep a Changelog's categories.

- **A file that does not parse is skipped with a warning** (HMD-206). The binary then runs with no configuration file. A bad value inside a file still stops `serve` and `run` when it is in a section Heimdall checks itself: `[delivery]`, `[conditions]`, `[sessions]`, and `[updates]`. A top-level setting with the wrong type, such as a text `sleeps`, or one its option rejects, such as an `insight_reader` that is not a role name, is dropped, and the option falls back to its default.
- **A TOML date or time value inside a section Heimdall checks now reaches its checks as text** (HMD-206), so `topic = 2026-01-01` is accepted as the topic "2026-01-01". Loom reads dates that way.

- **Heimdall runs on Loom 0.18** (HMD-206). The Hub, Collector, and dashboard find their configuration file with Loom's lookup. It reads the first `.config/heimdall/<binary>.toml` or `.json` in the working directory and each directory above it below home (up to the filesystem root when the working directory is outside home), then the same file in home, then `config.toml` or `config.json` in `$XDG_CONFIG_HOME/heimdall-<binary>`, such as `~/.config/heimdall-hub` by default. Before, only the working directory and home were tried.
- **Help pages show each option's variable and configuration key** (HMD-206), as `env:` and `config:` lines.
- **`service install --port` refuses to create `hub.toml` or `dashboard.toml` when the binary's XDG configuration file exists** (HMD-206), as it already did beside a `.json` file of the same name, because the new file would hide it.
- **`--no-config`** (HMD-206). Every binary runs without reading a configuration file when given it, so a dotfile cannot change a run.

- **`-v` names each config value a binary ignores** (HMD-207). A top-level setting with the wrong type, or one its option refuses, still falls back to the option's default, or leaves a required option such as `--database` missing, and `heimdall-hub`, `heimdall-dashboard`, and `heimdall-collector` now take `-v`, which writes one `Ignored …` line per dropped value to stderr. They also take `-q` to hide info and success messages.
- **The Services run with `-v`** (HMD-207), so each start writes every ignored config value to the Service log. Run `service install` again on each System to pick up the new arguments; until then the unit runs as before. See "A setting that has no effect" in `README.md`.

- **A High memory Condition names the processes holding the most memory** (HMD-218). The Collector now reports the five processes with the most resident memory, by executable name and PID, on at most one sample a minute, and again on its first sample after a restart. The dashboard's sample inspector and the High memory Condition page list them with each one's resident memory. Resident memory counts shared pages in every process that maps them, so the rows overlap and are not summed. An older Collector never sends the list and an older Hub drops it, so either side can update first.

- **The dashboard wears the Slate visual system** (HMD-216). Every page sets its text in Inter, bundled with the app, on three navy surface steps: the page, the bars, and cards with a soft gradient and shadow. Every CPU, memory, and Condition chart fills the area under its line and labels the top, middle, and bottom of its scale: 0, 50, and 100 on a CPU or memory percentage chart, and the range the readings and limits span on a Condition chart. A limit shows as a dashed line labelled with its value, and every figure lines up in tabular digits. The Claude Code blue and Codex orange now mark only Harnesses: a restarted Service's dot takes the note color, a model that is not a Claude family takes a series color, links take their own blue, and what is selected (a sample, a request, a tab, a breakdown row, a filter) takes violet. No page's layout, navigation, or data changes.

- **A top bar and jump box replace the dashboard's sidebar** (HMD-217). Every page opens under a bar with the fleet verdict and the sections Home, Systems, Services, Agents, Maintenance, and Activity, with the section the page belongs to marked, and pages fill the window's width. A new Systems page lists every paired System as a tile, and a System page shows its switcher chips at every width, keeping the tab and range. The jump box, focused with `/`, opens a System, a Service, a project's Agents breakdown, or a Session by the start of its id. On a phone the bottom bar holds Home, Services, Agents, Activity, and More, a page with Systems, Maintenance, the jump box, and the dashboard's version. Every earlier URL still opens.

- **Home opens with a verdict, what needs attention, and a tile per System** (HMD-219). Home is the same at every width, stacked on a phone. A verdict card leads with one sentence from the worst open level ("proxy is down on edge-1.", "3 things need you now.", "One System needs you this week.", or "Everything is healthy."), the facts behind it, and how many Systems are awake and Services up. A Needs attention card shows the worst open alert or warning with its evidence: High CPU and High memory their chart against the limit, High memory also the processes holding the most memory, Service down its latest checks and the week's stops, and other kinds what was observed and the next step; the other open items follow a line each, and with none open it names the Condition that cleared last. Each System's tile now draws its CPU over the last day, its Mem and Disk meters, and its Services up, on Home and on Systems. Home's range picker and its lanes and Open now table at 1024 px and up are gone; Compare keeps them, and older Home links with a range still open Home.

- **Home shows agent work beside what needs attention** (HMD-220). An Agents card gives today's list-price cost in the viewer's time zone, the same total the Agents page shows for Today, marked "At least" when a request has no list price, and "usually $X by now", the median of what each of the 7 days before had spent by this time of day, once at least 3 of them had a request. Seven bars show the last 7 days' cost, and the Sessions running now, those with a request in the last 5 minutes, list their project and branch, cost, System, Harness, main model, and age, each linking to its Session page. The verdict adds Sessions running and today's cost in whole dollars, and a System's tile shows how many Sessions run on it, in the Harness's color when they all share one.

- **Update and reboot notes move to Home's Maintenance card, and Home shows what changed and every job** (HMD-221). A Pending update or Reboot required note no longer counts in the top bar, the verdict's notes that can wait, a System's tile, a System's Open Conditions, or Compare's Open now. Home's new Maintenance card counts the packages pending on the Systems with an open Pending update and their security updates, the Systems that need a reboot and how long the oldest has waited, and the Services with an update, each System linking to its Condition page, and a System's Now tab lists its own in a Maintenance section. The Hub still raises these notes, so the Timeline and their Condition pages are unchanged, and either kind at warning or alert stays with the open Conditions. Home's "Can wait" list is gone: other notes, such as a Low disk note, are the last rows of Needs attention and never tint it. A What changed card groups the last 24 hours' version changes, Service restarts, and warnings and alerts raised or cleared across Systems ("heimdall-collector 0.10.0 → 0.10.1, 6 Systems, restarted once each"), and a Jobs card lists every recorded job, failing first, then overdue, then by latest run.

### Fixes

- **A bad `[updates]` value names the setting** (HMD-206). `heimdall-collector run` stops with `collector.toml is not valid:` and the setting's problem, such as `updates.intervalHours must be at least 1/3600 and at most 596`, where a distributed build printed only `Something went wrong.`

- **A first start no longer rotates an empty log away** (HMD-207). A log's age now comes from its first timestamped line. Before, an untimestamped line written before the first rotation check, such as Loom's warning about a config file it cannot parse or an `Ignored` line at `-v`, made a fresh log look old, so it rotated at once and replaced the history in `<log>.1`. A log with no timestamped line is kept until it reaches 10 MB.

- **Deleting many transcripts no longer stalls when statistics count almost none of them** (HMD-199). A `heimdall-hub transcripts delete` of tens of thousands of generations, planned while PostgreSQL's statistics counted almost none of them, could rescan every generation once per generation and run for minutes. It now takes seconds in that case.

- **Home, the Agents page, and the jump box no longer read every stored Session stretch** (HMD-224). They find the Sessions with a request in their window through a new index on each stretch's end, built by a Hub migration, and read only those Sessions' stretches. On a synthetic year of 240,000 stretches, the migration built the index in well under a second, each statement that picks Sessions went from about 0.25 seconds to a few milliseconds for a day and under 0.1 seconds for 30 days, and finding the newest request went from 0.06 seconds to well under a millisecond. Every read shows the same Sessions and totals as before.

- **The dashboard reads correctly on a phone** (HMD-225). Names such as `server-1` no longer show a gap around the hyphen, the Services table and System tiles keep System names whole, Condition labels on System Vitals stay inside the plot, the jump box list on More ends above the bottom bar, and the phone bar shows the Services count on the icon's corner. A Session page's breadcrumb starts with Agents, Home's attention card lists at most 5 other items before "+N more", and the Agents page counts a Session as running for 5 minutes after its latest request, as Home does, and says "Running" where it said "Active recently".

## v0.10.1 - 2026-10-29

### Fixed

- **APT metadata reads as fresh after a refresh** (HMD-203). The Collector dates APT's package metadata by when APT last wrote its package lists, not by the oldest index file, which carries its server's last-modified time. An apt-sourced Service's available update now shows, and a pending update Condition can clear once APT reports no pending packages. A refresh that downloads nothing new leaves the date unchanged.
- **A container image's update names its full release tag** (HMD-202). When an image publishes a floating tag beside a release, such as `v2.34` beside `v2.34.0`, the available update now reads `v2.34.0`. The Hub picks this up at its next check of each upstream.

## v0.10.0 - 2026-10-28

### Added

- **Services can name their Application, and Docker checks report their image** (HMD-176). A Service record can name an Application on the same System, recorded in either order. The Collector reads each Docker Service's image reference from its existing inspect request and reports image changes; the Hub mirrors it and the records read API returns it. Upgrade the Hub, then its Collectors, before a provisioner records `application`: an older Collector refuses a record with the field.
- **Services tab** (HMD-174). Every recorded Service on a paired System, plus forgotten Services with an open Service Condition, appears in one list, with down, restarted, up, or unknown status. Status and System filters stay in the URL, and a navigation badge counts Services that are down or restarted.
- **Services show their installed version** (HMD-177). The Hub derives each Service's installed version and upstream: a Docker Service's image tag, or the version and `source` of the Application it names, with a fresh APT or Homebrew census superseding the recorded version. It keeps each change from this release on. The Services table gains a Version column, and a Service page shows what is installed, or why its version is unknown.
- **The Hub checks upstreams for newer releases** (HMD-178). Every six hours, the Hub asks each GitHub, npm, and OCI upstream that a Service runs from for its releases, over HTTPS and without credentials, and keeps the newest release on each channel, when it first found each one, and when its last check succeeded or why it failed. A rate-limited check waits for the reset time the upstream gives. The dashboard shows available updates in a later release.
- **Services show available updates** (HMD-179). The Services list shows newer releases beside installed versions, with an Updates filter. Each Service page shows its available update, when it was first found, and any upstream check failure. APT and Homebrew updates name the check that found them. Update rows stay in the history after an upgrade or a release is withdrawn. Available updates do not change Service status or raise Conditions.
- **Fleet Timeline filters** (HMD-189). The Timeline filters by level, System, and open or cleared at every width, using the same Filter sheet and removable pills as the Services page. The selections live in the URL, so bookmarks and history keep them.

### Changed

- **Service restarted notes move to Services** (HMD-174). On paired Systems, they leave System Open Conditions and Fleet Can wait. Service pages link back to Services and keep a link to their System.
- **Wide-screen sidebar** (HMD-185). From 1024 px up, a left sidebar holds the navigation and every System with its status, worst problem, and CPU, memory, and disk meters, and all pages share one wider content frame. Narrower screens keep the tab bar and header links.
- **Service page history** (HMD-175). Under the 90-day strip, a Service page lists its Service stops and its Service down raises and clears in one history, newest first, each row led by its date and time. The newest 6 show and Show older opens the rest; a Service down row opens its Condition.
- **Fleet lanes on wide screens** (HMD-186). From 1024 px up, the Fleet page shows each System as a lane on one time axis, with the range picker and Open now, as Compare does. Narrower screens keep the tiles and read none of the lane data.
- **Wide-screen Fleet Timeline** (HMD-188). From 1024 px up, the Timeline page is a table with one row per occurrence, grouped under Today, Yesterday, and dated day headings, showing each occurrence's transitions and how long it was or has been open. Narrower screens keep the cards.
- **Wide-screen Service page** (HMD-190). From 1024 px up, a Service's checks, record, installed version, and update sit in a panel on the right, level with the top of the page, beside the stops strip and history. Narrower screens keep the lines under the title.
- **Wide-screen Now tab** (HMD-187). From 1024 px up, a System's Now tab shows four cards for CPU busy, memory, disk, and load, with CPU and memory lines over the loaded range, and lists each open Condition as one table-like row that still opens to its evidence and next step. Narrower screens keep the Vitals glance and the stacked Conditions.
- **Command lines run on Loom 0.16** (HMD-198). On SIGTERM or SIGINT, `serve` and `run` get up to 10 seconds to finish their running work and close their databases, then the process ends by the signal, where it used to exit with 143 or 130; systemd still counts it as a clean stop. Every binary finds its home as Loom does, from an absolute `HOME`, else the account's home, for its log and configuration alike. A closed stdout pipe now ends a command silently with exit code 141.

## v0.9.0 - 2026-10-24

### Added

- **Purge a retired System from the Hub** (HMD-137). `heimdall-hub purge system <system>` deletes everything the Hub holds for an unpaired System, which removes the System from the dashboard and from the records read. Its transcripts and their Session insight stay unless given `--transcripts` ([Purging a retired System](docs/hosting/maintenance.md#delete-a-retired-systems-history)).
- **Purge a forgotten Service from the Hub** (HMD-138). `heimdall-hub purge service <system> <service>` deletes the Service down Conditions, Timeline, and deliveries the Hub holds for a Service its System no longer records, which removes the Service from the System's history ([Purging a forgotten Service](docs/hosting/maintenance.md#remove-a-forgotten-services-history)).
- **The Collector logs systemd Service stops** (HMD-164). At each Service check the Collector compares what systemd holds about a unit with a baseline it keeps per Service and per boot. It logs each stop, even one shorter than a check, with when it stopped and ran again and its restarts, and with how it ended when a check saw it stopped. The log rides Reports in a new `serviceStops` section until the Hub takes it; upgrade the Hub before its Collectors, and run systemd 247 or later ([Service stops](docs/reference/conditions.md#services)).
- **The Hub keeps Service stops and raises a Service restarted note** (HMD-165). The note shows the latest run's stop count, first and last stop, and latest result in Can wait, and clears 24 hours after the latest stop began. It never escalates or sends a push. Ended stops stay for 90 days; System and Service purges remove them and their Conditions ([Service stops](docs/reference/conditions.md#services)).
- **A page for each Service's stops** (HMD-166). A Service's name in a System page's Recorded panel opens `/systems/<System>/services/<Service>`, which shows its stops from the last 90 days on a strip and in a list by day, with how each ended, how long the Service was down, and when the Hub received it. The dashboard also answers `GET /api/v1/service-stops`, which reads the same stops back, filtered by `system`, `service`, and `since`, and by `unpaired=include` for Systems no longer paired ([Service stops](docs/reference/conditions.md#services)).
- **The Collector logs Docker container stops** (HMD-167). At each check of a `docker` Service the Collector compares when the container last started and finished, its restart count, and how its last run ended with the baseline it keeps, and logs each stop as it does for systemd. A recreated container, as after a deploy, counts as a stop from its creation to its start. Container stops reach the Hub's Service restarted note and the Service page unchanged ([Service stops](docs/reference/conditions.md#services)).
- **The Collector logs launchd Service stops** (HMD-168). At each check of a `launchd` Service the Collector compares launchd's run count, the pid of the running process, and how its last run ended with the baseline it keeps, and logs each stop it finds, timed to the minute between the two checks around it, since launchd holds no times. On macOS the Collector now reads the boot from `sysctl`, so Docker Desktop container stops are logged there too. Both reach the Hub's Service restarted note and the Service page unchanged ([Service stops](docs/reference/conditions.md#services)).

### Changed

- **The Fleet page opens on System tiles** (HMD-160). Each System is a tile with its health, how long ago it was last seen, and CPU, memory, and disk meters. Asleep Systems show a moon and silenced ones a crossed-out bell with the time left; the fleet verdict moves into the header, and notes gather in a "Can wait" list under the tiles.

## v0.8.0 - 2026-10-21

### Added

- **Alerts reach a phone through ntfy** (HMD-149). With a `[delivery]` section in
  `hub.toml`, the Hub pushes each Condition that reaches alert to one ntfy topic,
  once, and sends a quiet recovered message after it has stayed below alert for
  10 minutes, counting how often it returned. A Condition that was raised and
  cleared while ntfy or the Hub was down sends nothing.
- **The Fleet page says when alert delivery is failing, and `heimdall-hub delivery test`
  checks the channel** (HMD-150). When sends to ntfy have been failing for 10 minutes,
  the Fleet page shows "Alert delivery failing since" and the time, in the warning
  color, until a send succeeds. The line is a status of the Hub, not a Condition, so the
  verdict and counts do not change. `heimdall-hub delivery test` sends one low-priority
  message through the `[delivery]` channel and reports whether ntfy took it, without
  printing the topic or the token. A test message that gets through also clears the
  failing status. Migration 35 adds the `delivery_status` table.
- **Silence alert delivery for one System** (HMD-151). `heimdall-hub silence <system> --for 2h`
  holds ntfy pushes and recovered messages for that System until the time is up;
  `--clear` ends it, and `heimdall-hub silence` with no System lists the active ones. The dashboard
  still shows every Condition. When the silence ends, a Condition still at alert
  sends its push with how long it has been there, and one that was raised and
  cleared during the silence sends nothing.
- **The dashboard shows a System's active silence** (HMD-152). A silenced System's
  Fleet card and System page say "Alerts silenced until" the time and how long is left.
  The silence changes no health, count, or Condition shown.

### Changed

- **Phone tab bar stands apart from the page** (HMD-156). The bottom bar is
  raised above the page with an icon over each label, and the current tab turns
  the primary color. Each tab fills a third of the bar, and the labels sit above
  the iOS home indicator.

### Fixed

- **Mobile header stays clear of the status area** (HMD-155). A solid raised
  header and safe-area spacing keep titles readable. A fixed opaque strip provides
  Safari a persistent background to sample while scrolling.
- **A Hub outage no longer marks every System stale** (HMD-159). After the Hub or
  its database was down for more than 2 minutes, the Hub waits 10 minutes before it
  raises stale System, so the Collectors can deliver what they queued and no alert
  is pushed for the Hub's own downtime. A stale System that was already open stays
  open through the outage.

## v0.7.2 - 2026-10-18

### Added

- **Sessions in every worktree of a git repository share one project** (HMD-142). A Session that ran in a linked worktree, such as `.../worktrees/heimdall/fix-login`, is now filed under its repository, `heimdall`, instead of the worktree's folder name. The Collector reads which repository each Harness process's working directory belongs to, from git's pointer files only, and reports it; the Hub gives a Session the repository of the most recently started Harness process on its System, seen in the same working directory, that reported one, and `insight.sessions` gains a `repository` column. Upgrade the Hub first, then every Collector: a Hub older than this drops the `repository` a newer Collector sends, and a process that ends before the Hub is upgraded never gets it. Sessions with no matching Harness process, including all Sessions from before the upgrade, keep their folder-name project.
- **Agents breaks the period's list-price cost down by project, System, model, or Harness** (HMD-143). A switch on the cost card chooses the split and keeps it in the address, and a stacked bar and a ranked list show each row's share and cost. A row with unpriced requests reads "At least"; a row with none priced reads "No list price". Tapping a row filters the Sessions list to that project, System, model, or Harness, and tapping it again clears the filter. The Hub now stores each Session's totals by model, so upgrade the Hub before the dashboard.
- **The Hub raises a Clock skew Condition when a System's clock disagrees with the Hub's** (HMD-139). It compares each Report's sent time with the moment the Hub received the request, and grades the gap in either direction: a note at 30 seconds, a warning at 120, and an alert at 300, well before a skew hides a System's newest samples from the disk, load, and hot-process judgments. When several Systems are off by the same amount and one reads true, the Hub blames its own clock and raises the Condition on that one System. Limits are configurable under `[conditions.clock]`, with per-System overrides. Upgrade the Hub before the dashboard.
- **On a phone, a picked Agents breakdown row says how many Sessions it matched and links down to them** (HMD-144). Below the wide layout the Sessions list sits under the cost card, out of sight, so the picked row now shows its Session count and a "Show them" link to the filtered list. The wide layout, with the list beside the card, is unchanged.

### Changed

- **macOS high memory is judged by the kernel's memory pressure alone** (HMD-122). A macOS sample counts as busy when pressure is `warning` or `critical`, at any use. Live readings showed pressure rising at 70 to 80% used, below the 90% limit the old rule also required, so the Condition could never be raised on macOS. `[conditions.memory].percent` now applies to Linux only. A macOS sample without pressure, as from a Collector older than 0.7.0, is unknown evidence. The Condition page states the pressure rule for a macOS System and draws no usage line. CPU and Linux memory defaults are unchanged; 12 days of live readings supported them.

## v0.7.1 - 2026-10-17

### Added

- **Hub stores the Condition limits it judges by** (HMD-127). On start, the Hub writes the fleet's limits and each System's overridden limits to its database, so the dashboard can draw them without reading `hub.toml`.
- **Each Condition opens its own page** (HMD-114). The page leads with the culprit's number, charts disk, CPU, memory, and hot-process readings against the System's limits, estimates when a filling disk would be full, and lists the level history and the next step. Fleet cards, the Now tab, Open now, and the Timeline link to it. Upgrade the Hub first so it stores the limits the page draws.

### Changed

- **Pending updates raise one Condition for each package source** (HMD-128). A System with several pending Homebrew or APT packages now shows one Pending update Condition per package source, instead of one per package. The Condition is a warning once a security update in the source has waited longer than the limit, and a note otherwise. Its page lists the packages with their versions and security status, and says how to install them. On upgrade the Hub merges open per-package Conditions into one for each source, keeping the earliest raise time. Upgrade the Hub first.

## v0.7.0 - 2026-10-16

### Added

- **Hub-owned Condition levels and history** (HMD-109). Every Condition carries note, warning, or alert. Disk levels start at 70%, 80%, and 90% used, with configurable recovery margins and per-System overrides in `hub.toml`. Level changes keep the same Condition and appear in its Timeline. Existing history is preserved with explicitly backfilled levels.
- **The Agents view shows list-price cost across the fleet** (HMD-112). Today, 7-day, and 30-day periods count only requests made within that period, including subagents, with a Claude Code and Codex split and Sessions ordered by cost. Unpriced requests label amounts "At least"; recent requests mark a Session "Active recently". Each Session opens its existing detail page.
- **Phone navigation and fleet Timeline** (HMD-111). A bottom bar links to Fleet, Agents, and Timeline on narrow screens. The fleet Timeline keeps raised, level-changed, and cleared transitions together by Condition occurrence, including labelled unpaired history.
- **Sustained and recurring CPU and memory Conditions** (HMD-115). CPU above 90% for 30 minutes within an hour raises a note, and two hours within four hours raises a warning. Memory above 90% for 30 minutes within an hour raises a warning, with macOS memory pressure required to exclude full cache. Fleet and per-System limits live in `hub.toml`. Quiet readings can preserve a recurring pattern, missing evidence never establishes recovery, and delayed Reports retain completed episodes in the Timeline.
- **Hot-process Conditions name the executable and PID** (HMD-116). One process above half a CPU core for 30 measured minutes within an hour raises a note, and two hours within four hours raises a warning. The Collector reports its five hottest processes without arguments or environment variables. Missing evidence preserves the stored level, confirmed exit clears immediately, and delayed Reports retain completed episodes in the Timeline. Fleet and per-System limits live in `hub.toml`.
- **Pending-update and reboot-required Conditions** (HMD-118). The Collector checks existing local package metadata on a configurable six-hour schedule and reports coverage and observation times. Pending updates raise notes; confirmed security updates become warnings after three days, and a required reboot after seven days. Stale or unavailable evidence preserves open Conditions. Homebrew requires the owning account and supported local metadata; macOS Software Update coverage remains unavailable. Hub age limits support fleet defaults and per-System overrides.

### Changed

- The dashboard reads stored Hub levels for Condition marks and System health. Notes remain visible without making a System unhealthy, and old evidence does not lower an open Condition's level.
- **System navigation fits a phone** (HMD-110). System pages have a sticky Fleet back link, status pills to switch Systems, and Now, Vitals, Sessions, Records, and Timeline tabs. Now leads with Conditions and a compact Vitals glance. Long lists collapse, and tapping a chart opens a sample sheet on phones. Tabs and ranges share through the URL, including older sample links.
- Fleet shows compact System summaries and links to Compare, which preserves the shared-axis lanes, range controls, and optional unpaired lanes.
- **Fleet opens with what needs attention** (HMD-113). A verdict identifies the worst open Hub level and the number of Systems at that level, followed by alert and warning cards with their culprit, evidence, and next step. Notes collapse separately. Compact System cards show counts by level, dated CPU, memory, and disk readings, and CPU history on a stated 0–100% scale. Sleeping Systems stay dimmed while their open Conditions keep contributing to the verdict.
- **Hub skips unchanged CPU and memory load windows** (HMD-121). Idle evaluations check the latest eligible sample without replaying the raw window. Changed limits, late samples, and re-pairing still trigger rejudgment.

### Fixed

- **Compare dates Vitals by their sample time** (HMD-120). CPU and memory readings carry the System's sample timestamp independently of Last seen, including on unpaired Systems.
- **Hub rejudges cached hot-process evidence** (HMD-125). A busy process judged while its evidence was old now raises its Condition once a clock correction makes the same evidence fresh. Re-pairing a System rejudges its processes without waiting for a new sample.

## v0.6.4 - 2026-10-15

### Fixed

- **The dashboard's favicon is served as files for mobile Safari** (HMD-105). Safari on iPhone showed no icon for the SVG inlined in the page. The icon is now served at `/favicon.ico`, `/favicon.svg`, and `/apple-touch-icon.png`, the last for iPhone tabs, Favorites, and the home screen.

## v0.6.3 - 2026-10-14

### Added

- **The dashboard has a favicon** (HMD-102). Browser tabs show Heimdall's H standing on a blue heartbeat trace instead of a blank icon.

### Changed

- **The dashboard shows every time in the viewer's own timezone** (HMD-103). Clock times, weekdays, and the day marks on the time axes follow the browser's zone instead of the machine the dashboard runs on.
- **The dashboard says why a System needs you** (HMD-98). A lane's status names the Condition and its subject, such as Drift on a file or Service down on a unit, and opens it on System detail. Open now becomes a table of what was observed, when it was first detected, and when its latest check arrived. System detail opens with each open Condition's expected and observed state and a next step with the commands to run. Evidence that cannot confirm a failure shows apart and greyed: a check set or run set older than 2 hours, a check that could not tell, a recorded file the Collector could not read, and checks that stopped arriving while the System still reports.

## v0.6.2 - 2026-10-14

### Changed

- **The Hub stores Session stretches and totals, so dashboard pages load in under half a second** (HMD-97). The Hub keeps each Session's stretches and totals, cost included, and refreshes a Session within about 15 seconds of anything they are computed from changing. A price change reprices every Session within a few refreshes. `insight.session_stretches` and `insight.session_totals` read the stored rows and keep their columns. On a copy of the live archive, after HMD-96, the 24-hour overview drops from 6 seconds to 0.1, and the 7-day overview from 13 to 0.4. A parser switch lags longer, while the refresh works through every Session it changed. The first start after upgrading stores every Session over a minute or two; until a Session is stored, its stretches and cost are missing from the views and the dashboard.

### Fixed

- **Dashboard pages read each Session's cost once** (HMD-96). The fleet overview and System detail looked up a Session's totals once per stretch, re-pricing every request of the Session each time. They now look each Session up once, through one shared stretches read. On the live archive the 24-hour overview drops from about 22 to 7 seconds and the 7-day overview from 31 to 12.
- **The Hub's refresh of stored Session insight drains a backlog without slowing down as it grows** (HMD-99). It picks up to 20 stale Sessions at a time and leaves out only those that failed or another refresh holds, instead of sorting every stale Session again for each one. A backlog of 2,400 Sessions, such as every Session after a price change, drains in 3 seconds instead of 19.

## v0.6.1 - 2026-10-13

### Fixed

- **Slow dashboard pages keep their HTTP connection** (HMD-95). The dashboard waits 60 seconds before closing an idle connection, allowing its 30-second database statement limit to finish or report an error. The Hub keeps its existing timeout. A delayed page is tested through the real HTTP listener.

## v0.6.0 - 2026-10-13

### Added

- **The dashboard ships in each release and runs as its own Service** (HMD-83). `heimdall-dashboard` installs through `install-dashboard.sh` like the Collector and the Hub, and `heimdall-dashboard service install` runs it as a user Service on the Hub's System. It reads the Hub's database URL from `hub.toml`, takes its `host` and `port` from `~/.config/heimdall/dashboard.toml` (port 3000 by default), and answers `GET /api/health` in the Hub's shape. [Running Heimdall with Fleet](docs/fleet.md) shows how a provisioner declares it.
- **Fleet overview** (HMD-81). The dashboard's front page shows every System as a lane on one time axis over 6 h, 12 h, 24 h, or 7 d: CPU low and high, agent Sessions by Harness and how they were linked, Conditions raised and cleared, gaps while a System was silent, each System's status in words, and the Conditions open now.
- **System detail** (HMD-82). Each System's page stacks its Vitals, its Harness processes, and its Sessions on one axis, inspects any single sample, and lists what its provisioner recorded beside its 7-day Timeline.
- **Session page** (HMD-88). Each Session row on a System's page opens the Session at `/systems/<name>/sessions/<harness>/<source>/<session id>`, under a header with its place, span, and totals, in three tabs that link to each other.
  - **Timeline:** a lane per agent, with request marks by model, over the System's CPU, its Harness processes' cores, and the process link, and an inspector for any request.
  - **Cost:** what the list-price cost paid for by token kind, how it ran up for the main conversation and subagents, and the main conversation's context fill, then the cost by agent, model, skill, and tool.
  - **Trace:** every main-conversation request with its tool calls, with subagents folded, waits, skills, commands, and process links between them.
- **Cost by token kind in `insight.requests`** (HMD-88). `input_cost_usd`, `output_cost_usd`, `cache_read_cost_usd`, and `cache_write_cost_usd` split each priced request's `cost_usd` by the tokens it paid for.
- **The dashboard shows what the Hub's page shows** (HMD-91). The Fleet overview ends with "Show N unpaired Systems", which adds the unpaired Systems below the paired lanes, greyed and marked Unpaired, with their open Conditions in Open now tagged "unpaired". The choice lives in the URL as `?unpaired`. An unpaired System's page opens under a banner that says its history is kept and no new Reports arrive. With no paired System the overview says "No System is paired."; when paired Systems have yet to report, it keeps their Never seen lanes under "No System has reported yet."
- **A facts card on each System's page** (HMD-91). Beside the platform, the header line now gives the Collector's version, and a card above the plots gives the load averages, the use of each disk with a bar that turns orange below 10% free, where the low disk Condition is raised (it clears only above 15%), and each installed Harness with where it was found, or "None installed" when the Collector looked and found none.
- **The dashboard refreshes itself** (HMD-91). Every page but the Session page reads its data again every 15 seconds while its tab is visible, and at once when the tab comes back.

### Changed

- **The dashboard serves `GET /api/v1/records`, and the Hub no longer does** (HMD-86). The answer is unchanged, `?unpaired=include` and its 400s included, but it is served at the dashboard's address, and the Hub answers 404. A provisioner that reads the records points at the dashboard when it upgrades the Hub; Fleet's doctor takes the address with `--hub`. See [Reading the records back](docs/reference/records.md#read-records-back).
- **The Hub no longer serves a page** (HMD-92). `GET /` and `/?unpaired` on the Hub answer 404; the dashboard shows everything the page showed. Point the Hub's public web name at the dashboard (Fleet ask A13 in `docs/fleet.md`). Upgrade only once the dashboard is declared (A11) and the web name points at it (A13); until then the web name answers 404.

### Fixed

- **`service status` on macOS notes a missing GUI login session** (HMD-87). launchctl answers 112, not 113, for a GUI domain that does not exist, so the "no GUI login session" note never appeared on a real Mac. The launchd tests now run against output captured from macOS.
- **`heimdall-hub serve` on a port in use says which address it could not listen on** (HMD-89). It logs `Could not listen on <host>:<port>: <cause>` as a fatal line and exits 1, as the dashboard does, where a release build showed only "Something went wrong." while systemd restarted the unit.
- **The dashboard's API routes answer 405 to any method but GET and HEAD** (HMD-86). `POST /api/health` and the like rendered the dashboard's page with 200.

## v0.5.0 - 2026-10-12

### Added

- **Collector reports which Harnesses are installed and their versions** (HMD-40). The Collector reads install directories and package metadata to find Claude Code and Codex, and never runs either. The Hub shows the latest list for each System in a Harnesses column; upgrade the Hub, which applies migration 13, before the Collectors.
- **Collector reports Harness processes** (HMD-69). On Linux and macOS the Collector records each Claude Code and Codex root process every 15 seconds in a new `harnessProcesses` Report section: its pid, start, end, working directory, and the CPU time and memory of its process tree, never its command-line arguments or environment. The Hub keeps the processes, closes one the Collector stopped listing as an end it missed, and stores each reading as a sample that rolls up and prunes like Vitals; upgrade the Hub, which applies migration 14, before the Collectors.
- **The Hub derives Claude Code Session insight from the transcripts it holds** (HMD-65). `heimdall-hub serve` parses new transcript content every 15 seconds into Sessions, subagents, requests, and tool calls, counting each response once. A parser version change rebuilds beside the old facts, which stay readable until the rebuild catches up. A Hub that already holds transcripts projects them at up to 64 MiB a run while it serves, so the views fill over about 25 minutes for a 5 GB archive. See [Session insight](docs/insight-reader.md#what-the-views-hold).
- **The `insight` views** in the Hub's database read Session insight: Sessions, subagents, requests, tool calls, totals with and without subagents, and parse status. They carry facts and locators into the archive, never transcript content. See [The insight views](docs/insight-reader.md#what-the-views-hold).
- **The `insight` views price each request at API list prices** (HMD-67). `insight.requests` gains `cost_usd`, `context_window`, and `context_fill_percent`, and the totals views gain `cost_usd`, `priced_cost_usd`, and `unpriced_requests`. A request is priced from a dated table the Hub bundles for current Claude and OpenAI models, by the entry in force at the request's time, so a price change never reprices earlier requests. Models that reprice the whole request above a prompt size, such as Claude Haiku 5.5 and gpt-6.x, are priced by the request's own prompt size. A request whose model has no price is unpriced (null), never free, and a total that includes one says so. Cost is computed when read and never stored. See [Cost](docs/sessions/prices.md#if-an-override-has-no-effect).
- **Price overrides in the Hub's configuration.** `[prices] overrides`, `--price-overrides`, or `HEIMDALL_PRICE_OVERRIDES` names a JSON file of entries dated like the bundled ones, which add models or replace a bundled price from a date. A relative path resolves from the working directory. See [Cost](docs/sessions/prices.md#if-an-override-has-no-effect).
- **A read-only role can query the insight views** (HMD-68). Name a role the provisioner created in `[database] insight_reader`, and `serve` lets it read the `insight` views and nothing else: no transcript, token, Pairing code, or other table, and no writes. Every view is now a security barrier, so the role's own filters never surface a row a view hides. A role that does not exist yet is granted within a minute of being created; the Hub's own role, a superuser, a member of the Hub's role, or a member of `pg_read_all_data` is refused. When the Hub's role owns its database, `serve` also stops other roles creating temporary tables there. See [Querying the insight views](docs/insight-reader.md).
- **`heimdall-hub transcripts show` prints raw transcript lines on the Hub's System** (HMD-68). It prints a Session's main conversation or one of its subagents, every line of a request with `--request`, a whole generation, or the line at a locator from `insight.requests` or `insight.tool_calls`. See [Read a Session](docs/sessions/archive.md#read-a-session).
- **The Hub derives Codex Session insight from the transcripts it holds** (HMD-66). `heimdall-hub serve` projects Sessions, nested subagents, requests, and completed tool items into the same `insight` views as Claude Code. Each response counts once, fork replay is excluded, requests retain their turn's model and context window, which `insight.requests` reads before the price table's, and inferred skills have separate tool rows marked as inferred. Unknown turn models remain counted as `unknown` and unpriced. Invalid headers and legacy forks without a replay cutoff are marked unreadable and yield no facts. Session totals include subagents without counting inherited usage again. A Codex parser version change rebuilds Codex facts while Claude Code facts stay readable. See [Codex Session insight](docs/sessions/README.md).
- **The Hub links each stretch of a Session to the Harness process that ran it, when only one process the Collector saw could have** (HMD-70). `insight.session_stretches` and `insight.request_links` mark each stretch of a Session, and each request, linked, ambiguous, or unmatched by System, Harness, working directory, time, and whether the Collector read the process during it. A process the Collector never saw can still have made some of a linked stretch's requests. A Session resumed in a new process links to each process for its own stretch. `insight.vitals`, `insight.vitals_processes`, `insight.vitals_sessions`, and `insight.vitals_requests` show, for any Vitals sample, the processes running then with their CPU and memory, the Sessions each was running, and the requests answered in the sample's interval. See [Linking Harness processes to Sessions](docs/insight-reader.md#find-sessions-during-a-cpu-spike).

### Fixed

- **The Hub waits for a lock a backup holds instead of crash-looping** (HMD-63). A migration that needs a lock another session holds, such as a stalled `pg_dump` on `systems`, now fails after 5 seconds with a lock error, not after the 30-second statement timeout. `heimdall-hub serve`, `pair`, `unpair`, and `transcripts delete` roll back, log the holding session's pid and application name at most once a minute, with its state and start time when the Hub's role can see them (a role with `pg_read_all_stats`, such as `pg_monitor`, can), and retry with a backoff of 1 to 30 seconds, so `serve` stays up and listens once the migrations apply. A migration error that is not a lock wait still exits 1.

## v0.4.0 - 2026-10-10

### Added

- **`heimdall-collector record` and `forget`** (HMD-53). A provisioner pipes a JSON record of an Application, Service, job, or set of files to `heimdall-collector record <kind>`, and a job's run to `record run <job>`. The Collector validates each, refuses fields it does not know, and keeps them in its state directory; `forget <kind> <name>` removes one.
- **Run history pruning.** The Collector keeps each job's runs for 90 days, and always keeps the latest successful run.
- **The Hub mirrors each System's records** (HMD-54). Collectors send their whole record set in Reports when they start, when a `record` or `forget` changes it, and hourly. The Hub keeps each System's latest set, so a forgotten record leaves the mirror.
- **`GET /api/v1/records`** returns every System's mirrored records as JSON, with the same trust as the dashboard, so a provisioner can compare them with what it declares. See [Reading the records back](docs/reference/records.md#read-records-back).
- **The Hub shows each job's latest run and latest success** (HMD-37). Collectors send them in Reports when they start, when a `record run` or `forget` changes them, and hourly, without resending the record set. `GET /api/v1/records` returns them for each System beside its records.
- **The Hub knows each System's time zone**, since jobs' schedules are in local time. Every Report names the zone `/etc/localtime` names, read afresh so a change of zone shows at once. `GET /api/v1/records` returns it.
- **The Hub raises job failing and job overdue Conditions** (HMD-39). A job whose latest run failed is failing. A job is overdue when its System was awake for its grace period after a scheduled time with no successful run since, so a laptop asleep through a scheduled time is not overdue until it has been awake that long. The page and the Timeline name the job. See [Job Conditions](docs/reference/conditions.md#jobs).
- **A job record may set `graceMinutes`**, from 1 to 10,080, the awake time the Hub waits after a scheduled time before it raises job overdue. It is 60 when left out. Upgrade the Hub, then the Collectors, before a provisioner sends it.
- **The Hub raises stale System and low disk Conditions** (HMD-55). A System the Hub has not heard from, by Report or transcript upload, for more than 10 minutes, or 7 days when it sleeps, is stale; a paired System that never reported counts from its pairing and shows as never seen. A mount below 10% free in a System's latest Vitals sample is low on disk, until it is above 15% free again. A System that is unpaired has both cleared. The page and the Timeline name the mount. See [System Conditions](docs/reference/conditions.md#system-contact).
- **A Collector's `collector.toml` may set `sleeps = true`**, which every Report then carries, for a System such as a laptop that sleeps. It is `false` when left out. Upgrade the Hub, then the Collectors; until a Collector sends `sleeps`, the Hub treats its System as always on.
- **The Hub raises Drift for recorded files that changed or went missing** (HMD-35). The Collector hashes every file in its `files` records when it starts, right after a record changes, and hourly, following symbolic links, and reports those that do not match in a new `checks` section of the Report. The Hub raises one Drift Condition for each path, whose reason says whether the file changed or is missing, and clears it when the file matches again, or when its record is forgotten and no other `files` record is unreadable. A file the Collector cannot read, such as a directory or a file it lacks permission for, raises nothing and leaves an open Drift as it is. See [Drift](docs/reference/conditions.md#files).
- **`GET /api/v1/records` returns each System's checks**, so a provisioner can see which recorded files were unreadable. A Hub with this change accepts Reports from Collectors without it. Upgrade the Hub, then the Collectors.
- **The Hub raises Service down for systemd and systemd-user Services that stay stopped** (HMD-36). The Collector asks `systemctl` about every recorded `systemd` and `systemd-user` Service each minute and reports each check's state, a short detail, and since when in a new `services` part of the `checks` section; a Service it has no way to check is reported as unchecked, never as down. The Hub raises one Service down Condition per Service once a check has been stopped for 2 minutes of the System's awake time, counted in its Vitals samples, 15 seconds each, so that neither the System's clock nor time spent silent or asleep counts, and clears it when the check passes or the Service is forgotten. A check the Collector could not make, such as when the account has no user bus, leaves the Condition as it is. See [Service down](docs/reference/conditions.md#services).
- **`GET /api/v1/records` returns each System's Service checks** in `checks.services`. A Hub with this change accepts Reports from Collectors without it, and leaves open Service down Conditions as they are for such a System. Upgrade the Hub, then the Collectors.
- **A systemd or systemd-user `service` record may not name its `unit` as a pattern or a job id**: `record` refuses a unit with `*`, `?`, or `[`, or made only of digits, since `systemctl` would read it as more than one unit or as a job.
- **Each part of the `checks` section has its own budget.** The Collector sends a part over 1 MiB as its size in `overBudget`, named for the part, and the other parts as they are, so a large files part cannot freeze Service down. `GET /api/v1/records` names such a part in `checks.overBudget` and leaves its entries out, and leaves `files` and `fileRecords` out until the Collector has sent a files part, so a provisioner can tell checks not yet made from checks that found nothing.
- **Service down covers launchd Services that stay stopped** (HMD-59). The Collector asks `/bin/launchctl print` about every recorded `launchd` Service each minute, in the `gui/<uid>` domain of the account it runs as and then in the `system` domain. A label with a running process is up. A label that is loaded with no running process, or loaded in neither domain, is stopped, and the Hub raises Service down once it has been stopped for 2 minutes of the System's awake time. A `launchctl` that fails to answer, times out, or is missing leaves the check unknown, so the Condition stays as it is. A `launchd` Service record is for an agent or daemon that is meant to stay running (`KeepAlive`): one that launchd starts on demand or on a schedule is idle by design, reads as stopped, and raises Service down. See [Service down](docs/reference/conditions.md#services).
- **`record` refuses a launchd `service` record whose `label` contains a `/`**, since `launchctl print` reads the label as part of `<domain>/<label>`.
- **Service check details are cleaned.** The Collector takes control characters out of every Service check's detail and cuts it to 200 characters without splitting a surrogate pair.
- **The Hub raises Service down for a Service whose health URL stops answering** (HMD-61). The Collector requests the `health` URL of each recorded Service every minute, on loopback only, without following redirects and ignoring any proxy setting in its environment, and reports it as a `health` check beside the supervisor check in the `services` part of the `checks` section. A 2xx or 3xx status is up. Any other status, a refused or reset connection, an answer that is not valid HTTP, or no answer in 5 seconds is unhealthy. The Hub raises the Service's one Service down Condition once a check has failed for 2 minutes of the System's awake time, with the reason `Unhealthy: <detail>.` (a stopped supervisor still says `Stopped: <detail>.`), and clears it when every check passes. A health URL that has failed for 2 minutes raises it even while the supervisor check is unknown, since the failure is direct evidence; an unknown check alone still leaves the Condition as it is. A `none` Service with a `health` URL is checked by the URL alone; one without is still listed and unchecked. See [Service down](docs/reference/conditions.md#services).
- **`GET /api/v1/records` returns health checks** in `checks.services`, with `check` `health` and `state` `unhealthy`. A Hub with this change accepts Reports from Collectors without it, and leaves what it holds unchanged.
- **The Hub raises Service down for docker Services whose container stays stopped** (HMD-60). The Collector asks the Docker Engine API over its unix socket, with no `docker` CLI, whether each recorded `docker` Service's container is running: at `DOCKER_HOST` when that is a `unix://` URL, otherwise at `docker.sock` in `XDG_RUNTIME_DIR` or `/run/user/<uid>`, where rootless Docker under the Collector's account keeps it. A System that runs rootful Docker or Podman sets `DOCKER_HOST` in the Collector's service environment. A running container is up. An exited, created, paused, restarting, dead, or missing container is stopped, and raises Service down after 2 minutes of the System's awake time. An unreachable socket, a timeout, a redirect, or an unexpected answer leaves the Condition as it is, as does a `DOCKER_HOST` that names another transport. Docker's own healthcheck is not read. See [Service down](docs/reference/conditions.md#services).
- **A docker `service` record's `container` must be a Docker container name or ID**: `record` refuses a `container` that does not start with a letter or digit, holds a character other than letters, digits, `_`, `.`, or `-`, or is longer than 256 characters, since the Collector puts it in the path of an Engine request. Record the name without the leading `/`; a name is better than an ID, which changes when the container is recreated.
- **The dashboard's unpaired view and the records read's `unpaired=include`** (HMD-62). When any System is unpaired, the page links to `/?unpaired`, which lists those Systems with an Unpaired status and their Vitals, last seen, and Timeline. `GET /api/v1/records?unpaired=include` lists them too, and every entry in the read now carries `paired`. See [Reading the records back](docs/reference/records.md#read-records-back). A provisioner that reads `paired` with the new schema should upgrade the Hub first, since an older Hub sends no `paired`.

### Changed

- **The Hub accepts Reports of up to 12 MiB**, up from 4 MiB, to fit a record set beside a full batch of samples. Upgrade the Hub before its Collectors.
- **The Hub keeps a row for a paired System it has never heard from**, with no last seen, so a Condition can be about it. The page shows it as never seen.
- **The Collector's `mount` and `vm_stat` commands for Vitals now time out after 5 seconds**, as the `systemctl` checks do.
- **`service status` reads a launchd agent as not loaded only when `launchctl print` exits 113 and says it could not find the service, or says the GUI domain is missing**, so any other `print` failure reads as state unknown. It also reads an agent with a pid as running, whatever state launchd names.
- **`heimdall-hub unpair` now hides the System** from the page's normal view and from `GET /api/v1/records`, which a provisioner's checks read as the paired fleet. Its history is kept, and pairing it again brings it back.

### Fixed

- **A System's clock running ahead no longer freezes its transcripts section on the Hub** (HMD-54). The Hub replaces a held section that claims a time later than its own clock, so the next correct Report updates it.
- **`service status` asks the Hub for its health directly**, ignoring any proxy setting in the environment (`HTTP_PROXY`, `http_proxy`), so the request reaches the address the Hub listens on instead of the proxy.

## v0.3.0 - 2026-10-09

### Added

- **The Hub stores agent Session transcripts as Collectors upload them** (HMD-50). The Hub accepts gzipped chunks of each transcript file at the offset it holds, stores them in PostgreSQL, and acknowledges them in the same transaction. It keeps each System's latest set of transcript sources from its Reports. `heimdall-hub transcripts delete` removes whole generations by System, source, or last upload before a date, and the Hub refuses a path once every generation there is deleted. Generation ids are random, so a Hub restored from a backup never reissues an id a Collector still holds (HMD-57).
- **The Collector uploads agent Session transcripts to the Hub** (HMD-51). `heimdall-collector run` captures the sources its configuration lists in `[[sessions.sources]]`, Claude Code's `projects/` and Codex's `sessions/`, including the history already there, and captures nothing when none is listed. Every 60 seconds it spools what each file gained into `spool.sqlite` in its state directory and uploads the spool as gzipped chunks the Hub acknowledges, starting a new generation when a file shrinks, is replaced, or no longer matches what was uploaded. Every Report carries the sources and the spool's size and age; `service status` shows the spool, and `run` warns when it holds content from more than a day ago.

## v0.2.0 - 2026-10-07

### Added

- **The Hub answers /api/health** (HMD-19). `GET /api/health` needs no token and returns `200` with `{"database":"ok","version":"<version>"}` when the database answers, or `503` with `{"database":"not answering","version":"<version>"}` when it fails or takes more than 2 seconds. Fleet's Service health check polls it.
- **The Hub rolls Vitals up into 5-minute buckets** (HMD-22). Each stored sample updates its System's UTC-aligned 5-minute bucket in the same transaction, keeping count, min, sum, and max of CPU busy, memory used, and 1-minute load, plus the largest memory total, the smallest uptime, the Collector's footprint, and each disk's largest used and total. Resent samples never count twice, late samples land in their own bucket, and upgrading backfills the buckets from the samples already stored.
- **The Hub prunes old Vitals** (HMD-23). While `heimdall-hub serve` runs, about once an hour it deletes raw Vitals samples older than 14 days and rollups older than a year, so retention needs no separate unit. A failed prune logs one warning and the next hour tries again.
- **Collector and Hub install and supervise their own systemd user unit on Linux** (HMD-20). `heimdall-hub service` and `heimdall-collector service` gain `install`, `uninstall`, `start`, `stop`, `restart`, and `status`. `install` writes `~/.config/systemd/user/com.dbtlr.heimdall.<hub|collector>.service` only when it changed, enables it, and restarts the binary; only a compiled binary may install or uninstall. `status` always exits 0 and reports the unit, the Hub's health and running version (`restart pending` when it differs from the binary on disk), and the Collector's queue. `heimdall-hub service install --port N` stores the port in `hub.toml` only when the file holds another value.
- **Runtime logs carry timestamps and rotate themselves** (HMD-20). Every runtime line `serve` and `run` log starts with an ISO 8601 UTC time and goes to stdout; fatal startup lines carry the time too and go to stderr. The supervised log is `~/.local/state/heimdall/hub.log` or `collector.log`; the binary copies it to `.1` and empties it when its first line is 90 days old or it reaches 10 MB.
- **Collector and Hub install and supervise their own launchd user agent on macOS** (HMD-21). The same `service` commands work on macOS: `install` writes `~/Library/LaunchAgents/com.dbtlr.heimdall.<hub|collector>.plist` only when it changed, loads it into the user's GUI domain, and restarts the binary, which logs to the same `~/.local/state/heimdall/` path as on Linux. The agent runs while the user is logged in. `stop` unloads the agent, so launchd does not relaunch it, and `status` reads its state from `launchctl print` and always exits 0.
- **Systems pair with the Hub** (HMD-27). `heimdall-hub pair <system>` prints a single-use Pairing code, such as `7K3M-Q9XA`, that expires after 10 minutes, and `POST /api/v1/pair` redeems it for the System's name and a new token. Pairing a paired System again rotates its token, and `heimdall-hub unpair <system>` revokes it and keeps the System's history. Every failed redemption gets the same answer, and the Hub refuses redemptions after 10 failures in a minute.
- **Collectors pair with the Hub** (HMD-28). `heimdall-collector pair <code>` redeems a Pairing code from `heimdall-hub pair <system>` and keeps the System's name and token in `identity.json` in the state directory, readable by its owner alone, bound to the origin of the Hub that issued them. `run` reports as that System, refuses to start until it is paired, and refuses to send its token to a Hub of another origin, so moving to a new Hub means pairing again. `heimdall-collector service status` names the paired System and its Hub, flags a configured Hub of another origin, or says it is not paired.

### Changed

- **Collector and Hub read their configuration from ~/.config/heimdall/** (HMD-18). The Collector looks for `.config/heimdall/collector.toml` or `.json`, and the Hub for `.config/heimdall/hub.toml` or `.json`, in the working directory and then the home directory. This is where Fleet renders the files. Move an existing `~/.heimdall-collector.toml` or `~/.heimdall-hub.toml` to the new path, because the old names are no longer read.
- **The Hub authenticates Reports by the tokens in its database** (HMD-27). It keeps only their SHA-256 hashes, so adding or revoking a System needs no restart, and `serve` counts paired Systems as it starts.
- **The Hub reads its database URL from `[database] url`** (HMD-27). Move a top-level `database` key in `hub.toml` into a `[database]` table as `url`. `--database` and `HEIMDALL_DATABASE_URL` are unchanged.

### Removed

- **The Hub's `tokens` setting and `--token` option** (HMD-27). Existing installs pair each System once instead, and the Collectors that used configured tokens stop authenticating until they pair.
- **The Collector's `--system` and `--token` options** (HMD-28), with `HEIMDALL_SYSTEM`, `HEIMDALL_TOKEN`, and the `system` and `token` keys in `collector.toml`. `collector.toml` holds only `hub` and an optional `stateDir`, the same on every System. Existing installs pair each System once; `run` ignores the old keys, which can be deleted.

## v0.1.0 - 2026-10-06

### Added

- **Releases for every platform** (HMD-11). A tagged release publishes the Collector and Hub binaries for darwin-arm64, linux-x64, and linux-arm64 with `SHA256SUMS` and notes. `install-collector.sh` and `install-hub.sh` install a verified binary at a pinned release, which is how Fleet installs and updates Heimdall. See [Releasing](docs/releasing.md).

### Changed

- **Version line names the release with a `v`** (HMD-11). `--version` prints `heimdall-collector v0.1.0 (Report schema v1)`, Loom's standard form, and the Hub prints the same.
