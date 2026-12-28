# Dashboard history and charts

The dashboard shows recent changes on Home below 1024 px, fleet history on Activity, and detailed measurements on each System. The [slow build guide](../dashboard/investigate-load.md) follows a single sample across these views.

## Change lists

| View | Period | Grouping |
| --- | --- | --- |
| Home, **What changed**, below 1024 px | Last 24 hours | Up to five groups across paired Systems. Related changes within ten minutes can share a row. |
| Activity | 24 hours, 7 days by default, or 30 days | Changes on the same System within two minutes of the group’s first change share a row. |
| System, **Activity** | Last 7 days | The same grouping for one System. **Longer ranges and filters** opens Activity with that System selected. |

Home lists versions, stops, and Conditions raised or cleared at warning or alert. The first observed version establishes the baseline. Unknown versions between two known versions do not break the comparison.

For example, three Systems may install the same version and restart within ten minutes. Home can show one rollout. Activity can show a separate line for each System. A Service that remains stopped stays separate from the version change on Home.

Activity includes level changes, Drift, and alert deliveries. It shows recovery times for delivered alerts. It retains unpaired Systems below the paired lanes. On paired Systems, maintenance notes and Service restarted notes appear in their own sections. Changes into or out of a maintenance note still appear in Activity.

The filters apply before grouping. **All** can therefore have fewer lines than the sum of the individual filters. Each kind and System keeps its count, including zero. Each applied filter has a remove button above the axis, and two add **Clear all**. Removing one with the keyboard moves focus to the remaining filter. Removing the last one or using **Clear all** returns focus to the **System** selector. Changes to Harness installs and individual recorded files have no history here.

Each line has three separate targets. Its time pins that moment on the axis. Its subject opens the Condition or the Service. A stop opens the Service with that stop selected, so the page shows the Vitals around it. The System name opens the System. A cleared Condition keeps the level it reached beside **cleared**.

## Activity pins

Each System has a lane with CPU, Session activity, and marks for changes. The dashed CPU line uses the limit the Hub stored. Faint rules continue the ticks across every lane. Hatching marks an axis bucket with no Report. A paired System that sleeps and has been quiet since the Hub last heard from it is shaded with a moon from that contact to now. Earlier gaps stay hatched, even on a System that sleeps. A System with Sessions and no Vitals shows a hatched lane. Session bars sit in a row for each Harness, in the legend’s order, so Harnesses that run at once stay visible together. Any other Harness draws in gray behind the rows. A Session bar can combine adjacent stretches of work from the same Harness. Gaps shorter than 1/720 of the selected range merge into one bar.

| Activity range | CPU average per point |
| --- | --- |
| 24 h | 10 minutes |
| 7 d | 2 hours |
| 30 d | 6 hours |

A drag, arrow key on the lane, change mark, or timestamp in the list can pin a moment. Three kinds of evidence describe that time.

- **Changes** include filtered events within 15 minutes before or after the pin on the selected System.
- **Sessions** include work across the fleet. A Session counts while a stretch is in progress and for five minutes after its last request. Duration and list-price cost cover the whole Session. A phone shows the summary.
- **Vitals** use the newest sample on the selected System at or before the pin, up to 15 minutes earlier. If that sample is missing, the dashboard uses the five-minute rollup that contains the pin, when available.

The card dates each time against the pin. An alert pushed or recovered on another day, or a sample from the day before, names its day, as in **Alert pushed at Sat 00:01** beside a pin at 23:58.

