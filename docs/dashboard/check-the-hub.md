# Check Hub processing and capacity

**Hub status** shows whether the Hub is processing data. **Hub settings** shows what the running Hub applied when it started and where each value came from. **Collectors** shows each System's pairing and whether the Hub accepts its Reports. **Doctor** shows how the archive and refresh workload have changed. A fleet can have no open warnings while the Hub has a capacity warning.

## Find where data stopped

Open **More** and select **Hub status**. From 1024 px, **More** is the button with three dots at the end of the top bar, and the footer also links to **Hub status**. On a narrower screen, **More** is the last tab.

1. Check **Listening** and the database status first. If the Hub is silent, check the [Service state and log](../reference/services.md) on the Hub’s System.
2. If one System looks stale, open **Systems and Collectors**. On a phone, expand the tables below the checklist.
3. Locate the System. Check **Last seen**, its clock offset, and any unreadable or oversized parts of its Report.
4. If Vitals are current but Sessions are missing, check whether transcripts are waiting. Compare that backlog with the Hub’s Session insight and stored totals.
5. After correcting the cause, check for a new successful pass. Verify that the expected readings appear on the System page.

A successful dashboard health check only confirms that the dashboard can reach the database. The dashboard can still show stored history when the Hub stops.

If the Collector has a backlog, [check transcript capture](../sessions/capture.md). A running pass is taking too long when it exceeds twice its scheduled interval plus its work budget. For example, a refresh can take up to 70 seconds before this warning appears. A new attempt leaves the previous failure visible until a pass succeeds.

## See what the Hub applied

Open **More** and select **Hub settings**. From 1024 px, one section shows beside the navigation. On a phone, each section opens its own page, and **‹ Hub settings** returns to the list. On **Hub status**, **View settings** under **Alert delivery**, **Conditions**, **Price table**, and **Retention** opens the matching section.

1. Read the line under the title. It names the Hub version and when that Hub started. If the Hub is silent, the page shows the last settings it applied and how long it has recorded nothing.
2. Check the label beside each value. **hub.toml**, **Flag**, and **Environment** mark a value an operator set. **Built-in** marks a default. **Unknown** means the Hub recorded no source, as a Hub older than this page does. A Condition limit, a delivery setting, a price, or a retention window names who set it instead. **Imported** came from startup configuration during an upgrade: `hub.toml`, or for prices also a flag or an environment variable.
3. A navigation entry with a status word, such as **Delivery** with **Failing**, needs a look. **View delivery** opens **Hub status**.
4. Under **Condition limits**, read each row from left to right. A struck built-in value is one that the fleet default replaces. Each System that sets its own value follows on its own line. **Show limits for** narrows the rows to one System and keeps the choice in the address. A line above the rows says if a stored change is still pending, or if `[conditions]` in `hub.toml` [no longer applies](../troubleshooting/README.md#a-condition-limit-in-hubtoml-does-not-apply).
5. Under **Retention and storage**, select **Raw Vitals** or **Five-minute rollups** to see how much of it the Hub holds. An empty bar is a day or a week that nothing is kept from.

The page shows the delivery server’s address, never the ntfy topic or token. It shows the database by its source, never its URL. It shows no file path. Values come from what the Hub recorded in its database, not from any file the dashboard can read. Condition limits, delivery settings, prices, and retention windows change without a restart. Change a limit in [an approved browser](change-a-limit.md) or on [the Hub’s command line](../hub/README.md), and [change delivery](../hub/alerts.md#change-the-channel), [a price](../sessions/prices.md), or [how long history is kept](change-retention.md) the same ways. To change any other value, edit the Hub’s [configuration](../reference/configuration.md) and restart the Hub.

## Check a Collector's pairing

Open **More** and select **Collectors**. The page lists every paired System by what it needs next, then the Pairing codes waiting, the Systems unpaired with their history kept, and the Systems purged with their transcripts kept. An [approved browser](../hosting/approve-devices.md) can also [issue and withdraw codes](../collectors/pair.md#issue-a-code-without-the-hubs-command-line), [unpair a System](../hosting/maintenance.md#unpair-without-the-hubs-command-line), and [purge an unpaired one](purge-a-system.md) here.

1. Check **Needs a look** first. **Stale for** follows the Hub's Stale System Condition. **Awaiting first Report** means the Hub has accepted no Report since the System paired, even if **Last seen** is recent.
2. Select the System to read its pairing steps and facts. On a phone, select it to open it. If its Reports are rejected, read the reason and select **View intake** for the Hub's processing.
3. After you pair a System, find its code under **Pairing codes for new Systems** until the Collector redeems it. Its row then moves to **Needs a look** until the first accepted Report, and then to **Reporting**.
4. To rotate a token, select the paired System and then **Issue replacement code**, or issue one on the Hub’s System. Its inspector says **Replacement code waiting**, and so does its row unless Reports are rejected or the pairing awaits its first accepted Report. The current token keeps working until the Collector redeems the new code. The pairing then starts over and waits for its own first accepted Report.
5. To check that the Collector itself stays light, read **Collector process** under its facts. Choose a range, such as **24 h**. A short spike appears on the dotted **Highest sample** line and barely moves the average. A hatched **No Reports** stretch is time with no Report, not idle time.

**Likely asleep** is an inference from a System that reports that it sleeps and has gone quiet. A System that stays quiet past the Hub's limit moves to **Needs a look**. After the Hub's own outage, it holds stale judgment for 10 minutes while Collectors send what they queued. During that hold a quiet System reads **Quiet since**, not stale.

## Check capacity in Doctor

1. Open **Doctor** under **More** or in the footer.
2. On **Maximum requests per Session**, compare when the current level began with when the Hub last confirmed it. A missed measurement can leave an earlier warning open.
3. Choose **7 days**, **30 days**, or **1 year**. This changes the history. The summary continues to show the latest check.
4. To investigate a backlog, compare **Eligible Sessions**, **Sessions set aside**, and **Oldest wait** under **Other measurements**. Select a measurement to see its history. **‹ All measurements** returns to the same row in the same range.
5. Select **View all daily readings** for exact values, limits, and check times.

If the chart has a gap, look for a missing check in the daily readings. A missing value gives no evidence of recovery.

| Reading | Meaning |
| --- | --- |
| **At least** | The observed value is a lower bound. |
| **Unknown** | The Hub lacks the evidence for a reading. |
| **Unevaluated** | The Hub has no recorded limits for the measurement. |
| **Not applicable** | For example, there is no oldest wait when no Sessions are set aside. |

Archive and queue charts use the UTC check date. Refresh passes use the UTC day they summarize. The [statistics API](../reference/http.md#statistics-api) dates each point by the day it summarizes. Check the evaluation time when comparing dates after downtime.

The Hub keeps individual refresh passes for 14 days and daily readings for 365 days. Only maximum requests per Session has limits. Warning starts at 10,000 requests and alert at 30,000. A lower bound can raise the level. Only complete evidence can lower it. These levels do not change System health or trigger pushes.

[Dashboard guide](README.md)
