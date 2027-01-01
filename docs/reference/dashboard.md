# Dashboard pages and status

The dashboard reads the same database that the Hub writes. Each page shows the evidence available when it last read that database.

[Dashboard guide](../dashboard/README.md) · [History and charts](dashboard-history.md) · [Sessions and estimates](dashboard-sessions.md)

## Page addresses

Paths start at the dashboard’s private address. The default is `http://127.0.0.1:3000`.

| Page | Path | Scope |
| --- | --- | --- |
| Fleet | `/` from 1024 px | Counts in context, alerts and warnings, a row per paired System, agent work, latest runs, and disk outlook |
| Home | `/` below 1024 px | Fleet verdict, attention, agent work, System tiles, maintenance, changes, and jobs |
| Systems | `/systems` | Redirects to `/`, keeping `unpaired` |
| System | `/systems/<name>` | Vitals, Sessions, records, and changes |
| Condition | `/systems/<name>/conditions/<id>` | One occurrence, including its level changes and recovery |
| Services | `/services` | Status and installed versions across paired Systems |
| Service | `/systems/<name>/services/<service>` | Checks, availability, stops, and releases |
| Jobs | `/jobs` | Scheduled work on paired Systems |
| Agents | `/agents` | Session list and list-price estimates |
| Project | `/projects/<name>` | Sessions for a repository or folder name |
| Session | `/systems/<name>/sessions/<harness>/<source>/<sessionId>` | One Session and its subagents |
| Maintenance | `/maintenance` | Package updates, reboots, and Service updates |
| Activity | `/activity` | Changes and agent work on a shared time axis |
| Hub status | `/hub` | Current operation of the Hub |
| Hub settings | `/hub/settings`, `/hub/settings/<section>` | What the running Hub applied, and where each value came from. `item` opens one row of a section’s list, and `system` narrows Condition limits to one System. |
| Access | `/access`, `/access/devices/<id>`, `/access/clients/<id>` | Approved devices, approval codes waiting, clients with their grants, and the recorded changes. `before` starts an older page of changes. From 1024 px, a client opens beside the list. Below that, a device or a client has its own page. |
| Approve this device | `/access/approve` | Makes this browser an [approved device](../hosting/approve-devices.md) with a code |
| Collectors | `/collectors` | Each pairing, its Reports, Pairing codes waiting, unpaired and purged Systems, and the Collector's own CPU and memory. `system=<name>` selects a Collector, `range` sets its chart, and `zone` keeps the viewer’s time zone, which the `30d` and `1y` buckets follow |
| Doctor | `/doctor` | Hub capacity and recorded levels |
| More | `/more` | Additional destinations, search, appearance, and versions on a phone |

From 1024 px, the top bar contains **Fleet**, **Services**, **Jobs**, **Agents**, **Maintenance**, and **Activity**, then **More**, a button with three dots at its end. That **More** opens a panel with **Appearance**, the dashboard version, **Changes**, **Hub status**, **Hub settings**, **Access**, **Collectors**, and **Doctor**. Escape or a press outside closes it, and focus returns to the button. Following a link closes it too. If the link opens another page, focus moves to that page’s title. The footer also links to **Hub status** and **Doctor**. Below 1024 px, the bottom bar contains **Home**, **Services**, **Agents**, **Activity**, and **More**. The **More** page lists **Jobs**, **Maintenance**, the jump box, **Appearance**, the dashboard version, **Changes**, **Hub status**, **Hub settings**, **Access**, **Collectors**, and **Doctor**. The jump box also sits in the top bar from 640 px. A System or Condition page belongs to **Fleet** in the top bar and to **Home** in the bottom bar. **Jobs**, **Maintenance**, **Hub status**, **Hub settings**, **Access**, **Collectors**, and **Doctor** mark **More** in the bottom bar. **Hub status**, **Hub settings**, **Access**, **Collectors**, and **Doctor** also mark the **More** button in the top bar.

The jump box loads the name index on first focus. When you focus it again, it reloads the index only if the cached copy is at least a minute old. It returns up to ten matches. Within each kind, a match at the start of a name comes first.

- **Systems** include retained history for unpaired Systems.
- **Services** come from paired Systems.
- **Projects** require a request in the last 30 days.
- **Sessions** require transcript activity in the last 30 days. Search uses the start of the Session ID.

## Fleet board

From 1024 px, `/` shows **Fleet**. It uses the same snapshot rules and counts as Home below 1024 px.

The first line gives each count against its whole: Systems reporting, with those asleep, not heard from, and without a Report; Services down, up, unknown, and last known; jobs failing, overdue, passed, not run yet, and unknown; and, once the browser’s time zone is known, Sessions running. A running Session had a request in the last five minutes. Failing alert delivery appears below the counts with a link to **Hub status**.

