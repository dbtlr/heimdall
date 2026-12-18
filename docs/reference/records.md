# Provisioner records

Run `heimdall-collector record <kind>` as the Collector’s account. Pipe one JSON object of at most 1 MiB to standard input. A successful command replaces the local record with that kind and name. Unknown fields cause the command to fail. See [installation examples](../integrations/provision.md) and the [input schemas](../../packages/schema/src/records.ts).

## Fields

Every record needs a `name` of 1–128 ASCII letters, digits, periods, underscores or hyphens, beginning with a letter or digit. All kinds accept an optional `provenance` object with `by` and an optional `revision`.

| Kind | Required in addition to `name` | Optional |
| --- | --- | --- |
| `application` | `version` | `source` |
| `service` | `supervisor` and its target below | `application`, `health`, `port` |
| `job` | `scheduler`, its target and `schedule` | `graceMinutes` |
| `files` | `files`, an array of 1–10,000 entries with distinct absolute paths | — |

A file entry has a normalized `path` and a `sha256` digest of 64 lowercase hexadecimal digits. An unreadable file cannot establish [Drift](conditions.md#files).

## Service targets and versions

| `supervisor` | Target |
| --- | --- |
| `systemd`, `systemd-user` | `unit` naming one unit |
| `launchd` | `label` without a slash |
| `docker` | `container` name or ID |
| `none` | Omit the target. Supply `health` to enable a check. |

Use an explicit port in the range 1–65535. A health URL must use HTTP and a literal loopback address, such as `http://127.0.0.1:8080/health`. The `port` field alone requests no health check.

Set `application` to an Application name on the same System. The Hub recognizes `github:owner/repo`, `npm:package`, `oci:registry/repository`, `apt:package` and `brew:name` in its `source`. A Docker Service uses the image tag for its installed version. For other Services a fresh package observation takes precedence over the recorded version. The Application record keeps the version supplied.

The Hub compares [release channels](../../packages/schema/src/upstream-versions.ts). A stable version ignores prereleases. A tag such as `16-alpine` can match a newer Alpine release or a newer plain version. A moving tag such as `latest` gives no comparison. An available upstream release alone raises no Condition.

## Jobs and runs

Set `scheduler` to `systemd-timer` with `unit`, or to `launchd` with `label`. Supply 1–100 distinct schedule entries in the System’s local time. Each entry needs at least one field.

| Field | Range |
| --- | --- |
| `minute` | 0–59 |
| `hour` | 0–23 |
| `day` | 1–31 |
| `weekday` | 0–7, with 0 and 7 both Sunday |
| `month` | 1–12 |

Omitted fields match any value. When both day and weekday are present, either can match. The month still applies. The default grace period is 60 awake minutes. Set `graceMinutes` to an integer from 1 to 10,080.

Use [`record run <job>`](../integrations/jobs.md) for each result. Give `started` and `finished` in UTC to whole seconds, and `exitStatus` from 0 to 255. An optional `output` object takes a file name without a directory and its byte count.

```json
{"started":"2026-10-09T02:00:00Z","finished":"2026-10-09T02:03:00Z","exitStatus":0,"output":{"file":"backup.tar.gz","sizeBytes":73400320}}
```

## Read records back

[Query the dashboard](../integrations/records.md) at `GET /api/v1/records`. Use `?unpaired=include` to include retired Systems. Other values of `unpaired` return 400. Check each section’s timestamps independently.

- A null section has no observation yet. An `overBudget` entry gives the size of an omitted set. A record in `unreadable` still exists.
- Match `checks.fileRecords` by record and digest before treating an empty `checks.files` as evidence that the files match. Missing check results give no verdict.
- A job in `runs.unreadable` can still have earlier results in `runs.jobs`. Use the latest readable evidence for current status and the [run history](conditions.md#jobs) to investigate earlier failures.

[HTTP endpoints](http.md) · [Reference](README.md)
