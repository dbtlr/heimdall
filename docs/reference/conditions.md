# When Conditions change

The Hub keeps a Condition open as its level changes. [Changing a limit](../hub/README.md) affects the next judgment, at most a minute later, and rewrites no recorded transition. **Activity** records when it opened, changed level and cleared. A later recurrence starts a new occurrence. See [limits and examples](../hub/README.md) and [alert delivery](../hub/alerts.md).

## System contact

The Hub measures time without contact from **Last seen**, or from pairing until the first contact. It allows 10 minutes to reconnect after a Hub outage before raising a new **Stale System** alert. See [sleep policy](../collectors/README.md#set-the-sleep-policy) for the normal limits.

A rejected Report with a known token still establishes contact. A later accepted Report clears **Reports rejected**. A transcript upload can update **Last seen** without confirming that Vitals arrived.

## Disk and clock

The Hub grades disk use per mount and clock skew in either direction. Reaching a limit raises the level. To step down, the reading must fall strictly below that limit minus the recovery margin. See [Condition settings](configuration.md#condition-settings).

Clock skew compares the Collector’s Report send time with the Hub’s arrival time. Positive means the System is ahead. An offset more than 10 minutes old cannot change the level. If exactly one System agrees with the Hub within five seconds and at least two others all agree with each other within five seconds, the Hub attributes the difference to its own clock.

## Load and processes

The Hub counts busy time in rolling windows. Several busy periods can add up to a warning. Missing measurements cannot establish recovery. A hot process is judged on its own CPU use, excluding descendants. A confirmed exit clears its Condition. See [measurement defaults](../hub/README.md#choose-the-right-measurement).

## Updates

Pending packages share a Condition per package source. A confirmed security update raises the level to warning after more than three days by default. A required reboot reaches warning after more than seven days. Age starts when the Hub confirms the evidence and continues through sleep. A failed check cannot establish that updates were installed.

## Services

**Service down** reaches alert when a supervisor or health check has failed for two minutes of awake time. Passing checks can clear it. An unavailable check alone leaves the verdict unchanged.

A [Service stop](../integrations/records.md#find-service-stops) requires supervisor evidence. A reboot starts a fresh baseline. A failed HTTP request alone records no stop. A recovered restart leaves a note for 24 hours after the latest stop. Repeats alone never increase its urgency.

On macOS, launchd provides no stop or restart timestamps. The Collector dates the stop from the start of the last check that read the Service’s state from launchd. It dates the restart from the time it next sees the Service running. Checks normally run a minute apart, so a brief restart can appear to last a full minute. A check that fails, for example by timing out, reads no state. One failed check can make a brief restart appear to last about two minutes, and each further failure in a row adds about another minute.

## Jobs

A nonzero latest exit status raises **Job failing** at alert. A successful run clears it. **Job overdue** is a warning when no successful run started at or after a scheduled time and the [grace period](records.md#jobs-and-runs) has elapsed in awake time. Both can apply. Gaps in Vitals can delay the judgment.

The Hub keeps 90 days of runs plus each job’s latest 14, however old. That history can lag the latest result or omit an older success. A successful retry can clear the alert while the failed run remains in history.

## Files

The Hub raises **Drift** at warning for a recorded file that is missing or differs from its recorded hash. An unreadable file or a check against an older record cannot show that a mismatch has cleared.

[Configuration](configuration.md) · [Reference](README.md)
