# Investigate a slow build

A build on `workstation-1` took ten minutes instead of two. The System is idle now. Use the build’s start and end times to find what ran alongside it.

The Collector must have sent Vitals for that period. To see individual agent Sessions, [enable transcript capture](../sessions/capture.md) for the relevant Harness. You can inspect CPU and memory without transcripts.

## Find the slow interval

1. Open **Activity**. For a build that ran today, choose **24 h**. For a build in the last six hours, **Trends** on **Fleet** shows the same lanes without the changes.
2. Find `workstation-1` on the shared time axis. If the fleet has many Systems, choose it in **System**. Hatching on the lane means the Hub has no Report for that time, so it gives no evidence of idle CPU.
3. Drag across the System’s lane to pin a time during the build. With a screen reader, use the day and time announced for each change marker to find the right interval. If you know the build followed a Service stop, select that change’s time in the list. To see the Vitals around the stop, select the stop itself. **‹ Activity** on the Service page returns to the same pin.
4. Check the time in **Pinned**. Compare the CPU trace with the minutes before and after the build.

A pin is useful even when the Hub raised no Condition. A short spike can fit entirely inside the period before a sustained CPU warning.

## Check the sample

1. In the pinned card, select **Open workstation-1 at this moment**. On a phone, this link is below the summary.
2. On **Overview**, read CPU and memory beside the shared chart. A CPU peak can cross its limit while the average stays below it. To read memory in GiB on its own scale, choose **Separate**. On a phone, open **Vitals**. If the sheet is closed, select **Inspect** with the sample time.
3. Check the sample time against the build log. The nearest available reading may precede the time you pinned. Drag across the charts to compare the minutes before and after.
4. If memory use rose, look for a process that held a large share of memory. Compare it with an earlier sample.

If the link is missing, the Hub may have no nearby reading. Choose the System on **Fleet**, or on **Home** on a phone. Inspect the gap on its chart. A gap gives no evidence of idle CPU.

## Compare agent work

1. Return to **Activity**. On a wide screen, check the System name beside each Session. The pinned card includes running Sessions from across the fleet.
2. Open a Session on `workstation-1`. On a phone, use the System’s **Sessions** tab to find work in the same interval.
3. On the Session’s **Timeline**, compare the request times with the build. Use **Trace** to identify requests with tool calls.
4. Compare those times with the Harness process lanes on the System page, which share one scale in cores. **Overlay** puts every Harness on one chart. Check whether the Hub could link the process to a single Session.

A matching time shows that the work overlapped. A shared Harness process can serve several Sessions. Use the build log or a profiler to establish the cause.

To return to the same investigation, bookmark the pinned Activity URL. The pin stays at that time until it falls outside the selected range.

See [how the dashboard groups readings](../reference/dashboard-history.md) for sample resolution, missing data, and the limits of old history.

[Dashboard guide](README.md)
