# Use the dashboard

Start on the landing page to see which Systems need attention and what work is running. From 1024 px it is **Fleet**, with a row per System. On a narrower screen it is **Home**, a short briefing with the bottom tabs. If this is your first visit, [connect a Collector](../getting-started/README.md) before you look for readings.

## Choose a task

| Question | Where to start |
| --- | --- |
| Why did a build take longer than usual? | [Compare CPU and Sessions in Activity](investigate-load.md) |
| Did a Service recover? | [Inspect checks and stops](services-and-jobs.md#check-a-service) |
| Did last night’s backup run? | [Check the latest run and the next deadline](services-and-jobs.md#check-a-scheduled-job) |
| Which updates can wait? | [Plan maintenance](services-and-jobs.md#plan-maintenance) |
| Which project or model accounts for today’s estimate? | [Trace list-price cost to a Session](session-costs.md) |
| Have Collectors stopped reporting? | [Check Hub intake and processing](check-the-hub.md) |
| Did a new System pair and send its first Report? | [Check a Collector's pairing](check-the-hub.md#check-a-collectors-pairing) |
| How do I change when a warning or an alert appears? | [Change a Condition limit](change-a-limit.md) |
| How do I keep history for longer, or for less time? | [Change how long history is kept](change-retention.md) |
| How do I delete a retired System’s history? | [Purge a retired System](purge-a-system.md) |
| Can the Hub keep up with the archive? | [Read Doctor](check-the-hub.md#check-capacity-in-doctor) |

## Read the fleet verdict

1. On **Fleet** or **Home**, check whether the Hub has heard from the paired Systems. A System with **No Report yet** has no readings to assess.
2. On **Fleet**, read the alerts and warnings under the counts. On **Home**, look under **Needs attention**. An alert calls for action now. A warning calls for action this week. Notes alone leave the System healthy. Home calls the fleet healthy only when every Service counts as up, using a sleeping System's last known checks. When any Service is neither up nor down, Home says how many are unknown.
3. Open the highest priority Condition. On **Fleet**, its line leads to the evidence: **View runs**, **View checks**, or **View Condition**. Read the evidence, the time of the last observation, and the suggested next step.
4. After you take action on the System, check for a new reading. Open **Activity** to confirm when the Hub cleared the Condition.

A silence pauses alert delivery for a System. Its Conditions stay visible. If messages stop arriving, check **Hub status** for delivery errors.

## Recover when a page can’t refresh

1. If a line above the page says **Couldn’t refresh this page**, read the time after **Last updated at**. The oldest readings below it are from that time.
2. Select **Retry**, or wait for the next refresh. The line goes away when a read succeeds. If you selected **Retry** from the keyboard, focus moves to the page’s title.
3. If a page says **Couldn’t load this page**, select **Try again**. If you selected it from the keyboard, focus moves to the title of the page that opens. If it fails again, open **Error details** and follow [Troubleshoot Heimdall](../troubleshooting/README.md#the-dashboard-cannot-read-the-database).

If a System’s page says **Waiting for the first Report**, the Hub has paired that System but has no Report from it. **Fleet** says so while no paired System has reported. On each such System, run `heimdall-collector service status`.

## Find a System or Session

From 640 px, press `/` outside an input field to focus the search box. On a phone, open **More** and use **Jump to**.

Type a System, Service, or project name, or the start of a Session ID. The arrow keys move between matches. Enter opens a match. Escape clears the search.

If the search omits older work, open the System’s history. To find a retired System, show unpaired Systems below the paired list on **Fleet** or **Home**.

## Choose light or dark

1. Open **More**. From 1024 px it is the button with three dots at the end of the top bar. On a narrower screen it is the last tab.
2. Under **Appearance**, choose **System** to follow the device, or **Light** or **Dark** to keep one theme.

The dashboard keeps the choice in this browser only. Another device or browser starts at **System**.

See the [dashboard reference](../reference/dashboard.md) for page addresses, counts, refresh intervals, appearance, and saved views.

[Heimdall user guide](../README.md)
