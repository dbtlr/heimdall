---
description: "Record a backup schedule, report its actual exit status, and check why the Hub considers a job failing or overdue."
---

# Report job runs

To check a scheduled backup, give the Collector both the schedule and each run’s result. The job’s own scheduler still starts the backup.

## Record the schedule

On the System that runs the backup, use the Collector’s account. This example describes an existing systemd timer that runs at 03:30 local time every day. Replace the timer name and schedule with your own.

```sh
heimdall-collector record job <<'JSON'
{
  "name": "nightly-backup",
  "scheduler": "systemd-timer",
  "unit": "nightly-backup.timer",
  "schedule": [{ "hour": 3, "minute": 30 }],
  "graceMinutes": 60
}
JSON
```

**Expected output**

```text
Recorded job nightly-backup.
```

For launchd, use `"scheduler": "launchd"` and replace `unit` with `label`. In a schedule, each omitted field matches every value. For example, omitting `hour` above would mean every hour at 30 minutes past the hour.

## Report each result

Run the following steps in your job wrapper under the Collector’s account. Include failed runs so the dashboard can distinguish a failure from a missed run.

1. Save the UTC start time immediately before the backup.
2. Run the backup.
3. Save its exit status before running another command.
4. Send the result to the Collector. Use UTC timestamps with whole seconds, even when the schedule uses local time.
5. Return the backup’s original exit status. If recording fails, log the error separately.

For example, this shell wrapper calls an existing `run-backup` command. Replace that command with yours before use.

```sh
#!/bin/sh
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
status=0
run-backup || status=$?
finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)

printf '{"started":"%s","finished":"%s","exitStatus":%s}\n' \
	"$started" "$finished" "$status" |
	heimdall-collector record run nightly-backup ||
	printf '%s\n' 'Could not record the backup result.' >&2

exit "$status"
```

**Example output from the Collector**

```text
Recorded run of nightly-backup started 2026-10-01T03:30:00Z.
```

The message confirms that the Collector stored the result. Only an exit status of `0` means the backup succeeded. If the Collector says `No job nightly-backup is recorded.`, check that the account and state directory match the schedule record.

To include the backup file’s name and size, add [the optional output field](../reference/records.md#jobs-and-runs) to the JSON. A second result with the same job name and start time replaces the first.

## Check the result

In the dashboard, open **Services** and select [**Jobs**](../dashboard/services-and-jobs.md#check-a-scheduled-job). Find the job on its System. Check the latest result and the run history.

| Condition | What to check |
| --- | --- |
| Job failing | The latest run exited with a nonzero status. Inspect that run’s error output in the job’s own log. |
| Job overdue | No successful run started at or after a scheduled time, and the System accumulated its grace period of awake time. Check the schedule, time zone, and Collector activity. |

Both Conditions can apply at once. Time asleep does not count against the grace period. The Hub estimates awake time from Vitals, so gaps in Reports can delay the decision. See [job Conditions](../reference/conditions.md#jobs).

The [records API](records.md) shows the latest run and the latest successful run. The [run history](../reference/conditions.md#jobs) also keeps intermediate runs, including runs the Collector sent after an outage.

## Change or remove the schedule

To change the schedule, record the job again under the same name. This preserves its runs.

**Forgetting a job removes the Collector’s local runs, including runs that have not reached the Hub.** After retiring the job, check that the Hub has the run history you need before you remove the record.

```sh
heimdall-collector forget job nightly-backup
```

[Integrations](README.md) · [User guide](../README.md)
