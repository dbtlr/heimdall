---
description: Distinguish missing Vitals from delayed Reports and transcript uploads. Check what the Collector still holds on disk.
---

# Diagnose a gap in Vitals

Use this procedure when the dashboard stops showing new measurements. If the System slept during the gap, the Collector has no samples for that time. An awake System can often send delayed samples when the Hub becomes reachable again.

## Check what is waiting

On the monitored System, run this command as the account that runs the Collector.

```sh
heimdall-collector service status
```

**Example output excerpt**

```text
  system   laptop-1 (paired with http://hub.example:8080)
  queue    12 samples waiting
  spool    2.0 KiB waiting, oldest spooled 3 h ago
```

1. Check the Service state in the first line of the full output. A stopped Service can still return exit code 0 for `status`.
2. Compare the System name and Hub address with your [pairing settings](pair.md).
3. Check `queue` for Vitals. The `spool` line describes [transcript uploads](../sessions/capture.md#check-the-upload-backlog), which travel separately.
4. Read the latest messages in `~/.local/state/heimdall/collector.log`.

| What you see | What to do |
| --- | --- |
| `no queue yet` | Check whether the Collector started with the expected account and state directory. |
| `Could not sample this System` | Check the error on that line. The Collector skips that sample and tries again at the next interval. |
| `Pushing to the Hub failed` | Check the private network connection and [Hub status](../dashboard/check-the-hub.md). The Collector retries automatically. |
| `The Hub rejected a Report` | Read the reason in the log. Check **Reports rejected** on the System’s dashboard page. The log identifies the samples the Collector dropped. |

## Confirm recovery

Run the status command again after the next retry. The delay between attempts can grow to five minutes. Check that the queue shrinks and that the dashboard shows readings from after the interruption.

**Last seen** alone cannot confirm recovery. A transcript upload or a rejected Report can update that time.

## Keep the local state intact

**Do not clear the state directory to force a retry.** The directory holds the Collector’s identity, records, and pending data. Restarting the Service preserves these files.

| File | What happens while the Hub is unreachable |
| --- | --- |
| `queue.sqlite` | The queue holds up to 5,760 samples, about 24 hours at the normal interval. New samples displace the oldest arrivals when the queue fills. |
| `spool.sqlite` | Transcript content waits for the Hub to acknowledge it. The spool has no size limit. Check free disk space during a long outage. |

When the Hub returns, the Collector sends the oldest samples first. If the Hub rejects a Report with HTTP 422, the Collector can retry the samples without optional sections. If the Hub rejects the samples themselves, the Collector drops them.

[Collector configuration](README.md) · [Troubleshooting](../troubleshooting/README.md)
