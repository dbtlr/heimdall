# Set Condition limits on the Hub

The Hub decides when a System needs attention. A **note** gives you information. A **warning** calls for action this week. An **alert** calls for action now. Only alerts can [send a push](alerts.md).

The Hub keeps raw Vitals for 14 days and five-minute summaries for a year. It prunes expired samples about once an hour. These limits are separate from [transcript retention](../sessions/archive.md).

Start with [the default installation](../getting-started/README.md). Change limits in `~/.config/heimdall/hub.toml` on the Hub’s System. Collectors continue to report the same measurements.

## Change one System’s disk limits

Suppose you want an alert at 90% disk use across the fleet. One laptop routinely uses 90%, so you want an alert at 95% there.

1. Add the following tables to `hub.toml`. If a table already exists, edit its keys in place. Replace `laptop-1` with the paired System name.

   ```toml
   [conditions.disk]
   note = 70
   warning = 80
   alert = 90
   hysteresis = 5

   [conditions.systems.laptop-1.disk]
   warning = 85
   alert = 95
   ```

2. Run `heimdall-hub service restart`.
3. Check `heimdall-hub service status`. If the Hub stops, [check the log](../troubleshooting/README.md#the-hub-does-not-start) for a rejected combination.
4. Open the System’s disk readings in the dashboard. The marks on the usage bar follow the limits the Hub stored at startup.

The laptop inherits the fleet’s note level and recovery margin. At 95% used, the Hub raises an alert. At 90% the alert stays open. Usage must fall **below 90%** to leave alert. This margin prevents repeated changes near the limit.

The gap between adjacent levels must exceed `hysteresis`. Changing only the warning to 85 while keeping an alert of 90 and a margin of 5 would prevent startup.

## Choose the right measurement

| Symptom | What the Hub measures | Default behavior |
| --- | --- | --- |
| [Clock skew](../reference/conditions.md#disk-and-clock) | Time difference in either direction | Note at 30 seconds, warning at 120, alert at 300. Recovery margin is 5 seconds. |
| [High CPU](../reference/conditions.md#load-and-processes) | CPU across all cores, above 90% | Note after 30 busy minutes in an hour. Warning after 120 in four hours. |
| [High memory](../reference/conditions.md#load-and-processes) | Above 90% on Linux. Warning or critical memory pressure on macOS. | Warning after 30 busy minutes in an hour. |
| [Hot process](../reference/conditions.md#load-and-processes) | One process above half a core, excluding descendants | Same time windows as CPU. A confirmed exit clears the Condition. |
| [Stale System](../reference/conditions.md#system-contact) | Time since the Hub heard from a System | Over 10 minutes, or over 7 days if [the Collector reports sleep](../collectors/README.md). |

For example, three 10-minute CPU spikes in the last hour can raise a note. A quiet reading now does not remove those spikes from the window. Missing samples cannot prove recovery.

## Tune a busy build machine

To change how much CPU counts as busy, change the percentage. To tolerate a longer build, change the required busy time. The window controls how far back the Hub looks.

This example raises the CPU and single-process limits on one System. Other settings keep their fleet values.

```toml
[conditions.systems.build-1.cpu]
percent = 95

[conditions.systems.build-1.process]
cores = 0.75
```

Restart the Hub after editing. Changes affect future judgments. Historical transitions remain in **Activity**.

[All limit keys](../reference/configuration.md#condition-settings) · [Alert delivery](alerts.md) · [User guide](../README.md)