Open alerts, then warnings, follow on a line each. Notes and Service restarted notes never appear there, and a day with none shows no band. Each line names the Condition, subject, and System. A job’s line gives its last success or **No successful run recorded**. It says **Last success unavailable** when neither the latest Report’s runs nor the run history can show it. [A dropped result](#a-dropped-result) explains when that happens. Other lines give how long the Condition has been open. The line opens the evidence:

| Condition | Action | Destination |
| --- | --- | --- |
| Job failing or Job overdue | **View runs** | `/jobs?system=<system>&job=<job>` |
| Service down | **View checks** | The Service page |
| Any other | **View Condition** | The Condition page |

The board shows up to 8 lines and counts the rest. **Show all** adds `exceptions=all` to the address. **Systems** has one row per paired System in name order. Each row shows the worst open level in words, Last seen, CPU over six hours with the newest reading, memory, the Disk meter’s mount, Services and jobs by state, and up to three projects with a running Session. Only a CPU Condition colors the CPU trace, and only a memory or Low disk Condition colors its meter. A failing job marks the row’s status and **Jobs**, not the trace. A reading older than two minutes is muted and dated. A System asleep or never heard from says so across the three Vitals columns. **Healthy** needs a current Report and every Service known.

**Systems** and **Trends** above the rows switch the view. **Systems** is the default. **Trends** adds `view=trends` to the address and keeps the same paired Systems, counts, and exceptions. Each System gets one lane on a shared six-hour axis, with CPU busy above its agent Session bars, in a row for each Harness. **Latest** shows the newest CPU reading and its age when stale. A Session that began before the six hours starts at the left edge. Hatching marks missing Reports. Shading with a moon marks only the time since a sleeping System was last heard from, so earlier gaps stay hatched. A drag across a lane, or the arrow keys on it, pins a moment across every lane. The card under the lanes lists the Sessions running then and the pinned System’s Vitals, and links to Activity for the changes near it. The address keeps `pin` and `pinOn`. A pin outside the six hours is ignored, and switching back to **Systems** clears it. Overlap shows what ran together, not what caused the load.

Three frames follow:

| Frame | Shows | Limit |
| --- | --- | --- |
| **Agent work** | Today’s list-price cost since local midnight, what is usually spent by now, and the costliest projects. A partly priced amount reads **At least**, and an unpriced one reads **No list price**. | 6 projects, then the rest summed. **All agent work** opens Agents. |
| **Latest runs** | Each recorded job’s latest outcome, failing first, each opening **View runs**. **Run unavailable** marks a job whose [result was dropped](#a-dropped-result) and whose latest run the history cannot show. | 8 jobs, then a count and **Show all jobs**. |
| **Disk outlook** | Each mount’s use and an estimate of when it reaches the Hub’s next Low disk limit, fitted to up to seven days. | 6 mounts, then a count. **Show all** adds `disks=all`. |

## Home and System tiles

The Hub sets each [Condition level](conditions.md). The worst open level on a paired System determines the fleet verdict. Notes alone leave the verdict clear. With no alert or warning open, the verdict calls the fleet healthy only when every Service on a paired System counts as up. Otherwise it gives the unknown count, such as "1 of 1 Services is unknown", and the card's edge is muted instead of green. Unknown is coverage, not a Condition, so it raises no level. The header counts the open alerts, warnings and notes beside their marks on every page. With no alert or warning open, it says **No alerts or warnings** and makes no claim about health, because it doesn't read Service coverage. Home's verdict says whether the fleet is healthy. The header waits for a Report before it shows the counts. A failed refresh keeps the counts and the **Services** badge from the last successful read, and the line above the page gives that read's time. A failed first read leaves them blank.

**Needs attention** leads with the most urgent open Condition. Within a level, the newest comes first. Up to five additional entries appear before the expansion link. When no alert or warning is open, the card can still show notes and the last recovery.

| Indicator | Meaning |
| --- | --- |
| Systems awake | The Hub heard from the System within two minutes. |
| Last seen | The Hub received contact, which can include a rejected Report or transcript upload. |
| Crossed-out bell | The remaining silence replaces the age of the last contact. |
| Moon | The System appears asleep. An open warning or alert still counts. |
| A count followed by `?` | Some evidence is old or unknown. |
| CPU line | The last six hours, the same window as the Fleet rows and **Trends**. |
| Break in the CPU line | The Hub has no Vitals for that interval. |
| Disk meter | The mount with the worst Low disk Condition, otherwise the fullest mount. |

A tile states a System's status by the same rule as its Fleet row. It names the worst open alert or warning first. Otherwise it says **No Report yet**, **Asleep** with how long the System has been quiet, **Not reporting** when the Hub has not heard from it within two minutes or holds no Vitals from it, or the count of unknown Services, such as **1 Service unknown**. **Healthy** needs a current Report and every Service known. A tile for a System that is no longer paired says **Unpaired**.

Home shows the newest five groups of changes from the past 24 hours. It also shows up to six jobs before the expansion link. The [history reference](dashboard-history.md) explains why Activity can show more changes.

Fleet and Home hide unpaired Systems by default. Adding `?unpaired` shows their retained history separately. A `/systems` bookmark opens `/` and keeps `?unpaired`. Their Conditions do not affect the fleet verdict. Archived agent work can still contribute to the [Agents totals](dashboard-sessions.md).

## Service status and availability

The Services list includes recorded Services on paired Systems. A forgotten Service stays in the list while a Service down Condition or Service restarted note is open.

Each row shows a status word and a mark, and **View checks** names where the row's link goes. On a phone, a long System name or version wraps. An available update appears under the installed version as **Update** and the new version. The first applicable row in this table determines the status.

| Status | Evidence |
| --- | --- |
| Down | A Service down Condition is open. |
| Up | The Hub heard from the System within two minutes. Its checks arrived no more than two hours before Last seen. At least one check exists, and all checks pass. |
| Last known up | The System is asleep, and the checks it last sent for this Service include at least one, all passing. Those checks arrived no more than two hours before Last seen, however long ago that was. The row says when those checks arrived. |
| Unknown | The available evidence cannot establish any of the states above. |

A Service restarted note never changes the status. While the note is open, the row adds **Restarted** and the latest stop's time beside the status, and the **Restarted** filter finds the Service.

The **Services** badge counts down Services and hides at zero. A restart never adds to it, however often it happens. Home’s **Services up** figure includes up and last known up Services, so it can include a restarted Service with passing checks. An open Service down Condition always excludes the Service. Beside the figure, Home counts the Services that are neither up nor down as unknown.

The **Restarted** and **Updates** filters overlap the status filters. A restart or an available update leaves the status unchanged. The list puts down Services first, then remaining Services with updates, then up and unknown Services. A restart adds no priority. The URL keeps the `status` and `system` selections. A Service opened from a filtered list carries them beside `from=services`, so **‹ Services** on the Service page returns to the same filters.

**Filter** opens a dialog with two groups, **Status** and **System**. Each status count includes Services on the selected Systems. Each System count includes Services with any selected status. An empty group imposes no restriction. Counts include zero. **Show** gives the total for the current draft and applies it when pressed.

**Cancel**, Escape, a press outside the dialog, or a swipe down on a phone discards the draft. Each applied filter has a remove button above the list. Two or more filters add **Clear all**. When you remove a filter with the keyboard, focus moves to the next filter or, at the end, the previous one. When none remain, focus returns to **Filter**. Back restores the previous filters. If the dialog is open, its choices follow the restored filters.

The link above a Service’s name leads back to the page it was opened from, if that was **Activity**, **Services**, or **Maintenance**. Otherwise it leads to **Services**. The address keeps `from` and the view, so a refresh or a shared link has the same way back. A Service page shows the same evidence at every width: each check with its time, the supervisor and unit, the installed version and upstream, the available update, and a failed upstream check with its last success. A wide screen keeps it in a side panel. A phone shows it under the title. Versions and upstreams appear in monospace as literals.

### Availability

The percentage covers time with evidence since the Hub first saw the Service, up to 90 days. The denominator includes intervals with Vitals and known downtime. Overlapping stops and Service down intervals count once. A gap with neither kind of evidence contributes no time.

If a Service resumed at an unknown time, the estimate counts downtime until the next five-minute interval with Vitals. Without further readings, it uses the end of the day or the current time, whichever comes first.

The percentage and stop counts cover up to 90 days. The strip below them shows local calendar days. Phones label the strip **Daily history · last 30 days**. Wider screens show 90 days. Days before the first observation stay blank.

The `stop` parameter selects a stop and its surrounding Vitals. Without a matching selection, the page uses the newest stop. Stop times use the System clock. Version changes and upstream checks use the Hub clock. The first observed installed version establishes a baseline. After the provisioner forgets a Service, a saved link can still open its retained stops and Service down history.

See [Service stops](conditions.md#services) for what the Collector can observe.

## Job history

The list orders failing jobs before overdue jobs. **Run history** is a strip of up to 14 entries, oldest first. An entry is a run or a missed scheduled time. The selected job’s label counts them apart, such as **Last 13 runs · 1 missed**. A run can count for a scheduled time if it starts before the next scheduled time or the end of the grace period, whichever comes later.

`/jobs?system=<system>&job=<job>` selects one job on one System, which **View runs** opens. Job names can repeat across Systems, so the address names both. The selected job shows its actual runs, newest first: at most 14, each with its start, outcome, duration, and exit status. A scheduled time with no run appears only in the strip, never as a run. **Next due** follows the schedule, so a retry does not move it. While Job overdue is open, the job shows its **Deadline** instead. **Latest run** for an overdue job that is not failing shows its last success, **Last success unavailable**, or **No run recorded**. For a job that is both failing and overdue, it shows the failed latest run. When the Hub’s run history holds no run from the System, its earlier runs are unknown, although the Hub can still know a job’s latest run. The page then lists no runs and says so. A run in the history of any job on the System makes the history known, including a run of a forgotten job. The page does not list the forgotten job. When the System is not paired or records no job of that name, the page says so and links to the same name on other Systems. Selecting a job on the page moves keyboard focus to its heading, and **Show all jobs** or Back returns focus to the job in the list, or to the page’s title if the job is not there. Bare `/jobs` lists every job with nothing selected, as does an address that does not name both a valid System and a job.

### A dropped result

The Hub drops the latest results of a System’s jobs when they are too large for a Report. It keeps the run history. Every page then names the same run for a job, by these rules:

| The run history holds | The page shows |
| --- | --- |
| A run of the job | The newest one, with its time. It can be older than the job’s real latest run. |
| A newest run that passed, for a job with Job failing open | The latest run as unavailable, because that run is not the one that failed. |
| No run of the job | The latest run as unavailable. |

The last success is the newest run in the history that passed, or unavailable when there is none.

The Hub keeps a job’s older result when it cannot read the latest one, or when the System’s clock stepped back and a Report claims an earlier time than the one the Hub holds. The page then shows whichever run started later, the kept one or the newest in the history, by the same rules. A job that was forgotten and recorded again shows its newest run from the history until it next runs.

An open Condition still decides whether the job is failing or overdue. A failed run from the history does not make a job failing. With no Condition open, the page names that run without the alert mark, and Fleet’s counts include the job as unknown. **Not run yet**, **No run recorded**, and **Never succeeded** appear only when the job’s latest results were not dropped and the history holds no such run.

### Missed times

The strip can show a missed time without an open Job overdue Condition. The Hub evaluates overdue work using awake time. The strip compares scheduled times with reported runs. [Job Conditions](conditions.md#jobs) define the difference between failing and overdue.

## Maintenance evidence

Maintenance lists pending packages, security updates, reboot requirements, and available Service updates for paired Systems. Security updates appear first. A failed or stale package check leaves previous results in place. A card for a failed check says how long ago it failed and why.

Each card names its System as a link to the System page. Installed and available versions appear as literals, with the available version labeled **Update**. A Service update links to that Service's page on the System. **Security update** and **Reboot pending** are facts in neutral ink. The Hub sets their urgency, and an open Condition shows its level with the other actionable Conditions.

**Up to date** requires no pending work and current checks for all package sources. Each check must have succeeded within a day using metadata no older than seven days.

At note level, Pending update and Reboot required appear on Maintenance. At warning or alert level, they also appear with other actionable Conditions. Service restarted notes belong on Services. These choices keep routine work out of **Needs attention**.

## Hub operations and capacity

**Hub status** combines evidence about listening, database access, intake, Session insight, stored totals, Conditions, delivery, upstream checks, prices, and retention.

- **Hub silent** means the latest sign of life exceeded the expected interval. The page reports overall silence once. **Intake** then reads **Unknown**, because a silent Hub cannot notice a System going stale. It counts the paired Systems with an open Stale System Condition, which a silent Hub no longer updates. The Listening check can also warn while other work continues.
- **Systems and Collectors** lists contact times, versions, clock offsets, transcript queues, problem Reports, and up to three pending Pairing codes. **View all Pairing codes** opens **Collectors**, and so does **View Collectors** on **Intake**.
- **Session insight** lists up to three failed generations and the remaining count. **Storage** includes the five largest tables and the archive size.
- **Details** shows Condition evaluations and migrations. A Hub without a runtime status table leaves some checks unknown.

Each part's state appears as a word beside its mark: **Current**, **Needs a look**, or **Unknown**. The verdict beside the title takes the same marks.

**Hub settings** has six sections: **Delivery**, **Condition limits**, **Prices**, **Retention and storage**, **Timer passes**, and **Startup**. Each has its own address, `delivery`, `limits`, `prices`, `retention`, `passes`, or `startup`. From 1024 px, the section stands beside the navigation, and an address without one shows **Delivery**. Below 1024 px, that address lists the sections, and each section is a page. Beside each value, a label names its source: **Built-in**, **hub.toml**, **Flag**, **Environment**, or **Unknown**. Pass states use the Hub status judgments. While the Hub is silent, delivery and each pass read **Unknown**.

### Delivery

**Delivery** lists the one ntfy channel. `item=channel` opens it. From 1024 px it is always open beside the list. Below 1024 px it opens as a page.

| State | Meaning |
| --- | --- |
| **Current** | The latest messages got through, or none was due |
| **Failing** | Messages have not got through for 10 minutes |
| **Cannot send** | The Hub’s System [cannot read a stored secret](../troubleshooting/README.md#the-hub-cannot-read-the-topic-or-token) |
| **Off** | Somebody turned delivery off, and the channel is kept |
| **Not set up** | There is no channel |

The page shows the server and the dashboard address in use. It shows only whether a topic and a token are set or in a file on the Hub’s System. The labels are those of a [Condition limit](#condition-limits). A new topic or token is hidden as you type. If you leave the page and come back, it says that one is entered and leaves the field empty. A draft stays in the page’s memory until it is reloaded or applied. It never enters the address or the browser’s storage.

**Delivery** says **Needs a look** while a stored change is pending or `[delivery]` in `hub.toml` has values without effect.

### Prices

**Prices** lists the price source and each model that Sessions used, most requests first. `item` opens one: `source`, or `model~` and the model’s id. From 1024 px it opens beside the list, which shows the source without an `item`. Below 1024 px it opens as a page.

| In the list | Meaning |
| --- | --- |
| **Price list current** | The latest fetch succeeded. **Fetching off** and **Price list needs a look** take its place. It says nothing of a price change. |
| **Active** | The latest stored change is in use. It shows while totals are recalculating. |
| **Session totals recalculating** | How many Sessions’ stored totals already follow the latest price. Other pages can show costs at earlier prices until it finishes. |
| **Unpriced** | No source has a price for the model today |
| **Fetched**, **Bundled** | Where the price comes from when nothing overrides it |

A model shows its history by UTC day, with one lane for each source in each prompt tier. A bar with a solid foot is the price in use. An outlined bar is outranked by a source above it. A dashed bar is a draft. The history covers at least 45 days and every override. A line under it counts prices that ended earlier.

An [approved browser](../hosting/approve-devices.md) can [add, change, and remove overrides](../sessions/prices.md#add-a-dated-override) and choose the source. If somebody removes an override that this browser has a draft of, the model lists the draft with **Take it out**. The labels are those of a [Condition limit](#condition-limits). **Prices** says **Needs a look** while a stored change is pending, a fetch needs one, or the startup inputs have values without effect.

### Retention and storage

**Retention and storage** lists the two [retention windows](configuration.md#retention-windows), the windows that are fixed, and the size of the database. `item` opens a window: `raw` or `rollups`. From 1024 px it opens beside the list, which shows **Raw Vitals** without an `item`. Below 1024 px it opens as a page.

Each bar counts what is held from one day of raw Vitals or one week of rollups, back from now. A long window draws one bar for each 4 or 13 weeks. A bar that a cutoff falls in is split there.

| Bar | Meaning |
| --- | --- |
| Solid | Kept |
| Hatched with a dashed edge | A draft would delete it |
| Hatched with a solid edge | It is past the active window, and the next prune deletes it |
| Empty | Nothing is kept from that time. With a dashed edge, a draft would make room for it. |

An [approved browser](../hosting/approve-devices.md) can [change a window](../dashboard/change-retention.md). The Hub counts what a shorter one would delete. The counts can be confirmed for 10 minutes. The labels are those of a [Condition limit](#condition-limits). **Retention and storage** says **Needs a look** while a stored change is pending.

### Condition limits

**Condition limits** lists six kinds. `item` opens one: `disk`, `cpu`, `memory`, `clock`, `process`, or `updates`. From 1024 px it opens beside the list, which shows **Disk** without an `item`. Below 1024 px it opens as a page. `system=<name>` shows the limits of one System beside the fleet default.

A stored limit shows its [origin](../glossary.md#hub-settings) instead of a source.

| Label | Meaning |
| --- | --- |
| **Set by** a name | A device, a client, or the local CLI set it on that date. |
| **Initial value from** a name | A manager’s configuration document gave it, and nobody has edited it. |
| **Imported** | It came from startup configuration during an upgrade. That is `hub.toml`, or for prices also a flag or an environment variable. |
| **Managed by** a name | That manager has locked it. It has no field. |
| **Stored** | A pending change has replaced the origin of the value in use. |
| A dashed label, **not applied** | This browser has a draft. Only this browser sees it. |

The list names up to two Systems for each kind and counts the rest. Other Systems are counted over paired Systems. **Condition limits** says **Needs a look** while a stored change is pending or `[conditions]` in `hub.toml` has values without effect.

On the scale for **Disk** and **Clock offset**, a bracket runs from each level back to where it recovers. A dashed mark is a draft, or a stored change that is still pending. While one shows, a line marks the value in use.

A change names the version of the limits that the page shows, so the Hub refuses it if any limit changed after the page read them. Once the page shows what changed, you can apply the draft. Drafts are kept in the page’s memory until it is reloaded.

**Doctor** defaults to `statistic=max_requests` and `range=30d`. Other range values are `7d` and `1y`. Capacity levels do not change System health or send alerts. **‹ All measurements** on a measurement keeps the range and returns to that measurement's row under **Other measurements**, with keyboard focus on the row. Opening a measurement moves keyboard focus to its heading.

See [Hub runtime status](../dashboard/check-the-hub.md#find-where-data-stopped) for timing rules and [Doctor](../dashboard/check-the-hub.md#check-capacity-in-doctor) for interpreting the history.

## Collectors

**Collectors** lists every paired System, every Pairing code waiting, every unpaired System whose history the Hub kept, and every purged System whose transcripts it kept. The summary counts each group. From 1024 px, the list sits beside an inspector for the selected Collector. Below 1024 px, selecting a Collector opens it in place of the list, and **‹ Collectors** returns focus to its row. The `system` parameter keeps the selection, so Back and shared links restore it. Without it, desktop selects the first Collector of the first group.

| Group | A System belongs here when |
| --- | --- |
| **Needs a look** | The Hub's Stale System Condition is open (**Stale for** the time since the Hub raised it), no Report has been accepted since pairing (**Awaiting first Report**), or Reports rejected is open |
| **Pairing codes for new Systems** | A code is waiting for a System that holds no token. A row shows the System's name, whether it is new, unpaired with its history kept, or purged with its transcripts kept, and when the code expires, never the code. Select it to open that System |
| **Reporting** | The Hub accepted a Report in the last 2 minutes (**Reporting**), or the System has gone quiet and the Hub has not judged it stale (**Quiet since**), as within the stale limit or during the Hub's hold after its own outage |
| **Likely asleep** | The System reports that it sleeps and has been quiet for 2 minutes. The row says **Inferred: it sleeps** |
| **Unpaired, history kept** | The System holds no token, no code waits for it, and the Hub kept its history |
| **Purged, transcripts kept** | The Hub holds transcripts of the System and nothing else, whichever release purged it. A row shows their size as stored, compressed, and how many Sessions still count on **Agents** |

The first match wins in that order, so a stale System that sleeps reads as stale. A code that replaces a current pairing appears as **Replacement code waiting** in that System's inspector, where the current token works until the code is redeemed. The System's row shows it too, unless its Reports are rejected or the pairing awaits its first accepted Report.

The inspector shows the pairing's steps: **Paired**, **First accepted Report**, **Last accepted Report**, and any waiting replacement code. Then it shows the Collector's version and platform, **Last seen**, the clock offset and when the Hub measured it, and the transcripts waiting on the System. **Unknown: paired before the Hub recorded it** marks a pairing that sent an accepted Report before the Hub began recording first Reports. A pairing made before the Hub measured clock offsets shows it once the Hub heard from it at all, because only **Last seen** covers that time. **Last seen** also moves on a rejected Report or a transcript upload, so it never counts as an accepted Report. When Reports are rejected, the inspector gives the latest reason and **View intake** opens **Hub status**.

For an unpaired System, the inspector shows who [unpaired](../hosting/maintenance.md#retire-a-system) it and when, and the first and last day of its Vitals. For a purged one, it shows who purged it and when, and what is still kept. **Not recorded** means that no change record says.

Under the facts, **Collector process** graphs the Collector's own use, not the whole System's Vitals. **CPU** is in percent of all the System's cores, as the Collector measures its process. **Resident memory** is in MiB. Both lanes share one time axis. The solid or dashed line is each bucket's average, and the dotted line is the highest sample in the bucket. Beside each lane, **latest sample** gives the newest raw reading, with its age once it is over 2 minutes old.

The `range` parameter accepts the System page's ranges, `6h`, `12h` (the default), `24h`, `7d`, `30d`, and `1y`, and keeps the choice when another Collector is selected. Buckets are 5 minutes wide up to 7 days. Over 30 days they are 3 hours and over 1 year one day, on the viewer's clock. A bucket with no Report breaks both lines under the **No Reports** hatch, never a zero. For a System that sleeps and has gone quiet, only the time since its last Report reads as asleep. A Collector whose Reports the Hub never accepted shows **No accepted samples yet.**

An [approved browser](../hosting/approve-devices.md) also gets controls. Any other browser sees none of them.

| Control | Where | What it does |
| --- | --- | --- |
| **Issue code for a new System** | The page header | [Issues a code](../collectors/pair.md#issue-a-code-without-the-hubs-command-line) by System name |
| **Issue replacement code**, **Issue Pairing code**, **Issue another code** | After the pairing's steps | Issues a code for the selected System and replaces any code that waits for it |
| **Show code** | In the same place, while a code that this page issued waits | Opens the code again |
| **Withdraw code** | Beside it, and in the code's dialog, while a code waits | Asks once, then [ends that code](../collectors/pair.md#withdraw-a-code) and leaves the System's token alone |
| **Unpair**, with the System's name | Last in a paired System's inspector | Asks once, then [ends the pairing](../hosting/maintenance.md#unpair-without-the-hubs-command-line). The System stays selected, now under **Unpaired, history kept** |
| **Purge**, with the System's name, or **Delete its transcripts** | At the foot of an unpaired or a purged System's inspector | Counts what goes and what stays, asks once, then [purges the System](../dashboard/purge-a-system.md) |

A new code opens in a dialog, with the command to run and how long it works. Only **Done** or Escape closes it. The page that issued it keeps the code while it waits, even after you select another System, and **Show code** opens it again. The page never puts it in the address or in the browser's storage. When the code is used, replaced, withdrawn, or expires, the page drops it. The open dialog says which, or else a notice does.

While a purge runs, every browser that opens the System sees **Purging** with its name, and the page reads it again every 2 seconds. A page that is open when the purge ends says so in a notice. For a day after it was asked for, the inspector tells a purge that failed, and keeps a System that a purge left nothing of.

With no System paired, no code waiting, no unpaired System with history, and none with kept transcripts, the page shows the first-setup drawing with a link to the pairing guide.

## Appearance

Choose **System**, **Light**, or **Dark** under **Appearance** in **More**. The browser keeps the choice for the dashboard’s address on that device, and the page applies it before its first frame.

| Choice | Stored value | Theme |
| --- | --- | --- |
| **System**, the default | `system`, none, or an unknown value | Follows the device’s light or dark setting, including changes while the page is open |
| **Light** | `light` | Daylight |
| **Dark** | `dark` | Dusk |

The value is under the `heimdall:appearance` key in the browser’s local storage. If the browser blocks storage, the page follows the device. A choice made while storage is blocked applies to the open page only, and **More** says so. Without JavaScript the page shows Dusk. A change in one tab applies to the other open tabs. **Reload** and **Update** keep the choice. The header keeps its plum colors in both themes. The phone tab bar is plum in Dusk. In Daylight it uses the page’s warm white surface, and the current tab is bolder with a heavier icon.

## What this browser can change

Each page load asks the Hub once whether this browser is an [approved device](../glossary.md#authority-to-change-hub-state), and again after a change. While the Hub does not answer, a visible page asks every 30 seconds and its controls stay disabled. An open question or editor gives the reason and sends no change.

The browser keeps the names of the [operations](http.md#approval-endpoints) it could use last under `heimdall:operations` in local storage, so an approved page has its final layout from the first frame. The names give no authority. No page script can read the device’s token.

**Changes** under **More** says what this browser may do.

| Text | Meaning |
| --- | --- |
| **Read only on this device** | It is not approved. **Approve** opens the form. |
| **Allowed on this device** | It is an approved device. |
| **No longer approved: read only** | It was revoked. |
| **Can’t reach the Hub right now** | The Hub did not answer, so nothing can be changed. The page does not guess whether the browser is approved. |
| **Needs a newer Hub** | The Hub predates changes from the dashboard. |

**Access** shows a last use within the hour as **In the last hour**, because the Hub stores a use at most once an hour.

| Control | Where it appears |
| --- | --- |
| **Silence alerts**, or **Change silence** while one holds | In the header of a paired System, on every tab. **Clear silence now** is in the dialog of a silence that holds. |
| **Change** and the name of a kind of limit | In that kind of [Condition limit](#condition-limits), unless no limit of that kind can be edited, for the fleet or on any paired System, or a change is still pending. With one System chosen, only its own limits count. |
| **Set up delivery**, **Change channel**, or **Change dashboard address** | In the [ntfy channel](#delivery), unless every value is managed or a change is still pending |
| **Turn delivery off**, **Turn delivery on** | In the ntfy channel, unless a manager holds whether delivery is on |
| **Change price source** | In the [price source](#prices), unless a manager holds it or a change of prices is still pending |
| **Add an override** | In each model under **Prices** that an override can name, unless a change of prices is still pending |
| **Change** | Beside each override that no manager holds, unless a change of prices is still pending. The form also has **Remove this override**. |
| **Change** | In each [retention window](#retention-and-storage) that no manager holds, unless a change to it is still pending |
| **Price another model** | Above the list of models under **Prices** |
| **Release** | Beside each managed setting, for an approved device |
| **Send test message** | On the **Delivery** card of **Hub settings** while delivery is on |

Under the header, every browser reads whether a silence holds, until when, and who set it. The end that the dialog shows follows the dashboard server’s clock, not the device’s. If a silence ends, is cleared, or is replaced while the dialog is open, the dialog says so, shows what holds now, and keeps what was typed.

## Page refresh and build updates

| Event | Behavior |
| --- | --- |
| Visible page, every 15 seconds | The dashboard reads the page again unless another load is running. Once a [Session](dashboard-sessions.md#refresh-lag) stops running, only the counts and navigation around it refresh. If the Session’s last read failed, each refresh reads it until a read succeeds. |
| A page’s address changes as it opens | If that cuts off the page’s read, the dashboard reads the page again at once. |
| Hidden page becomes visible | The dashboard resumes data refresh and checks the build. A different build triggers a reload. |
| Visible page, on load and every minute | The browser checks the server’s build. A change offers **New version ready** and **Reload**. **More** also offers **Update** beside the dashboard version. |
| A script fails to load | A confirmed build change can trigger one reload per minute. If the server is unreachable, the page shows the error. |
| A refresh fails | The page keeps its readings, header counts, navigation, and open panels. A line above it says **Couldn’t refresh this page** with the time of the oldest readings on the page and **Retry**. The line also appears when only the header’s reads fail. The next refresh that succeeds removes the line, and so does opening a page once reads succeed again. After **Retry** succeeds, keyboard focus moves to the page’s title. Another System, range, or item opened while reads fail has no readings to keep, so it shows **Couldn’t load this page**. So does the landing page when the window crosses 1024 px while reads fail, because the layout it switches to was not read. |

Each path has its own browser title, such as **Jobs · Heimdall** or **dev-db on server-1 · Heimdall**. The landing page is **Heimdall**. When the path changes, keyboard focus moves to the title of the page that opens, and Back does the same. This includes links in the top bar, the bottom bar, and the footer. Focus stays on a link inside the page if you followed it and it is still on screen, as the sections of **Hub settings** are from 1024 px. If you are in the top bar’s jump box when a slow page arrives, focus stays there. A filter, range, tab, or item in the rest of the address does not change the browser title.

Navigation that takes over 150 milliseconds shows a progress line and dims the previous page. Background reads leave the page interactive. The installed web app has no service worker for offline use.

## Empty fleet and error pages

A drawing of the bridge keeper marks a page that has no readings to show, and stands in for the readings of paired Systems that have not reported. The heading and text carry the meaning. An empty filter result, a failed refresh, and an open Condition stay plain text on the page. Failing alert delivery stays a line beside the drawing on **Fleet** and **Home**, with a link to **Hub status**.

| Condition | Page | Actions |
| --- | --- | --- |
| No System is paired and the Hub keeps no history | **Welcome to Heimdall** on **Fleet** and **Home** | **View setup guide** opens the pairing guide. |
| No System is paired, and unpaired Systems left history | **No Systems paired** on **Fleet** and **Home** | **View saved history** opens **Activity**. **Pair a System** opens the pairing guide. |
| No paired System has sent a first Report | **Waiting for the first Report** above the Systems on **Fleet** and in place of the verdict on **Home** | **View** with the System’s name opens its page when only one is paired. **Check the Collector** opens the troubleshooting guide. |
| A paired System has not sent a first Report | **Waiting for the first Report** on that System’s page | **Check the Collector** opens the troubleshooting guide. |
| No page, System, Service, Condition, project, or Session matches the address | **Page not found** or the missing item, with HTTP status 404 | **Go to overview** opens `/`. |
| A page’s first read fails, another System, range, or item is opened while reads fail, or a Condition’s address does not end in an occurrence number of up to 18 digits | **Couldn’t load this page**, with HTTP status 500 from the server, inside the usual navigation | **Try again** reads the page again. **Troubleshoot the dashboard** opens the troubleshooting guide. **Error details** shows the error. |

The guides open in the public Heimdall repository. The dashboard has no sign-in page.

## HTTP behavior

Reading the dashboard needs no login. Keep its pages and APIs on a [private network](../hosting/README.md). A browser needs [approval](http.md#operator-api) to change Hub state. The [HTTP reference](http.md#dashboard-reads) lists the read endpoints, the [MCP server](http.md#mcp-server), and the [health check](http.md#health).

The default HTML cache policy is `no-cache`. Error responses use `no-store`. The version endpoint returns the build ID and release without caching. The HTTP idle timeout is 60 seconds. The database statement timeout is 30 seconds.