The Activity URL keeps `range`, `kind`, `system`, `pin`, and `pinOn`. The page ignores a pin outside its range. A Condition or Service page opened from Activity adds `from=activity` and the same values to its own URL. Its **‹ Activity** link returns to that range, filter, and pin, and the System keeps its own link. A refresh or a shared link keeps them. Picking another stop on the Service page keeps them too. Without `from=activity`, the Condition page leads back to its System, and the Service page to [Maintenance or Services](dashboard.md#service-status-and-availability). Unknown values fall back as on Activity. Fleet’s [**Trends**](dashboard.md#fleet-board) pins a moment the same way over its six hours. Its card links to Activity over 24 hours, pinned at the same moment, for the changes. The old `/timeline` address forwards to Activity with its System filter. The old `/compare` address opens seven days for `range=7d`, otherwise 24 hours.

## System charts and the inspector

On a wide screen, **Overview** aligns the charts and the inspector. On a phone, **Now**, **Vitals**, and **Sessions** separate those views. **Records** shows what the provisioner recorded, including Services and jobs.

| System range | Chart interval | Selection |
| --- | --- | --- |
| 6 h, 12 h (default), 24 h, 7 d | 5 minutes | An individual sample |
| 30 d | 3 local hours | A bucket of samples |
| 1 y | 1 local day | A bucket of samples |

A sample link opens the shortest range that contains it. The URL keeps `tab`, `range`, `at`, and the viewer’s time zone in `zone`. Switching Systems keeps the range, the tab, and both chart layouts but clears the selection. On phones, the inspector opens in a sheet. **Close** or Escape dismisses it. **Inspect** names the sample time, or the bucket’s span over a long range, that the sheet opens.

### Chart groups and readings

**CPU and memory** starts on one 0–100% chart. CPU busy is a solid line over its low-to-high band, and memory used is a dashed line for its share of the System’s memory. Each resource keeps its own limit line, and only its own Condition colors its trace. **Separate** draws CPU in percent and memory in GiB on charts of their own. **Harness processes** starts with one labelled lane for each Harness, on one scale in cores. **Overlay** draws them on one chart and tells the Harnesses apart by dashes as well as color. A Harness without its own color is gray.

Each group keeps its own choice. The address holds a choice that differs from the default as `cpuMemory=separate` or `harnesses=overlay`, so Back, a refresh, and another System keep it, and changing one group leaves the other group, the pin, and the range alone.

Every chart shares one time axis. Pressing or dragging across a chart moves the line and the readings beside each chart. Releasing pins that time. The line and the time axis’s label stay at the pinned time, even in a gap, while **Inspect** names the sample nearest it. On the time axis, the arrow keys step one bucket. Each reading shows the bucket that holds the time: the CPU average with its low-to-high range, memory in percent and GiB, each Harness’s cores summed over its processes with their count, and how many Sessions had a stretch in those 5 minutes, a single request included. A Harness reads **No process** where none of its processes has a point in the bucket, and **No reading** where its processes were sampled there too seldom to measure. Where the Hub has no reading, a reading says **No Reports**, or **Asleep** only for the time since a sleeping System was last heard from. A dash marks any other bucket without a reading. Earlier gaps stay hatched as missing Reports, even on a System that sleeps. Lines that rise together share a time, not necessarily a cause.

### Short ranges

The CPU and memory charts use five-minute rollups. A single sample can differ from the average on the line. The Harness process chart uses single readings. Where the [raw Vitals window](configuration.md#retention-windows) has ended, it averages each process over the five-minute rollup instead.

The memory list comes from the most recent sample that includes the list, at most two minutes before the selection and from the same boot. If no such sample exists, the section is absent. Shared memory pages can appear in several processes, so adding the rows overstates memory use.

The System’s Session chart distinguishes a clear process match, several possible matches, and no match. A dashed edge indicates ambiguity. An unfilled outline indicates no match. See [how the Hub links processes to Sessions](../insight-reader.md#find-sessions-during-a-cpu-spike).

### Long ranges

The Hub keeps raw Vitals for the [raw Vitals window](configuration.md#retention-windows), 14 days by default. Long ranges use rollups throughout the chart. Buckets start at local clock boundaries, so the first bucket can start before the selected range. A change to daylight saving time can change the length of a local day.

- CPU, memory, and one-minute load show the average and the low-to-high range.
- Agent bars show daily list-price cost by Harness. A three-hour selection distinguishes the cost in the bucket from the day’s cost.
- The busiest eight Harness processes have separate CPU lines. The remaining processes share a total in their own gray lane. The inspector includes CPU-hours and peak resident memory.
- Service changes group by day over 30 days and by week over a year. A Monday starts a new week. The Hub normally removes completed Service stops after 90 days.
- A decrease in the minimum uptime between rollups suggests a reboot. The first rollup can also show a reboot if uptime is under five minutes. Uptime continues during sleep.

## Conditions and disk forecasts

A Condition page describes one occurrence. It keeps the level changes, the reason for each change, and the resulting recovery. A cleared occurrence keeps the level the Hub stored beside **Cleared**. An open occurrence includes a suggested action and the age of its evidence.

**Delivery** lists the alert pushes and recoveries that overlap this occurrence of the Condition, oldest first. If the same Service fails again before the Hub sends a recovery, both occurrences show the shared push and recovery.

The section also shows any active silence on the System. A silence holds delivery only, and the Condition stays visible. If the Hub's sends have failed for at least 10 minutes, the section links to **Hub status**. Without a delivery, a silence, or failed delivery, the section is absent. The page reads the occurrence and this evidence in one snapshot.

Disk history spans seven days. High CPU, High memory, and hot process charts span 24 hours. Dashed lines represent limits stored for that System. A High memory Condition uses recent process evidence while open and evidence at or before recovery after it clears.

The disk forecast fits a straight line to the seven days before the newest reading, regardless of the page range. It estimates when the mount will reach its next limit or fill up at that rate.

| Evidence | Forecast |
| --- | --- |
| Less than a day of readings | No estimate |
| Growth below 1 MiB per day | Not growing |
| At least a year to the next threshold | In over a year |
| A full mount that is still growing | Full now |

[Dashboard reference](dashboard.md) · [Condition rules](conditions.md#system-contact)
