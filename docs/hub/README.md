# Set Condition limits on the Hub

The Hub decides when a System needs attention. A **note** gives you information. A **warning** calls for action this week. An **alert** calls for action now. Only alerts can [send a push](alerts.md).

The Hub judges CPU, memory, and process limits from raw Vitals, which it keeps for 14 days unless you [change that](../dashboard/change-retention.md). A limit’s window must end at least one day before they do. Transcripts are kept [apart from this](../sessions/archive.md). When a Report arrives late, the Hub judges up to the last 14 days again, or less if it keeps raw Vitals for less.

The Hub stores these limits in its database and applies a change while it runs. Collectors continue to report the same measurements. Start with [the default installation](../getting-started/README.md).

| From | How |
| --- | --- |
| The Hub’s System | `heimdall-hub settings set`, as below |
| An approved browser | [Change it on **Hub settings**](../dashboard/change-a-limit.md) |
| A coding agent | [Grant it `condition_limits`](../integrations/agents.md#change-condition-limits) and ask it |
| A provisioner | [Apply a configuration document](../integrations/provision.md#apply-hub-settings) |

**Editing `[conditions]` in `hub.toml` has no effect** once the Hub has [imported it](../reference/configuration.md#where-conditions-in-hubtoml-applies).

## Change one System’s disk limits

Suppose you want an alert at 90% disk use across the fleet, which is the default. One laptop routinely uses 90%, so you want an alert at 95% there. Run these commands on the Hub’s System, as the account that runs the Hub.

1. Raise the laptop’s alert first. Replace `laptop-1` with the paired System name.

   ```sh
   heimdall-hub settings set disk.alert 95 --system laptop-1
   ```

   **Expected output**, where the version varies

   ```text
   Stored version 2 of the Condition limits. A running Hub uses it within seconds.
   ```

2. Raise its warning.

   ```sh
   heimdall-hub settings set disk.warning 85 --system laptop-1
   ```

3. Check that the Hub uses both.

   ```sh
   heimdall-hub settings show
   ```

   The first line says that the version is stored, and that the Hub that started last recorded that it uses it. That Hub may have stopped since. If the line says **pending**, wait a few seconds and run the command again. A pending version stays pending while the Hub is stopped.
4. Open the System’s disk readings in the dashboard. The marks on the usage bar follow the limits the Hub uses.

The laptop inherits the fleet’s note level and recovery margin. At 95% used, the Hub raises an alert. At 90% the alert stays open. Usage must fall **below 90%** to leave alert. This margin prevents repeated changes near the limit.

The gap between adjacent levels must exceed `hysteresis`, the recovery margin. That is why the alert goes up first. A warning of 85 beside an alert of 90 and a margin of 5 is refused, and nothing changes. The Hub checks a new fleet default against every System’s own limits too, and the refusal names the System in conflict. To change several limits in one step, use the operator API or an agent.

To let the laptop inherit both limits again, clear the warning first. The inherited alert of 90 is too close to a warning of 85, so the Hub refuses to clear the alert alone.

```sh
heimdall-hub settings set disk.warning --clear --system laptop-1
heimdall-hub settings set disk.alert --clear --system laptop-1
```

## Release a managed limit

A provisioner can lock a limit. `heimdall-hub settings show` then says **managed by** and the provisioner’s name, and `settings set` refuses to change it. Change the limit in that provisioner’s configuration document if you can.

To change it yourself, release the lock first. **If the provisioner’s next document still manages the limit, that document sets it and locks it again.** Take the limit out of the document too.

1. On the Hub’s System, release the limit. For a System’s own limit, add `--system` and its name.

   ```sh
   heimdall-hub settings release cpu.percent
   ```

2. Read which manager holds the limit, then answer `y`. A script uses `--yes` instead.

   **Expected output**, without the question

   ```text
   cpu.percent for the fleet default = 85 is managed by deploy-agent.
   Releasing it lets others change it again. It keeps its value and its origin.
   If the next configuration document of deploy-agent still manages it, that document locks it again.
   Released cpu.percent for the fleet default from deploy-agent.
   ```

3. Set the value you want with `heimdall-hub settings set`.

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

```sh
heimdall-hub settings set cpu.percent 95 --system build-1
heimdall-hub settings set process.cores 0.75 --system build-1
```

Changes affect future judgments. Historical transitions remain in **Activity**.

[All limits](../reference/configuration.md#condition-settings) · [Alert delivery](alerts.md) · [User guide](../README.md)
