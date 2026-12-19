# Check Hub processing and capacity

**Hub status** shows whether the Hub is processing data. **Doctor** shows how the archive and refresh workload have changed. A fleet can have no open warnings while the Hub has a capacity warning.

## Find where data stopped

Open **More** and select **Hub status**. From 1024 px, **More** is the button with three dots at the end of the top bar, and the footer also links to **Hub status**. On a narrower screen, **More** is the last tab.

1. Check **Listening** and the database status first. If the Hub is silent, check the [Service state and log](../reference/services.md) on the Hub’s System.
2. If one System looks stale, open **Systems and Collectors**. On a phone, expand the tables below the checklist.
3. Locate the System. Check **Last seen**, its clock offset, and any unreadable or oversized parts of its Report.
4. If Vitals are current but Sessions are missing, check whether transcripts are waiting. Compare that backlog with the Hub’s Session insight and stored totals.
5. After correcting the cause, check for a new successful pass. Verify that the expected readings appear on the System page.

A successful dashboard health check only confirms that the dashboard can reach the database. The dashboard can still show stored history when the Hub stops.

If the Collector has a backlog, [check transcript capture](../sessions/capture.md). A running pass is taking too long when it exceeds twice its scheduled interval plus its work budget. For example, a refresh can take up to 70 seconds before this warning appears. A new attempt leaves the previous failure visible until a pass succeeds.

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
