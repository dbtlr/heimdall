---
description: Contracts for provisioner records, Reports, Conditions, dashboard APIs, transcript uploads, and Session insight.
---

# Fleet observability spec

This specification defines what each component accepts, stores, and returns. For a working example, start with the [user guide](README.md). The [glossary](glossary.md) defines the terms. [ADR-0011](decisions/0011-collectors-hold-what-provisioners-record.md) and [ADR-0012](decisions/0012-hub-archives-agent-session-transcripts.md) explain the division of responsibilities.

| Topic | Contract |
| --- | --- |
| System boundaries | [Roles](#roles), [principles](#principles), [trust](#trust), [pairing and ingest](reference/http.md) |
| Provisioners | [Record fields](#fields), [checks](#what-heimdall-checks-and-reports), [file Drift](#drift), [records API](#reading-the-records-back) |
| Health | [Levels](#condition-levels-and-history), [disk and stale Systems](#system-conditions), [clock skew](#clock-skew), [load](#sustained-and-recurring-load), [processes](#hot-processes), [updates](#update-conditions) |
| Services and jobs | [Service down](#service-down), [stops](#service-stops), [job Conditions](#job-conditions), [run history](#job-run-history) |
| Operations | [Alerts](#alert-delivery), [runtime](#hub-runtime-status), [scale history](#hub-scale-history), [statistics API](#statistics-api) |
| Capture | [Sources](#agent-session-transcripts), [uploads](#upload-protocol), [Harness installs](#installed-harnesses), [Harness processes](#harness-processes) |
| Analysis | [Session insight](#session-insight), [tags](#session-tags), [process links](#linking-harness-processes-to-sessions), [SQL views](#the-insight-views), [cost](#cost) |
| Deletion | [Retired System](#purging-a-retired-system), [forgotten Service](#purging-a-forgotten-service) |

The [roadmap](roadmap.md) records the milestone scope. Sections marked _planned_ describe future contracts.

## Roles

| Role | Runs | Does |
| --- | --- | --- |
| System | everywhere | One machine in the fleet, named by a DNS label. |
| Collector | on each System, as one account | Samples Vitals, holds what provisioners record, checks it, finds the installed Harnesses and their versions, watches the running Harness processes, and sends Reports and transcripts to the Hub. |
| Hub | on one System | Stores Reports and transcripts in PostgreSQL, derives Conditions, mirrors each System's records, and derives Session insight from transcripts. |
| Dashboard | on the Hub's System | Reads the Hub's database and serves every read: pages that show every System, its Vitals, records, and Conditions, and its agent Sessions, and the read API, the records read included ([ADR-0015](decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md)). |
| Provisioner | wherever its operator runs it | Installs things on Systems and records them with each System's Collector. Fleet is one provisioner; [Running Heimdall with Fleet](fleet.md) shows how it does this. |

[Pairing](collectors/pair.md) gives each Collector a System name and a token for the Hub.

## Principles

1. **The Collector holds what is on its System.** A provisioner tells it what it installed; the Hub mirrors that and manages nothing.
2. **Heimdall compares recorded with observed, on one System.** A recorded Service that stopped, a recorded job that missed its schedule, and a recorded file that changed are Heimdall's to report.
3. **The provisioner compares declared with recorded.** Heimdall stores no provisioner's declarations. Gaps such as declared but not installed are found by the provisioner's own check, which reads the records the Hub mirrors.
4. **Heimdall reports and never manages.** Nothing the Hub sends changes a Collector's records or what it observes.
5. **Every record is optional.** A System nobody records anything on still reports its Vitals and, from the sources it captures, its agent Sessions' transcripts.
6. **The Hub keeps agent Session transcripts** as the durable record of agent work, after each Harness deletes its own copy.

## Recording what a provisioner installed

The provisioner runs both commands as the Collector’s account, even when another account installed the software. The Collector stores records in `records.sqlite` in its state directory. It creates the file with owner-only access. Pairing is optional for local recording. If the directory is lost, the provisioner must record the installations again.

| Command | Input and result |
| --- | --- |
| `heimdall-collector record <kind>` | One JSON object on standard input, up to 1 MiB. Replaces any record with the same kind and name. Prints `Recorded <kind> <name>.` and exits 0. |
| `heimdall-collector forget <kind> <name>` | Removes the record. Forgetting a job also removes its runs. A missing record prints `No <kind> <name> is recorded.` and exits 0. |

`record` refuses a terminal, empty input, invalid JSON, invalid values, and unknown fields. It reports the problem without repeating the input, stores nothing, and exits 1. See [recording examples](integrations/provision.md).

### Fields

All four kinds require `name`. A name starts with a letter or digit. It can contain letters, digits, periods, underscores, and hyphens. Its length is 1 to 128 characters.

Text fields contain 1 to 256 well-formed Unicode characters without control characters, unless a shorter limit applies. Optional `provenance` contains `by` (up to 64 characters) and an optional `revision` (up to 128). Heimdall displays these fields without comparing them.

#### Application

The `application` kind requires `version` (text up to 128 characters). Optional `source` accepts text as given. The Hub recognizes the upstream forms `github:owner/repo`, `npm:package`, `oci:registry/repository`, `apt:package`, and `brew:name` ([ADR-0022](decisions/0022-services-show-their-version-and-the-hub-checks-upstreams.md)).

#### Service

The `service` kind requires a `supervisor`. Its value determines the target field.

| Supervisor | Target | Constraint |
| --- | --- | --- |
| `systemd`, `systemd-user` | `unit` | One unit. Patterns containing `*`, `?`, or `[` and all-digit job IDs are invalid. |
| `launchd` | `label` | One service in the domain. No slash. |
| `docker` | `container` | A name or ID of up to 256 characters. Starts with a letter or digit. Other characters can be letters, digits, underscores, periods, or hyphens. |
| `none` | None | No supervisor target. |

Additional fields are optional.

- `application` names an Application on the same System. The name follows the record name rules. Either record can arrive first.
- `health` accepts `http://127.0.0.1:<port>` or `http://[::1]:<port>` with an optional path of printable ASCII excluding spaces. The port ranges from 1 through 65535. Other hosts, including `localhost`, are invalid.
- `port` is an integer from 1 through 65535.

#### Job

The `job` kind requires `scheduler` and `schedule`. A `launchd` scheduler requires `label`. A `systemd-timer` scheduler requires `unit`. Replacing a job record preserves its runs.

The schedule contains 1 to 100 calendar entries in the System’s local time, following launchd’s `StartCalendarInterval`. Each entry supplies at least one integer field. Omitted fields match every value. Duplicate entries are invalid, including two entries that differ only by the two values for Sunday.

| Field | Inclusive range |
| --- | --- |
| `minute` | 0–59 |
| `hour` | 0–23 |
| `day` | 1–31 |
| `weekday` | 0–7, with 0 and 7 both Sunday |
| `month` | 1–12 |

Optional `graceMinutes` is an integer from 1 through 10,080. It defaults to 60. The Hub counts awake time after the scheduled time when it evaluates [overdue jobs](#job-conditions).

#### Files

The `files` kind requires 1 to 10,000 entries in the `files` array. Each entry contains a unique `path` and a `sha256` digest of 64 lowercase hexadecimal characters.

A path is absolute and normalized, with at most 4096 bytes. Control characters, empty segments, `.` or `..` segments, trailing slashes, and the root directory alone are invalid.

#### Run

`heimdall-collector record run <job>` reads one JSON object from standard input. It exits 1 if the job has no record. The [job wrapper](integrations/jobs.md) preserves the job’s result even if recording fails.

| Field | Meaning |
| --- | --- |
| `started`, `finished` | UTC times with whole seconds, such as `2026-10-01T03:00:05Z`. The finish must be at or after the start. |
| `exitStatus` | Integer from 0 to 255. Zero means success. |
| `output` | Optional object with a file name in `file` (no directory) and a non-negative integer in `sizeBytes`. |

The job name and start time identify a run. Recording the same start again replaces that run. The Collector holds each retained run for the Hub’s [run history](#job-run-history), even when several runs occur between Reports.

Recording a run prunes runs for that job that started more than 90 days ago, except the latest success. A retained run prints `Recorded run of <job> started <started>.` An older run that does not qualify prints `Run of <job> started <started> is older than 90 days and was not kept.` Both outcomes exit 0.

### Examples

Each row links to an example that the Collector accepts on standard input. The [provisioner guide](integrations/README.md) shows where to run the commands.

| Input | Example |
| --- | --- |
| Application | [Record a version](integrations/provision.md#record-the-installed-version) |
| Service | [Monitor a Service](integrations/provision.md#monitor-the-service) |
| Files | [Check for Drift](integrations/provision.md#check-files-for-drift) |
| Job and run | [Record a scheduled job and its result](integrations/jobs.md) |

### What Heimdall checks and reports

The Collector reports its records to the Hub, as [Reading the records back](#reading-the-records-back) describes, and checks those it can observe. The Hub raises the job Conditions described in [Job Conditions](#job-conditions), the stale System and low disk Conditions described in [System Conditions](#system-conditions), Drift as described in [Drift](#drift), and Service down as described in [Service down](#service-down). The Collector checks a Service's supervisor when it is `systemd`, `systemd-user`, `launchd`, or `docker`, and a Service's health URL when the record has one.

| Kind | Heimdall checks and reports |
| --- | --- |
| `application` | Reported as recorded; the version is not observed. |
| `service` | Supervisor state for `systemd`, `systemd-user`, `launchd`, and `docker` Services, which the Collector asks each minute; a stopped Service raises Service down. The `health` URL, when the record has one, which the Collector requests each minute and only on loopback; an unhealthy Service raises Service down too. A `none` Service with no `health` URL has nothing to check and is reported as unchecked, never as down. |
| `job` | Each run the job reports. A failed latest run raises job failing; a scheduled time followed by a grace period of awake time, with no successful run since, raises job overdue. |
| `files` | Each file's current hash, which the Collector compares with the recorded one. A file that no longer matches, or no longer exists, raises Drift. A file the Collector cannot read is reported as unreadable and raises nothing. |

The Hub derives each Service's installed version and upstream from what it mirrors ([ADR-0022](decisions/0022-services-show-their-version-and-the-hub-checks-upstreams.md)). A `docker` Service takes its image reference's tag as its version; its upstream is the image's repository as `oci:registry/repository`, with Docker Hub's defaults filled in, unless the record names an `application`, whose `source` then gives the upstream. Any other Service takes the `version` and `source` of the Application it names. For an `apt:` or `brew:` source, the installed version from the System's fresh package census wins over the recorded one; it never replaces an image tag. A Service whose named Application is not recorded, or that has neither an image nor an `application`, has an unknown version. The Hub keeps each change of a Service's version and upstream with when it first saw it.

The Hub checks each `github:`, `npm:`, and `oci:` upstream that a recorded Service currently uses, once however many Services share it, and checks it again six hours later, whether the check succeeded or failed. It asks over HTTPS, sends no credentials, and follows no redirect that leaves HTTPS. A GitHub upstream lists its newest 100 published releases by tag, an npm upstream lists the versions in the registry's abbreviated metadata, and an `oci:` upstream lists its registry's tags, after the registry's anonymous token challenge when it asks for one. The Hub keeps the newest release on each channel from its latest successful check, the time of that check, and when it first found each of those releases. A failed check keeps the last answer and records why. An answer that rate-limits the Hub defers that upstream's next check to the reset time the answer gives, and the Hub asks that host nothing more until its next pass. `apt:` and `brew:` upstreams are never checked: their available versions come from the System's package observations. An available update is never a Condition.

A new field reaches the dashboard only when every layer knows it, so the Hub is upgraded first, then the Collectors, and only then does a provisioner send the field.

### Condition levels and history

Every Condition carries a level set by the Hub: **note** means something to know, **warning** means act this week, and **alert** means act now. Service restarted has a fixed note level. Drift and job overdue have fixed warning levels. Service down, stale System, job failing, and Reports rejected have fixed alert levels. Disk and clock skew have measured levels, as described below.

A System's health is its worst open level. Notes alone leave it healthy. Old or unknown evidence does not lower an open Condition's level. The dashboard reads the Hub's stored levels. There is no muting, acknowledgement, or snooze.

An open Condition keeps its identity, System, kind, and subject, through level changes. Its occurrence starts when raised and ends when cleared. A later recurrence starts another occurrence. The Hub stores raised, level-changed, and cleared transitions in the same transaction as the current level. Each transition carries its level, reason, and time. A level change also carries its previous level. Reason-only updates add no transition.

A Condition's history groups transitions by occurrence, with the most recently raised occurrence first in recording order. Level changes never reorder occurrences. Transitions within an occurrence keep their recording order, even when their times are equal. Each transition time is at least the previous transition's time, including clearing after a clock reversal.

The level migration preserves existing occurrence IDs, kinds, subjects, times, and reasons. Legacy disk occurrences receive alert; other kinds receive their fixed levels. Their historical levels are explicitly backfilled, not observed. Normal evaluation subsequently grades existing open disk occurrences without replacing them. See [ADR-0017](decisions/0017-the-hub-sets-condition-levels.md).

### Job Conditions

The Hub judges every System's recorded jobs once a minute, from the records and latest runs it mirrors, the System's time zone, and the System's Vitals. Each job Condition is about one job and names it on the dashboard and in Activity.

- **Job failing** is raised when the job's latest run exited with a status other than 0, and its reason names the run's start and exit status. A later failing run replaces the reason. It clears when the latest run succeeds.
- **Job overdue** is raised when one of the job's scheduled times passed, the System was then awake for the job's grace period, and no successful run started at or after that scheduled time. Its reason names the scheduled time in the System's local time, and it clears once such a run is reported. A job can be failing and overdue at once.

Awake time is counted from the Vitals samples the Hub stored, which a Collector takes every 15 seconds while its System is awake. The Hub counts each 5-minute rollup bucket as awake for 15 seconds per sample, up to the whole bucket, and counts no bucket later than its own clock. A System asleep through a scheduled time therefore gets its whole grace period after it wakes, as does one whose Collector stopped. The Hub looks back at most 90 days; a System not awake for the grace period within them leaves job overdue as it is. Samples and runs both carry the System's own clock.

The Hub reads a schedule's entries as wall-clock times in the System's time zone. As in cron, an entry that names both `day` and `weekday` fires on either, and `month` always applies. launchd also fires on either, but ignores `month` for a weekday, so the Hub never expects a run launchd would skip. A time that a clock change skips falls as much later as the clock skips, and one it repeats falls the first time. Scheduled times count only from when the Hub first mirrored the job, so a job recorded today is not overdue for a time that passed before. Recording a job again keeps that time, and so does a record set over budget or one that lists the job as unreadable; only a set that leaves the job out forgets it.

A job Condition stays as it is while what decides it is unknown: while the System's record set or runs are over budget, while the Collector or the Hub cannot read the job's record or runs, while the job's latest run or latest success starts or finishes more than 5 minutes after the Hub's clock when the Report arrives (the Hub does not mirror that run, so the job counts as unreadable until a Report carries runs within the tolerance), while the System has never sent runs, and, for job overdue, while the Hub has no time zone for the System or does not know its zone. A job whose record is forgotten clears both.

## System Conditions

Once a minute, in the same pass as the job Conditions and one after the other, the Hub judges every paired System for stale System, disk, clock skew, rolling load, and update Conditions.

- **Stale System** is raised when the Hub last heard from the System more than 10 minutes ago, or more than 7 days ago when the System sleeps. Any Report counts as hearing from it, including one the Hub rejects, and so does any transcript upload. A paired System the Hub has never heard from counts from when it was paired, so a Collector that never starts is stale too. The Hub then holds a row for that System with no last seen, and the dashboard shows it as never seen. A System with a last seen counts from that time even if it was paired again since, so pairing it again does not clear the Condition. The Condition has no subject, its reason names the time the System was last heard from (or paired, if never), and it clears at the next judgment after the System is heard from again. The Hub does not count time it was not listening: it records that it listens every 30 seconds, and after a gap of more than 2 minutes, such as an outage of the Hub or its database, it raises stale System only once it has listened for 10 minutes again, whether or not the System sleeps, which gives Collectors time to send what they queued. Until then an open stale System stays open, and only hearing from the System clears it. A quick restart leaves no such gap.
- **Low disk** is graded per mount: note at 70% used, warning at 80%, and alert at 90%. Raising or escalating includes equality. Recovery uses a five-percentage-point margin: alert steps down below 85%, warning below 75%, and note clears below 65%. Equality retains the level. A large change moves directly to the resulting level or clears, without fabricated intermediate transitions. The subject remains the mount and the stored kind remains `low_disk`. Its latest reason gives free space, such as `9.9 GiB free of 100.0 GiB (9.9%).` A mount missing from a fresh sample clears. A sample older than two hours cannot lower or clear an open disk Condition, including a missing mount. A mount with a size of 0 is left as it is. Duplicate mounts use the entry with the least free fraction, then least free bytes. A System with no readable sample is not judged for disk.
- **The latest sample** is the newest one stamped no later than 5 minutes after the Hub's clock, since the Hub does not store when it received a sample, and a System whose clock runs ahead would otherwise keep its newest, wrongly stamped sample as the latest for as long as the clock is wrong.
- **A System that is no longer paired** is no longer judged for stale System, disk, clock skew, rolling load, or updates, and the next judgment clears those Conditions. Its other Conditions and its history stay. Its job, Drift, and Service down Conditions stay open, since no new Report arrives to change what they are judged on, and they show in the status of the dashboard's unpaired view. They change again only once new Reports arrive after it is paired again.

Disk limits are percentages in `[conditions.disk]` in `hub.toml`, or the equivalent JSON `conditions.disk` object. All fields are optional: `note = 70`, `warning = 80`, `alert = 90`, and `hysteresis = 5` are the defaults. `[conditions.systems.<System>.disk]` overrides individual fields for that System, inheriting unspecified fleet limits. `hysteresis` is a positive number of percentage points. Limits must satisfy `0 < hysteresis < note < warning < alert <= 100`, with each adjacent level gap greater than hysteresis. Unknown settings, invalid System names, invalid values, and invalid inherited combinations stop `serve` before it opens the database. Fixed levels cannot be configured. Changed limits take effect after restarting the Hub and change subsequent judgments, never recorded history. Stale time limits retain their fixed defaults.

The Collector says whether its System sleeps with `sleeps = true` in `collector.toml`, `--sleeps`, or `HEIMDALL_SLEEPS`, and false when left out, and puts that in every Report as the boolean `sleeps`. The Hub stores the latest value it received. A Report without `sleeps`, from a Collector that predates it, leaves the stored value as it is, and so does one whose `sleeps` is not a boolean, which the Hub drops without rejecting the Report. A System that has never sent it counts as always on. Upgrade the Hub, then the Collectors: a laptop whose Collector predates `sleeps` is stale after 10 minutes until it is upgraded and configured.

### Clock skew

A System whose clock disagrees with the Hub's is a problem before its data is lost: once its samples are stamped more than 5 minutes ahead of the Hub's clock, the Hub still stores them but skips its newest samples when judging disk, load, and hot processes, and it drops, as they arrive, the [job runs](#reading-the-records-back) that start or finish that far ahead. It also does not mirror a job's latest run or latest success stamped that far ahead, so the job counts as unreadable: its Conditions are not judged on that run and keep their state until a Report carries runs within the tolerance. **Clock skew** (`clock_skew`) is a graded Condition that the Hub raises well before that point. Its subject says whose clock is wrong: empty when the System's own clock disagrees with the Hub's, and `hub` when the Hub's clock is wrong, raised on the one System that shares it. A System holds at most one of the two at a time.

- **Measuring.** The Hub reads its own clock when a Report request arrives, before it reads the body, so the time a large backlog Report takes to upload never counts as skew. The offset is the Report's `sentAt` less that time, positive when the System's clock is ahead. The Collector stamps `sentAt` on each Report as it sends it, including a resend of a Report the Hub refused, so a Report queued while the Hub was away still measures the clock at the time it arrives. The Hub keeps only the latest offset of each System, with the time it judged it. A Report the Hub rejects records none.
- **Levels.** Either direction counts. A skew of at least 30 seconds is a note, 120 seconds a warning, and 300 seconds an alert. Escalation is immediate. Stepping down or clearing waits until the skew is 5 seconds below the limit it leaves, as for disk, so a note clears below 25 seconds, and a drop can skip levels. The reason reads `Its clock is 42 s ahead of the Hub's.` or `behind`.
- **Freshness.** The Hub judges only offsets it recorded within the last 10 minutes of its own clock. A System with no such offset, such as one whose Collector stopped, keeps its Condition as it is, neither raised, re-levelled, nor cleared. Stale System covers a Collector that stays quiet.
- **When the Hub's clock is wrong.** A Hub whose clock is off puts every System off alike, except the one whose Collector shares that clock. A System within 5 seconds of the Hub reads true, and every other System is off. When exactly one System reads true and at least two are off, with the off Systems' offsets all within 5 seconds of one another, the Hub blames its own clock. Distance from the Hub classifies the Systems, not the note limits, so the rule neither flaps while the Hub drifts through a limit nor lets a System recovering inside its hysteresis band count as true. The Hub raises clock skew with subject `hub` only on the System that reads true, and clears its own-clock Condition there. The reason names the Hub's offset, the negated median of the off Systems' offsets, and how many Systems agree, such as `The Hub's clock is 3 min 2 s ahead of 3 other Systems.` The level comes from that offset against the System's limits, with hysteresis from the level its `hub` Condition holds, so a Hub under the note limit is blamed but raises nothing. The rule raises none on the agreeing Systems and clears any they hold at once. When the blame ends, the `hub` Condition clears and the System is judged on its own offset again. With only one other System off, with no System reading true, with two reading true, or with off Systems that disagree by more than 5 seconds, each System is judged alone on its own offset. The rule cannot tell which Collector shares the Hub's clock, so when the Hub's System runs no Collector and two Systems are wrong alike while a third is right, the Hub blames the right one; only naming the Hub's System would avoid that.
- **Unpairing.** A System that is no longer paired has its clock skew Condition cleared at the next judgment.

Clock skew limits are seconds in `[conditions.clock]` in `hub.toml`, or the equivalent JSON `conditions.clock` object. All fields are optional: `note = 30`, `warning = 120`, `alert = 300`, and `hysteresis = 5` are the defaults. `[conditions.systems.<System>.clock]` overrides individual fields for that System, inheriting unspecified fleet limits. Limits must satisfy `0 < hysteresis < note < warning < alert`, with each adjacent level gap greater than hysteresis. Invalid values and combinations stop `serve` before it opens the database, as for disk. Changed limits take effect after restarting the Hub and change subsequent judgments, never recorded history.

### Sustained and recurring load

The Hub counts measured busy time within rolling windows, so sustained work and recurring bursts can both qualify:

| Condition | Busy reading | Busy time | Window | Level |
| --- | --- | --- | --- | --- |
| High CPU (`high_cpu`) | Above 90% | 30 minutes | 60 minutes | note |
| High CPU (`high_cpu`) | Above 90% | 120 minutes | 240 minutes | warning |
| High memory (`high_memory`) | Above 90% on Linux; pressure on macOS | 30 minutes | 60 minutes | warning |

Both Conditions have an empty subject and name their resource in their reason.
The CPU percentage covers all cores. Equality with the percentage limit does not count as busy.
Duration equality qualifies. Reasons give the measured busy minutes, the window, and its ending sample time.
A quiet newest reading can leave a qualifying pattern in its window.

Each sample bounds an interval ending at its timestamp.
The interval counts at most 15 seconds and no more than either the time since its predecessor or the increase in uptime.
A first sample, a gap over 30 seconds, or a non-increasing uptime contributes no known interval.
Timing jitter and whole-second uptime can make this count conservative, delaying qualification beyond the same elapsed wall time.
Missing intervals remain unknown. Sleep, a reboot, and a quiet Collector never create busy time.
Windows end at sample time, not the Hub's wall clock. Samples more than five minutes ahead of the Hub are left for a later pass.

#### Memory pressure

Linux memory use subtracts the kernel's `MemAvailable`, so reclaimable cache is already excluded.
On macOS, a sample is busy when its `memory.pressure` is `warning` or `critical`, whatever its use; the memory percentage applies to Linux only.
Live macOS readings showed pressure rising at 70 to 80% used, so a usage limit would hide it.
The Collector reads `kern.memorystatus_vm_pressure_level` with a read-only `sysctl` query, mapping 1 to `normal`, 2 to `warning`, and 4 to `critical`.
These values follow [XNU's pressure notification mapping](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_memorystatus_notify.c).
The optional field keeps Report schema version 1.
An unavailable probe or an unknown pressure value omits pressure and preserves the other Vitals.
A macOS sample without pressure is unknown for this judgment. A normal pressure reading is known non-busy evidence.
A zero memory total is unknown. Older samples without a recorded platform cannot establish high memory use.
The sample inspector and the High memory Condition page name the processes holding the most memory, with each one's resident memory and the time of the sample that carried them.
The sample inspector inspects the selected sample. The Condition page inspects the newest sample of the window it charts: the System's newest sample while the Condition is open, or the newest sample at or before its clearing.
They read the newest sample carrying `topByMemory` that is at or before the inspected sample, at most two minutes older than it, and within its uptime, so from the same boot.
Two minutes covers the Collector's one-minute cadence and one sample missed by a failed process read.
With no such sample, or an empty list, they show nothing, not even the heading.
When the Hub raises or re-raises a High memory Condition, live or while recording an episode from delayed Reports, it finds the list for the sample it judged by the same rule and ends the reason with `; largest: ` and each holder's name and resident memory, largest first, in GiB with one decimal or in MiB under 1 GiB, such as `largest: postgres 3.1 GiB, node 1.2 GiB, bun 800 MiB`. A name is cut at 30 characters. With no such list, the reason is unchanged. The newest sample in that range decides, so an empty list means no holders, as on the dashboard. An uncertain-load reason and High CPU never carry holders. A recovery repeats the Condition's last raise reason, so its Activity line can still name the holders from that raise.

Raising and escalation require enough measured busy time.
A new current Condition also requires a latest sample no older than two hours.
Old backlogs can add completed historical episodes while incomplete old episodes wait for fresh evidence.
An open level is retained while unobserved intervals could still make that level qualify.
Recovery therefore requires enough known non-busy time to rule out the old level, even if every unknown interval were busy.
CPU can step down from warning to note or clear. A latest sample older than two hours cannot lower or clear an existing current Condition.
Historical replay still records already completed episodes from an old backlog.
A quiet Collector alone does not move a window or change the judgment.
If a clock rollback leaves every eligible sample behind the evaluated cursor, current judgments hold until the sample timeline catches up.

The Hub replays newly stored readings in sample order and records qualifying episodes even when later readings in the batch establish recovery.
Transitions use the Hub's evaluation time, following ADR-0017. Their reasons identify the sampled window.
A durable per-System cursor commits with the Conditions, preventing repeated evaluation or Report retries from recreating completed episodes.
Newly stored readings behind that cursor mark the System for historical replay. Sample-time spans identify recorded episodes, so replay adds unseen completed episodes without duplicating overlapping history or changing a later open occurrence.
On first evaluation, the Hub scans the raw samples it still holds. Raw retention bounds retrospective detection.
An unfinished historical episode keeps a pending sample-time boundary across evaluation passes.
Later batches replay from before that boundary until observed recovery records the episode, including when an old backlog meets fresh quiet samples.
The Hub stores whether the latest evaluated CPU and memory intervals were known.
The dashboard uses that coverage only when it matches the newest sample, keeping unknown evidence distinct from the stored level.
Only raw samples carry pressure. Existing Vitals rollups and insight views keep their current shape.

Load limits live in `[conditions.cpu]` and `[conditions.memory]` in `hub.toml`, or the equivalent JSON objects.
CPU fields default to `percent = 90`, `noteMinutes = 30`, `noteWindowMinutes = 60`, `warningMinutes = 120`, and `warningWindowMinutes = 240`.
Memory fields default to `percent = 90`, `warningMinutes = 30`, and `warningWindowMinutes = 60`.
These defaults were checked against 12 days of live readings from four Systems: they raised one CPU note, during several hours of sustained build work, and no warnings.
`[conditions.systems.<System>.cpu]` and `[conditions.systems.<System>.memory]` override individual fields, inheriting the rest.
Percentages must be greater than zero and at most 100. Durations and windows range from 0.25 to 18,720 minutes, within raw retention.
Each duration must fit its window. CPU's note duration must be less than its warning duration, and its note window cannot exceed its warning window.
Unknown fields and invalid inherited combinations stop `serve` before it opens the database.
Restarting the Hub applies changed limits to subsequent judgments, including its latest stored window, without rewriting recorded history.

### Core count

Each Vitals sample may carry `cpu.cores`, a positive integer up to 65,536 counting the logical CPUs the operating system reports online, not a container's CPU quota or affinity. The Collector uses the length of `os.cpus()`, the same readings it uses for CPU timing. Missing or invalid counts are dropped without rejecting the Report (ADR-0004).
The Hub keeps the count of a Report's newest sample, with that sample's time, in `systems.cpu_cores` and `systems.cpu_cores_at`. It replaces them when that sample is strictly newer than the stored time, or when the stored time is more than the future-sample tolerance (five minutes) ahead of receipt; a sample itself more than the tolerance ahead of receipt never sets them. A Report whose newest sample omits the count preserves the stored value and time.
When known, the System overview's 1-minute load chart names the current count in its note and draws a dashed line at the latest reported count across the range, including it in the scale.

### Hot processes

The Hub raises `hot_process` for an individual process above 0.5 CPU core for 30 measured minutes within an hour at note,
or 120 measured minutes within four hours at warning.
One core means one CPU second per elapsed second, regardless of the System's core count.
Equality with the core limit is quiet. Duration equality qualifies.
Only the process's own user and system CPU time counts, excluding descendants and reaped children.
Each subject identifies a boot, PID, exact kernel lifetime identifier, and reported executable name. Separate lifetimes never share busy time.
Reasons and dashboard labels name the executable and PID.

#### Process observations

The Collector shares one process-table pass with Harness tracking per Vitals sample.
An optional `processes` field carries the five hottest measured processes, each with its executable name, PID, lifetime identifier, CPU cores, and resident bytes.
It never carries arguments or environment variables.
While a Collector runs, at most one sample in any minute also carries `topByMemory` in `processes`: the five processes with the most resident memory, largest first and tied by PID, each with its executable name, PID, lifetime identifier, and resident bytes.
The Collector attaches it to its first sample with process evidence and then to the first such sample at least 60 seconds, on its monotonic clock, after the last one that carried it.
The cadence lives in the running Collector, so a restart attaches the list to its first sample again, which can fall within a minute of the last list before the restart.
The Collector takes them from the same table pass and validates their names as the hottest processes' names are validated.
It names them only after it has named the hottest processes, and it only reads recorded names: the list records no name and marks no PID unknown, so it never changes a hot process's name, the census, or hot-process evidence.
A holder takes its recorded name, so a process on both lists carries one name. A holder whose executable changed from its recorded confirmed name takes its current executable, because the list shows what runs now and only the hottest processes' path records the change.
A holder with no recorded name takes its executable, or the platform's accounting name when the executable is unreadable.
It skips a holder with no lifetime identifier or with an empty or invalid name or executable, and takes the next largest in its place.
The list therefore names the largest holders the Collector could identify. It can hold fewer than five and can leave out a larger holder it could not name.
The list needs no CPU baseline and makes no census claim, so it is valid with a partial census or a zero interval, and it never establishes a process's absence or exit.
Resident memory counts shared pages in every process that maps them, so the rows overlap and are never summed.
A sample without `topByMemory` has not reported it. The Hub and dashboard treat its absence as not reported, never as no processes; older Collectors never send it, and other samples omit it.
More than five entries, a repeated PID, or an invalid entry is a Collector bug and makes the process observation invalid, as a malformed `top` does, so the sample keeps its other Vitals without `processes`.
An older Hub drops the unknown field and keeps the rest of the process observation.
Executable lookup falls back to the platform's accounting name when unreadable, which can be truncated.
The first reported fallback name stays attached to that lifetime, so changing an accounting name or losing read permission cannot clear a still-hot process.
The Collector keeps these names and confirmed executable names in `process-names.sqlite` under its configured state directory.
Collector restarts preserve those labels while discarding CPU baselines. Confirmed absence, replacement, or a new boot removes the old name.
Only a change between two confirmed executable names establishes an executable replacement.
An empty or invalid name leaves that PID unknown without discarding other processes.
Linux uses its boot ID and kernel start ticks. macOS uses `kern.bootsessionuuid` and libproc's full 64-bit process unique identifier.
XNU exempts `PROC_PIDUNIQIDENTIFIERINFO` from the same-user check, allowing root-owned processes to be observed without the privileged BSD start-time query.
The [kernel access policy](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/proc_info.c) and [API structure](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/proc_info_private.h) define this query.
A denied unique-identifier query leaves that process unknown.
CPU rates use monotonic elapsed time. A baseline, a counter decrease, changed identity, or invalid interval contributes no busy time.
Credited intervals cannot exceed 15 seconds, the monotonic interval, the wall-time interval, or the increase in uptime.
A wall-time or monotonic gap over 30 seconds is unknown. Failed probes omit process evidence while preserving host Vitals.
Harness tracking consumes a successful table read even when host Vitals fail.
A host Vitals read has a 15-second deadline. A timed-out read stays the only host read in flight until it settles, and its late result is discarded.
Later sampling attempts still read processes while that host read is pending.

#### Census coverage

A complete census includes every enumerated PID, unreadable PIDs, and the highest measured CPU rate omitted from the top five.
An omitted process is known quiet only when its PID was readable and the omitted ceiling does not exceed the Hub's core limit.
Otherwise its CPU is unknown. Absence from the top five alone never establishes recovery or exit.
Each census list is limited to 4,096 PIDs. Overflow makes the census partial, disabling absence and omitted-quiet inference.
Top-five readings remain usable with a partial census.
Report delivery splits batches by encoded bytes as well as sample count, preserving the Report size cap.

Measured busy time, unknown intervals, freshness, level changes, historical replay, and recovery follow the load rules above.
An alive process can step down or clear after enough measured quiet time rules out its held level.
A fresh complete census that no longer contains its PID confirms exit and clears immediately.
A changed boot, a replacement lifetime identifier, or a confirmed executable replacement also ends the previous subject.
A present PID outside the top five does not confirm reuse. Its earlier lifetime can remain uncertain until replacement or absence is observed.
Old evidence cannot lower or clear a current Condition, including by exit.
The Hub stores coverage for each subject, and the dashboard uses it only when it matches the latest Vitals sample.
A quiet Collector, missing fields from older Collectors, and unreadable processes never establish recovery.

#### Process configuration

`[conditions.process]` configures `cores = 0.5`, `noteMinutes = 30`, `noteWindowMinutes = 60`,
`warningMinutes = 120`, and `warningWindowMinutes = 240` by default.
`[conditions.systems.<System>.process]` overrides individual fields, inheriting the rest.
The core limit must be finite and positive. Durations and windows use the load bounds and ordering rules above.
Invalid inherited combinations stop startup before database access. Restarting the Hub applies changed limits without rewriting history.
Process evidence remains in raw Vitals samples and does not change Vitals rollups or Session insight.

## Update Conditions

The Collector observes package-manager metadata independently of provisioner records, following [ADR-0018](decisions/0018-collector-checks-package-managers-on-a-schedule.md).
It never installs software, refreshes repository metadata, changes ownership, or reboots a System.
A provisioner's Application records retain their recorded versions.

Checks run at startup and every six hours after the preceding pass finishes, independently of Vitals and Report delivery.
They never overlap or replay intervals missed during sleep.
`[updates]` in `collector.toml`, or its JSON equivalent, accepts `intervalHours = 6` by default.
The interval must be finite, at least one second (`1/3600` hours), and at most 596 hours.
Local path settings are `apt`, `aptListsDir`, `dpkgQuery`, `osRelease`, `rebootMarker`, `homebrewPrefixes`, and `homebrewCacheDir`.
Paths must be absolute. Homebrew prefixes list at most 14 distinct installations.
The defaults use standard operating-system locations and the Collector account's Homebrew cache.
A package manager the System does not have sends no entry. A default Homebrew prefix is a guess, so one where `bin/brew` does not exist sends none; one where the Collector cannot tell, such as a prefix it may not read or a `bin/brew` link that points nowhere, produces unavailable coverage. A prefix `homebrewPrefixes` names is expected, so one without `bin/brew` produces unavailable coverage.
On Linux, APT is covered only when the `osRelease` file names a Debian-family OS, whatever APT paths are configured. A readable `osRelease` that names another OS sends no APT entry when the `apt` executable is not there either; where it is, the OS may be Debian-derived under a name the Collector does not know, so APT coverage is unavailable. An `osRelease` that is missing, that the Collector cannot read, or that has no `ID` naming its OS produces unavailable APT coverage.

On Debian-family Linux, APT lists upgradable packages using existing local package indexes, with a separate complete `dpkg-query` census of installed packages.
APT identities include package architecture.
A security suite explicitly named by APT establishes security status. Other packages retain unknown security status.
Missing indexes, malformed output, command failure, or inaccessible metadata produce unavailable coverage, never an empty successful list.
The metadata timestamp is the modification time of the package-index directory, which changes when APT commits any list file it downloaded. Index files are not used, because APT stamps each with its server's last-modified time. The timestamp is not the time Heimdall queried APT. A refresh that downloaded nothing leaves it older, and a partly failed refresh still moves it, so one failing source can look current.
The Debian-family reboot-required marker reports an already required reboot. Its absence on another operating system establishes nothing.

Homebrew coverage requires the Collector account to own the installation.
The Collector reads installed receipts and verifies cached signed API metadata locally, without running Homebrew or triggering its network fallback.
Unsupported cache layouts, receipt provenance, or version comparisons produce unavailable coverage.
A separate account requires a different execution arrangement before it can be observed. The Collector performs no automatic account switching.
macOS Software Update coverage remains unavailable because no supported cache-only query has been verified.
A pending operating-system update that requires a restart is distinct from an already required reboot.

### Report evidence and freshness

The optional v1 `updates` section carries `managers` and `reboot`, bounded to 1 MiB of JSON.
Each manager identifies its `manager` and `installation`, retains `observedAt`, and carries an available or unavailable `result`.
An available result holds `metadataAt` and pending `updates`, each with `name`, `installed`, `available`, and `security`.
Unknown versions, metadata age, and security status are `null`.
An optional complete `installed` census carries its own `observedAt` and package `names`.
Its optional `versions` entries carry a package `name` and confirmed fully installed `version`; every entry names a package in the census.
Partly installed or partly configured packages remain present in `names` but have no confirmed installed-version entry.
The reboot observation carries `observedAt` and either an available `required` boolean or an unavailable reason.
The schema lives in `packages/schema/src/updates-section.ts`.

The Collector sends changed observations and repeats them hourly using their original observation times.
Failed delivery retries the section. Resending a cached observation does not make it new evidence.
An oversized observation becomes unavailable coverage, with no truncated successful package list or census.
The Hub orders observations independently per manager installation and for reboot-required, ignoring repeated or older observations.
`managers` lists every package source the Collector covered in the pass that made the section. The pass's time is the newest `observedAt` among its managers and its reboot observation. The Hub retires a stored package source of the System that the section leaves out when its stored observation is older than the pass's time, or more than five minutes ahead of the Hub's clock: its pending packages leave, its `pending_update` Condition clears in the Report's transaction, and the dashboard no longer shows it. A section whose pass time is more than five minutes ahead of the Hub's clock retires nothing. The Hub applies the rule to every section it receives, a repeated one included, so a package source stored from an earlier pass whose Report arrived late is retired by the next repeat. The Hub keeps the time of the latest pass that left the package source out, so only an observation newer than that time stores it again; a late Report from an earlier pass cannot bring it back, even after the Hub's clock steps back. A retired package source's installed census no longer gives Services their installed versions. Retiring differs from unpairing's withdrawal, after which an identical cached observation is accepted again.
After unpairing withdraws a Condition, re-pairing can reconfirm an identical cached observation with a new pending age.
Evidence more than five minutes ahead of the Hub's clock is ignored.

Repository-based recovery requires a successful query observed within 24 hours and known metadata no older than seven days, including equality at both boundaries.
A complete local census observed within 24 hours can independently prove that a previously pending package was uninstalled.
The same census can prove installation of the previously reported candidate when its confirmed installed version exactly matches that candidate.
This evidence does not depend on repository metadata age or on a successful repository query.
The census must be at least as recent as the package's last positive observation.
A newer observation still listing the package as pending prevents either local recovery inference.
An unknown candidate or installed version cannot prove installation.
An installed version that differs from the previous candidate, including a newer version, cannot use this recovery exception.
Unknown, stale, failed, inaccessible, missing, disabled, or unsupported evidence alone cannot clear or lower an open update Condition of a package source the Collector still reports.
Metadata maintenance remains outside the Collector, so a quiet update list is not proof that a System is current.

### Identity, age, and clearing

The Hub raises and grades update Conditions once a minute under each System's lock.
It commits fresh recovery and clearing with the Report, so a later observation cannot erase recovery before the next judgment.
`pending_update` has the subject `JSON.stringify([manager, installation])`: one Condition for each package source on a System, however many packages are pending in it.
The Hub keeps one row of evidence for each pending package, with its own security age, and the Condition's reason counts them, such as "6 APT packages are out of date, 2 of them are security updates."
A package joining or leaving the package source changes the reason's counts and preserves the open occurrence and its pending age. A newer candidate version keeps the occurrence and its age; it changes the reason only when it changes the security count.
Ordinary pending updates raise notes. A package source is a warning when any of its packages is a confirmed security update that has waited more than three calendar days; otherwise it is a note.
The security age of a package starts when the Hub first receives positive security evidence for it, rather than a package release date or a backlogged observation's time.
Unknown security evidence preserves an established security age.
Fresh evidence explicitly identifying a pending update as non-security can reset that package's age.
An open warning is lowered only when no package qualifies and fresh evidence establishes the security of every package left in the package source.

`reboot_required` has an empty subject. It raises a note and becomes a warning after more than seven calendar days from Hub confirmation.
Sleep and a quiet Collector do not pause either age.
The defaults are `securityWarningDays = 3` and `rebootWarningDays = 7` in `[conditions.updates]` in `hub.toml`.
`[conditions.systems.<System>.updates]` overrides individual fields and inherits the rest.
Each value must be finite, positive, and no greater than 3650 days. Restarting the Hub applies changed limits without rewriting history.

A fresh successful update list that omits a pending package removes that package from its package source, and the Condition clears with the last package it lists.
Authoritative fresh local proof of uninstallation or exact installation of a package's previously reported candidate also removes it.
A fresh explicit absence of the Debian reboot-required marker clears reboot-required.
A package source the Collector stops reporting, because the System no longer has the installation or the Collector's configuration no longer covers it, is retired with its packages, as above.
A missing executable at a configured prefix, a failed lookup, or lost installation access is unavailable coverage, which does not establish subject removal.
Database migration 30 merged each System's open per-package occurrences into one for each package source: the earliest-raised occurrence stayed open under the package source's subject at the worst level of the group, and the rest closed with a note that they were merged.
Unpairing clears update Conditions at the next judgment. A later recurrence starts a new occurrence and age.
The dashboard uses stored Hub levels and dates update evidence independently of Vitals and Last seen.

## Drift

The Collector hashes every file in its `files` records with SHA-256 when it starts, right after the `files` records change, and an hour after the last time it hashed them. Recording a run, an application, or the same `files` record again does not start a pass. It follows symbolic links and hashes one file at a time, reading each as a stream, so a large file is never held in memory, and reading no more than the file's size when it opened it, so a file that keeps growing cannot stall a pass. It reads no file a provisioner keeps as its own record, and hashes only the paths its own `files` records name. A pass stops between chunks when the Collector stops. A read that hangs, as on an unreachable network mount, cannot be cancelled and holds the pass until the operating system returns. Each file is in one of four states:

- **Matching**: the content hashes to the recorded value.
- **Drifted**: the content hashes to another value.
- **Missing**: no file exists at the path, including a symbolic link whose target does not exist, or a path under something that is not a directory.
- **Unreadable**: the Collector could not read the content, such as when permission is denied, when the path is a directory, a device, or a named pipe, or when symbolic links loop.

The Collector reports every file that is not matching in the `checks` section described under [Reading the records back](#reading-the-records-back), with the record that names it, the state, and `since`, the Collector's clock when it first saw the file in that state. A file that stays in one state keeps its `since` for as long as the Collector runs, and one that changes state takes the time of the pass that saw it. A restart forgets `since`, so a file still mismatched then takes the time of the first pass after it. The section also lists, for each `files` record the pass hashed, the record's name and its digest.

A record's digest is the SHA-256, in lowercase hexadecimal, of its files in path order, compared by UTF-16 code unit, each written as the path, a NUL byte, the recorded `sha256`, and a newline. The order in which the provisioner listed the files does not matter. A record and the checks about it reach the Hub apart, so the Hub computes the digest of each `files` record it mirrors and trusts the Collector's verdict on the record only when the checks list the record with the same digest. A record the checks do not list, or list with another digest, has not been judged as the Hub knows it, and every path it names is unknown.

The Hub judges every System's checks once a minute, in the same pass as the [job Conditions](#job-conditions) and the [System Conditions](#system-conditions), after them. Drift is one Condition per path, whichever records name it, and its subject is the path.

- **Drift** is raised for a path that a judged record names and the checks list as drifted or missing. Its reason says whether the file changed or is missing, and names the first such record by name, compared by code unit; the Condition takes the new reason when the file goes from one to the other. A path several records name is raised if any judged record shows it drifted or missing.
- **Drift clears** when every record that names the path was judged and shows the file matching, and when no `files` record the Hub mirrors names the path at all, which is how forgetting a record clears its Drift. Neither clears while any `files` record is unreadable.

Drift stays as it is while what decides it is unknown: while the Collector reports the path unreadable, for the paths of a record the checks did not judge as the Hub mirrors it, while the System's record set is over budget, while the System has never sent checks, and while any `files` record is unreadable, whether the Collector could not read it or the Hub does not know its shape, since that record may name the path. While a `files` record is unreadable no path's Drift clears, though a path a judged record shows drifted or missing is still raised. A files part over budget judges no record, so it leaves every path a record names as it is, but a path no record names clears, so forgetting a record clears its Drift even then. A Condition raised for a path the Collector can no longer read therefore stays open until the Collector reads it again, or the record is forgotten, which clears it only while no `files` record is unreadable.

## Service down

The Collector checks every `service` record once a minute, in a loop of its own, so the hourly file hashing never delays it. A Service has a supervisor check, and a health check beside it when its record has a `health` URL, so one Service can fail two ways. Each check is in one of five states:

- **Up**: the supervisor says the Service is running, or the health URL answered with a 2xx or 3xx status.
- **Stopped**: the supervisor says it is not running.
- **Unhealthy**: the health URL did not answer with a 2xx or 3xx status, or did not answer at all.
- **Unknown**: the Collector could not ask the supervisor, or got no answer; or the Collector could not make the health request, as when it has run out of file descriptors.
- **Unchecked**: the Collector has nothing to check, which holds for a `none` Service with no `health` URL.

For a `systemd` Service the Collector runs `systemctl show --timestamp=us+utc --property=ActiveState,SubState,LoadState,NRestarts,ActiveEnterTimestamp,ActiveExitTimestamp,Result,ExecMainStatus -- <unit>` and for a `systemd-user` Service the same with `systemctl --user`, so the first asks the system manager and the second the account's user manager. The states decide the check; the other properties are what the Collector logs [Service stops](#service-stops) from. `--timestamp=` needs systemd 247 or later. It runs `systemctl` by absolute path, from the first of `/usr/bin`, `/bin`, and `/usr/local/bin` that has it, since a launchd agent or a systemd service has a minimal PATH, and gives it 5 seconds before it kills it. An `ActiveState` of `active` is up, including a unit that exited and remains. Any other `ActiveState` is stopped, including `activating`, which a unit that fails and restarts shows between attempts, and so is a unit systemd does not know (`LoadState=not-found`). A check is unknown when `systemctl` cannot reach the manager, as when the account has no user bus (the error says it failed to connect to the bus, or that systemd was not booted), when it exits non-zero for any other reason, when it times out or cannot run, when it is not installed, or when its answer lacks the states asked for or is not about exactly one unit. A stopped Service is therefore never confused with one the Collector could not ask.

For a `launchd` Service the Collector runs `/bin/launchctl print <domain>/<label>`, first in `gui/<uid>`, the GUI login domain of the Collector's account, and then in `system` if the first does not have the label, giving each 5 seconds. Only an agent loaded in that GUI domain and a daemon loaded in the system domain are found: an agent bootstrapped into `user/<uid>`, or into another account's domain, reads as not loaded. A label with a running process is up: `state = running` in the service's own fields, or a `pid` of digits. A label that is loaded with no running process is stopped, and its detail gives launchctl's `state` and, when it prints them, the `last exit code` and `last terminating signal`, such as `state = not running, last exit code = 78`; this includes an agent that launchd is holding back after it exited. A label neither domain has loaded is stopped with the detail `not loaded`. launchctl means a domain does not have the label only by exit status 113 together with the message "Could not find service", on either output stream and in any case; `service status` reads it the same way. A check is unknown for any other failure: another exit status, whatever it printed, a timeout, a launchctl that cannot run (it is not on a Linux System), output with no `state` for the service, or an account with no user id. A domain that fails to answer makes the check unknown without asking the next, since the label may be loaded there. So when the Collector's GUI domain itself cannot be asked, as for a Collector running as root or on a System with no GUI login session, every launchd check is unknown and the system domain is not asked. A `launchd` `label` may not contain `/`, since `launchctl print` reads it as part of the target; such a record is refused.

A `launchd` `service` record is for an agent or daemon meant to stay running, one with `KeepAlive`. An agent that launchd starts on demand or on a schedule, and is idle between runs by design, reads as stopped and raises Service down. Record such an agent as a `job`, or as a Service with `supervisor: none` and a health URL.

For a `docker` Service the Collector asks the Docker Engine API of its own account, which is rootless Docker by default, with no `docker` CLI: `GET /containers/<container>/json` over the Engine's unix socket, with the container name percent-encoded, no redirect followed, at most 1 MiB of the answer read, and 5 seconds to answer. The socket is the one in `DOCKER_HOST` when that is a `unix://` URL with an absolute path; otherwise `docker.sock` in `XDG_RUNTIME_DIR`, when that is an absolute path; otherwise `/run/user/<uid>/docker.sock` for the account's own uid. The Collector reads these from its own environment and never reads Docker's configuration. A provisioner whose containers run under another daemon, such as rootful Docker or Podman, sets `DOCKER_HOST` in the Collector's service environment. There is no `/var/run/docker.sock` fallback: the rootful daemon is another daemon, and it answers 404 for containers the account's own Engine runs, which would read as a false down. A `DOCKER_HOST` that names another transport (`tcp://`, `ssh://`, or a relative socket path) makes the check unknown, with a detail that says so.

The recorded `container` is the container's name without the leading `/` that the Engine shows in its `Name`, and a name is better than an ID, since an ID changes when the container is recreated. A container whose state is `running` is up. A container that is `exited`, `created`, `paused`, `restarting`, or `dead` is stopped, with a detail such as `status exited, exit code 137`, where the exit code is given for `exited` and `dead` only; the status decides paused and restarting, which the Engine also reports as running. An answer counts only when it is for the container asked for: its `Name` is `/<container>`, or the recorded value is 12 to 64 lowercase hexadecimal digits and the answer's `Id` starts with it, since the Engine also looks a name up as an ID prefix and can answer for another container. An answer for another container is stopped, with the detail `no such container`, as is a 404 whose JSON `message` says no such container (Docker and Podman both do); a 404 that does not say so, such as a proxy's `page not found`, is unknown. A socket that is missing, refuses the connection, or denies permission, a timeout, a redirect or any other HTTP status than 200 and 404, an answer over the size cap, and an answer that is not JSON with a boolean `State.Running` are unknown. Docker's own `HEALTHCHECK` (`State.Health`) is not read; the health URL covers health. The same answer's times, restart count, and exit code are what the Collector logs [Service stops](#service-stops) from.

The health check requests the record's `health` URL with a `GET`, at the same time as the supervisor check. The URL is limited to loopback when it is recorded, the Collector ignores any proxy setting in its environment (`HTTP_PROXY`, `http_proxy`), and it does not follow a redirect, so the request goes to that address and nowhere else. It gives the URL 5 seconds to answer. A 2xx or 3xx status, a redirect included, is up. Any other status, a refused or reset connection, an answer that is not valid HTTP, or no answer in 5 seconds is unhealthy, with a `detail` such as `HTTP 503`, `connection refused`, `connection reset`, `invalid response`, or `timed out after 5 s`. A request the Collector could not make for its own reasons says nothing about the Service, so that check is unknown. The Collector discards the response body without reading it, and sends no credential. A `none` Service has no supervisor to ask, so its health URL is its only check, and the Collector sends no supervisor check for it; with no `health` URL it sends one unchecked supervisor check.

Each check carries its state, a short `detail` of at most 200 characters, such as `ActiveState=failed`, `LoadState=not-found`, or `bus unavailable`, and `since`, the Collector's clock when it first saw the check in this state. The Collector reports them in the `services` part of the [checks section](#reading-the-records-back), which it sends again only when a check's state, detail, or image changes and hourly like the rest of the section, so a Service whose check is unchanged causes no resend. A restart forgets `since`, and so does a pass that cannot read the records, which also leaves the services part out of the section until a pass works, so the Hub holds what it has. A Service recorded again under another supervisor or target starts a new `since`.

The Hub judges Service down once a minute for every System, in the same pass as the other Conditions and after Drift. It is one Condition per Service, whatever checks the Service has, and its subject is the Service's name.

- **Service down** is raised for a Service the Hub mirrors a record for once any of its checks has been failing, stopped or unhealthy, for 2 minutes. Its reason says why the Service is down, such as `Stopped: ActiveState=failed.` or `Unhealthy: HTTP 503.`, and names the first check that has failed for 2 minutes, the supervisor check before the health check, so a Service whose two checks both fail has one Condition and a reason that does not depend on the order of the Report; a Condition that stays open takes the newer reason when it changes. The Hub counts the time a check has been failing as awake time, the way [job overdue](#job-conditions) counts the awake time after a scheduled time, but per 15-second Vitals sample: 15 seconds for each sample the System took after the check's `since`, from the raw samples the Hub keeps. A check that has failed for 8 samples has failed for 2 minutes, wherever `since` falls in a 5-minute rollup bucket. Samples and `since` are on the System's own clock, so the Hub's clock is never compared with it and counts for nothing, and a System whose clock is off by a steady amount is judged as right as one whose clock is exact; a clock stepped while a check is failing shifts the count by the step. Samples a System stamped ahead before its clock was set back still count, so a check that starts failing soon after such a correction can be raised early. A quiet Collector and sleep add no samples, so they add no time: a System that goes quiet after a Report that said stopped raises nothing however long it stays quiet, and one that wakes after sleeping through most of the 2 minutes is not raised until it has been awake for the rest.
- **Service down clears** when every check the Collector made passes, and when no `service` record the Hub mirrors names the Service, which is how forgetting a record clears it. Forgetting does not clear it while any `service` record is unreadable, whether the Collector could not read it or the Hub does not know its shape, since that record may be the Service. A cleared Service down stays in the System's history until [`heimdall-hub purge service`](#purging-a-forgotten-service) deletes it.

Service down stays as it is while what decides it is unknown: while any of the Service's checks is unknown and no other check has failed for 2 minutes (a health URL that has failed for 2 minutes raises Service down even while the supervisor check is unknown, since the failure is direct evidence), while a check that fails has not yet failed for 2 minutes of the System's awake time, while a Service has only unchecked checks, while the System has never sent checks or its checks carry no `services` part (a Collector older than Service checks), while the `services` part is over budget, and while the System's record set is over budget. A `files` part over budget does not stop Services from being judged. A check for a Service the Hub mirrors no record for is not judged.

## Service stops

A Service can stop and run again between two checks, or within the 2 minutes Service down waits, and leave no failed check behind. The supervisor still holds what happened, so at each check the Collector also compares the supervisor's own facts with a baseline it keeps per Service, and logs each stop it finds ([ADR-0021](decisions/0021-the-collector-logs-service-stops-and-the-hub-raises-a-note.md)). The Collector logs stops of `systemd`, `systemd-user`, `docker`, and `launchd` Services.

For a systemd unit the facts are the time the unit last entered its running state (`ActiveEnterTimestamp`) and last left it (`ActiveExitTimestamp`), its automatic restart count (`NRestarts`), and how its last run ended (`Result`, such as `success`, `exit-code`, or `signal`, and `ExecMainStatus`, the main process's exit status or signal number). The baseline is the facts of the last check that read them, and the boot they came from, which the Collector reads from `/proc/sys/kernel/random/boot_id` on Linux and from `sysctl -n kern.bootsessionuuid` on macOS. It is kept in `stops.sqlite` in the Collector's state directory, apart from the records, so a Collector restarted within one boot compares its first check with the baseline it kept, and finds a stop that happened while it was down.

- **A stop** is a check whose unit left its running state at another time than the baseline holds. It is logged with `stoppedAt`, when the unit left its running state, and `startedAt`, when it ran again. A stop still under way at the check is logged at once with `ongoing` true and no `startedAt`; later checks that still see the unit stopped carry its restarts and latest result into the same stop, and the check that sees the unit running again ends it. A check logs at most one new stop per Service, so a restart storm logs at most one stop a minute, each with the restarts since the check before, and two stops within one check read as one, since systemd counts only automatic restarts.
- **The result and exit status** are those of the last check that saw the Service stopped and could read them; a check that sees it stopped with neither, as a Docker container created to replace one that ended, keeps those it had. systemd forgets both when the unit starts again, so a stop that began and ended between two checks is logged with neither.
- **`restarts`** is how many automatic restarts systemd counted during the stop. A count lower than the baseline, as after `systemctl reset-failed`, becomes the new baseline, and only the times decide whether a stop happened.
- **No stop is inferred** when the Service has no baseline yet, as at its first check; when the boot differs from the baseline's, so a reboot is no stop of every Service; when the check is unknown, or `systemctl` answers a time in another form, which leaves the baseline as it was; and when the boot cannot be read. A stop under way when the System rebooted, or when its record was forgotten, ends with no known `startedAt`. A health check never logs a stop, and neither does a `none` Service.

For a Docker container the facts come from the same `GET /containers/<container>/json` answer the container check reads: when the container last started (`State.StartedAt`) and finished (`State.FinishedAt`), the restarts its restart policy made (`RestartCount`), and how its last run ended. The result is `oom-kill` when `State.OOMKilled` is true, and otherwise `success` for an `ExitCode` of 0 and `exit-code` for any other, which is also the exit status. The Collector reads how the last run ended only while the container is `exited`, `dead`, or `restarting`, since Docker forgets it when the container starts again, as systemd does. A container that is `restarting` is stopped, and any other the Engine says is running has run again. A pause changes neither time, so it is no stop of its own, but it ends a stop under way. The Engine's zero time, `0001-01-01T00:00:00Z`, and any time before 1970 are times it does not hold. A time is read with its offset, which Podman gives, and a time in any other form infers nothing at that check, as for systemd. A container that never finished takes its creation (`Created`) as when it last stopped, since the Engine forgets a container it replaced. A recreated container, as after a deploy, is therefore a stop from the new container's creation to its start, and one seen before it starts is a stop under way. A start or restart from outside the restart policy, by hand or by the daemon, sets `RestartCount` back to 0, which becomes the new baseline. A container name that points back to a container seen before, as when containers are swapped by renaming, shows that container's stop again, which is the stop already logged and not a second one; the swap itself reads as a stop of the Service. The boot is the System's, read as for systemd, on macOS as well.

For a launchd label the facts come from the same `launchctl print` answer the label's check reads: how many times launchd started the label since it was loaded (`runs`), the `pid` of its process while one runs, and how its last run ended. The result is `signal` when launchctl prints a `last terminating signal`, with the number it gives after the signal's name, as in `Killed: 9`, as the exit status; otherwise `success` for a `last exit code` of 0 and `exit-code` for any other, which is also the exit status. A label that never exited has neither. A label neither domain has loaded has no process and no runs. launchd holds no times, so the Collector also keeps when it last checked the label, whether it ran, and its pid, and times each stop by its own checks.

- **A stop** is a check that finds the run seen at the last check ended: the label has no process, another pid runs it when launchctl printed both, as after the label was loaded again, or launchd started it more often than the one start that brought it back from a stop. It is logged with `stoppedAt` at when the last check began, no later than the label was seen in that run, and `startedAt` at when the check that sees it running again had its answer, so the logged stop covers the real one, to the minute while the Collector checks each minute. A stop found after a gap in the checks, as after the Collector was down, is timed from the check before the gap.
- **The result and exit status** are launchd's, which it keeps when the label starts again, so a stop that began and ended between two checks carries how it ended. A label loaded again has never exited, so its stop carries the result of the last check that saw it stopped, if any.
- **`restarts`** is how many times launchd started the label during the stop, so a deliberate restart counts one, since launchd does not tell a restart it made from one it was asked for. A count lower than the baseline, as after the label was loaded again, becomes the new baseline.
- **No stop is inferred** in the same cases as for systemd, and when launchctl prints no `runs`. A label first seen with no process is no stop, and neither is its start.

The Collector keeps a stop until a Report carrying it is delivered, as [Reading the records back](#reading-the-records-back) describes, and keeps at most 1,000 stops per Service of those the Hub has not taken, each for 7 days after it last changed, so a long stop that has just ended is still sent; a stop under way is kept until it ends. A stop sends at most 2,147,483,647 restarts, the most the Hub takes. A stop log the Collector cannot open or write costs the stops, never the Service checks or the Vitals, and is warned about. Service down still decides whether a Service is down, and its 2 minutes are unchanged.

The Hub stores each stop by System, Service, and `stoppedAt`, with the Report's `sentAt` and the Hub's received time. Each view replaces every field of that stop, including nulls, in the Report's transaction. A view replaces the held one only when the held `sent_at` is no later than the incoming one, or later than the Hub's received time. This guard keeps newer evidence when an older Report arrives, and lets a corrected clock replace future-dated evidence. The dashboard reads the held stops through `GET /api/v1/service-stops`, apart from the records read described below.

Once a minute, after Service down, the Hub judges Service stops under each System's row lock, for every System that holds a stop or an open note, paired or not. **Service restarted** is one Condition per System and Service, with the Service's name as its subject and a fixed **note** level. The note stays open for 24 hours from the earlier of the latest stop's `stoppedAt` and the time the Hub last stored that stop. It clears after those 24 hours unless a newer stop has arrived, even without another Report and while the System is unpaired. A stop delivered later than that is stored but raises nothing. A current Service record or a failed check is not required, and forgetting a record does not end the note early.

The reason counts the latest run of stops, going back from the latest stop while each gap is at most 24 hours. It gives the first and last stop's `stoppedAt` in UTC, or the one time for a single stop. The latest result reads as stopped cleanly for `success`, failed with the result and exit status for any other result, or unknown when no check saw the Service stopped. An unknown exit status stays unknown, and a stop still under way says it is still stopped. Nonzero automatic restarts are counted across that run. Further stops and updates that end a stop change the reason without a Condition transition. The note never steps up and is never delivered. The dashboard marks restarted Services on the Services tab and links each Service page to the note with the Hub's reason and advice to read the Service's log.

The Hub prunes ended stops whose `stopped_at` is older than 90 days. Ongoing stops stay until they end. Pruning stops leaves their Conditions and transitions intact.

## Job run history

The [runs section](#reading-the-records-back) carries only each job's latest run and latest successful run, so a job that runs twice between two Reports, or during a delivery gap, would reach the Hub as one run. The Collector therefore also holds every run it keeps until the Hub takes it, and the Hub keeps each job's runs of the last 90 days, and its latest 14 runs however old, as its run history ([ADR-0023](decisions/0023-the-collector-holds-each-job-run-until-the-hub-takes-it.md)). The [job Conditions](#job-conditions) are still judged from the latest runs alone, and the records read still returns only those.

The Collector holds a run from when `record run` keeps it until a Report carrying it is delivered. It holds no second copy, so a run it prunes after 90 days, or removes when its job is forgotten, is no longer held, whether or not the Hub took it. A run recorded again with the same `started` is held again, including one the Hub already took. Runs the Collector kept before it first sent the section are held too, so the Hub's history starts with every run the Collector keeps. Pairing the Collector, with a new Hub or the same one, holds every run it keeps again, so a Hub whose System was purged and paired again, or one restored from a backup and then paired again, gets back the runs the Collector still keeps. Pairing counts as a change to each run, so a Report read before it settles none of them. A running Collector reads its identity only when it starts, so once `pair` stores another identity it sends no job runs until it restarts, and the Hub it still reports to never takes the runs held for the new one; it warns once. It compares the identity file with the one it started with after it reads the held runs, and `pair` stores the identity before it holds the runs again, so a pairing that lands while it reads either fails that comparison or leaves the runs held. An identity file it cannot read, as on an I/O error, decides nothing: it keeps the runs held and compares again with the next Report. Finding the held runs is an index lookup over the held runs alone, never a scan of every run kept, and the Collector looks again only when a run was recorded, pruned, or forgotten since it last looked, or while it still holds runs.

A run the section cannot carry is left out and no longer held: one the Collector cannot read from its own state, and one whose job name or fields break the rules of the [`jobRuns` section](#reading-the-records-back), which only a damaged state file holds. It therefore never takes one of a section's 1,000 places or holds back the runs after it, and the Collector warns once, naming its job and `started`. Recording it again holds it again. A failure to read the held runs costs the section, never the rest of the Report, and is warned about.

The Hub stores each run by System, job, and `started`, with `finished`, `exitStatus`, the output file's name and size when the run has an `output`, the Report's `sentAt`, and the Hub's received time, in the Report's transaction. It can store every time the run rules allow, from year 0000 to year 9999: PostgreSQL does not read year 0000 as text, so the Hub converts each time from epoch milliseconds, as it does for Service stops. Which runs it stores is decided as they arrive, as [Reading the records back](#reading-the-records-back) describes, and a run whose `started` or `finished` is more than 5 minutes after the Hub's clock is dropped there. A run the Hub already holds is replaced whole, a missing `output` included, but only when the held `sent_at` is no later than the incoming one, or later than the Hub's received time, the guard it uses for Service stops. A re-sent run is therefore stored once, and an older Report arriving late never replaces a newer view. A run is stored whether or not the Hub mirrors a record of its job.

When it prunes Service stops, the Hub prunes runs whose `started` is more than 90 days before its own clock, except each job's latest 14 runs by `started`, so a job that runs weekly or less often still has its last 14 runs once the Hub has taken them. The prune finds each job's latest runs through the run history's key, which leads with System, job, and `started`. A run that arrives already older than 90 days is stored, and goes at the next prune unless it is among its job's latest 14. Forgetting a job leaves its stored runs in place, so its latest 14 stay until [`heimdall-hub purge system`](#purging-a-retired-system) deletes them.

The run history (the `job_runs` table) and the latest runs the Hub mirrors (`mirrored_runs`) are separate, and they can differ. The Collector keeps a job's latest success past 90 days, which the history prunes once 14 later runs exist. A runs section over budget leaves the latest runs without jobs while the history stays full. A refused or held-back `jobRuns` section leaves a job's latest run in the latest runs but not yet in the history, for up to an hour, and a dropped run can leave the latest runs ahead of the history, which holds no run or an earlier version of it under its key until it is held again and the Hub takes it; dropping never changes a run the history already holds. A forgotten job leaves the latest runs but stays in the history. A reader of both, such as the dashboard, therefore takes a job's latest run and its status from the latest runs and the job Conditions, takes the history as the list of earlier runs, adds the latest run to that list when the history does not hold it yet, and shows runs only for jobs the Hub mirrors a record of. The dashboard reads the run history from the Hub's database ([ADR-0015](decisions/0015-dashboard-is-its-own-app-reading-the-hubs-database.md)); the records read and the job Conditions do not.

## Alert delivery

The Hub pushes Conditions at the alert level to one [ntfy](https://ntfy.sh) topic, as [ADR-0020](decisions/0020-the-hub-delivers-alerts-through-ntfy.md) decides. Notes and warnings are never pushed.

Delivery is configured in `[delivery]` in `hub.toml`, or the equivalent JSON `delivery` object. Without the section, delivery is off.

| Setting | Meaning |
| --- | --- |
| `url` | The ntfy server's address, `http` or `https`, such as `https://ntfy.sh`. |
| `topic` | The topic to publish to: 1 to 64 letters, digits, hyphens, or underscores. On a public server without a token, the topic name is the secret. |
| `token` | Optional. An ntfy access token, sent as a bearer token, for a reserved topic or a server that requires one. |
| `dashboard` | The dashboard's address, which each message links to. |

An unknown setting, a missing required setting, or an invalid value stops `serve` before it opens the database. The error names the setting and never its value. The Hub logs the server's host when it starts and never logs the topic or the token.

Every 30 seconds, the Hub compares the Conditions it stores with its record of deliveries. A delivery covers one identity (System, kind, and subject) for as long as it keeps reaching alert.

- **Push.** An identity at alert with no open delivery sends one high-priority message with the Hub's reason and how long the identity has been at alert. The delivery stays open across level changes and new occurrences, and sends nothing more while it is open.
- **Recovered.** Once the identity has stayed below alert for 10 minutes, cleared or open at a lower level, the delivery closes with one low-priority message. The message states the identity's current level, or that it cleared, and how many times the identity reached alert during the delivery. When the identity is back at alert by the time the message goes out, the message says so, and a new push follows it. Reaching alert again later opens a new delivery. The Hub reads when a delivery closed from the stored transitions, so a delivery that closed while sends were failing still closes, even when its identity has since returned to alert.
- **What is true now.** The Hub records a delivery only after ntfy accepts the message. A failed send records nothing, and the next pass tries again with what is stored then. An identity that reached alert and left it while ntfy was unreachable or the Hub was stopped sends nothing. One still at alert sends a single push. A delivery that was pushed earlier and closed meanwhile sends its recovered message, and an identity back at alert since then sends a new push after it. When delivery is first configured, the Conditions already open at alert send one push. Closed occurrences, such as backfilled history, never send.
- **Batching.** Recovered messages that come due in one pass go out as one message, then pushes as another. A message about one Condition opens that Condition's page on the dashboard. A message about several lists a line for each of the first 10, counts the rest, and opens the dashboard's Home page. Long titles and lines are cut short, so a message stays within the 4,096 bytes ntfy publishes.

### Failing status

The Hub stores when its current run of failed sends began, the first failure since the last successful send, in one row of the `delivery_status` table. A successful send clears it, and a pass that sends nothing leaves it as it was. The Hub records a delivered message before it clears the status, so a failed status write never causes a message to be sent twice or hides why a send failed. When `serve` starts without a `[delivery]` section, it clears the stored run, so turning delivery off leaves no stale status. Once the run is 10 minutes old, the supporting line of the verdict on the dashboard's Home page says "Alert delivery has failed since" and the time, also while no System is paired or none has reported. This is a status of the Hub, not a Condition: it changes no verdict, count, or list.

### Testing the channel

`heimdall-hub delivery test` reads `[delivery]` as `serve` does, including `--config`, sends one low-priority message titled "Heimdall test" that opens the dashboard, and prints the server's host. It takes the database like other commands, and a message that gets through clears the stored run of failed sends, so the dashboard stops saying delivery is failing before the next alert sends; a test that fails leaves the status as it was and never sets it. It exits 1 with the reason when `[delivery]` is missing or invalid, when ntfy cannot be reached, or when ntfy answers other than 2xx. It never prints the topic or the token.

### Silences

`heimdall-hub silence <system> --for <duration>` holds delivery for one System until the duration passes, and replaces any silence the System held. A duration is days, hours, and minutes, such as `30m`, `2h`, `1d`, or `1h30m`, up to 365 days. `heimdall-hub silence <system> --clear` ends the silence, and `heimdall-hub silence` alone lists the active silences with their end and time left. Only a paired System can be silenced, and unpairing a System ends its silence. A silence is stored in the Hub's database, so it needs no restart and survives one. It never hides a Condition or changes a System's health, and the dashboard keeps showing every Condition. While a System is silenced, the Hub sends neither its pushes nor its recovered messages. Nothing else is recorded when a silence ends; the next pass reconciles as usual. A Condition still at alert then sends its push with how long it has been at alert. A delivery pushed before the silence that closed during it sends its recovered message. A delivery pushed before and still open sends nothing more. A Condition raised and cleared during the silence sends nothing. The dashboard shows an active silence, its end, and the time left on the System's Fleet card and on every tab of its page, and changes nothing else it shows.

When two Hubs share a database, as during an upgrade, one delivery pass runs at a time across them, so a message is never sent twice. Delivery covers paired Systems only. An unpaired System's open Conditions send nothing, and unpairing a System closes its open deliveries without a recovered message. Each delivery records when it closed and, apart, when its recovered message went out, so a delivery closed without one is told apart whether its System is paired again or not. The Hub publishes with one JSON request to the server's address and treats a redirect as a failed send.

## Hub runtime status

The Hub records its own health in the single-row `hub_status` table. Once it
listens, and before any timer pass runs, it stores `version`, `started_at`, and
`delivery_configured`, a boolean that never includes a destination, topic, or
credential. A Hub that fails to start, such as one that cannot bind its port,
leaves the running Hub's row alone. `last_runs` maps each timer pass the Hub runs
(`listening`, `prune`, `conditions`, `parse`, `refresh`, `scale`, `upstreams`, `prices`,
and `delivery` when delivery is configured) to its schedule, `interval_ms` and
`budget_ms`, and, in epoch milliseconds, when its latest run started
(`started_at`) and finished (`finished_at`), when a run last succeeded
(`succeeded_at`), and, while its runs keep failing, when the first of them failed
(`failing_since`). Starting replaces the previous process's passes. A pass's
budget is the longest one run is meant to take: for refresh, its 10-second
budget plus one 30-second statement timeout; for prices, its 30-second fetch plus one 30-second statement
timeout for each of the five statements its write runs, the lock wait
included, 180 seconds in all; for every other pass, which has no time cap of its
own, one statement timeout. The hourly scale pass has a 30-second budget. A status write waits at most one
second for a lock another session holds on the row. A failed status write logs a
warning and fails neither startup nor the pass.

The dashboard's version links to `/hub`, a checklist of Hub health, then Systems
and Collectors, Session insight, and storage, with Condition evaluations and the
applied migrations folded under Details. A pass's usual most is twice its
interval plus its budget. A pass that has started and not finished is running,
and the page says for how long; a run that has gone on longer than its usual
most shows as running too long, so a hung pass is caught. A pass that is not
running is overdue once no run has started within its usual most and none has
finished within twice its interval; one that never ran counts from when the Hub
started. With the intervals above, that is 150 seconds for Conditions, 90
seconds for listening and delivery, 60 seconds for parse, 70 seconds for
refresh, 630 seconds for upstream checks, two hours and 30 seconds for
prune and scale, and two hours and three minutes for prices. A pass whose runs keep failing shows as failing since its first failure,
even while a new run is in progress. The Hub was last heard at the newest of
`hub_listening.heard_at`, the row's `started_at`, and every pass's
`started_at`, `finished_at`, and `succeeded_at`, since the running Hub wrote
each. Every pass is judged as of one listening interval after the Hub was last
heard, or now if sooner, so no pass shows as overdue merely because the Hub
stopped; ages still count from now. The listening pass is judged as of now, with
a heartbeat no older than its recorded start counting as a run then, so the
Listening row warns on its own when that pass hangs, keeps failing, or falls
behind while other passes still record. Once the Hub has recorded nothing for
longer than the listening pass's usual most, 90 seconds, the page says once that
the Hub has recorded nothing for that long and may be stopped or stuck; a Hub
without the status table is judged by its heartbeat and the two-minute outage
limit instead. Intake counts open Stale System
Conditions, and upstream checks count only upstreams some System records and
the Hub asks for releases, which leaves out APT and Homebrew upstreams. The price
table row counts the models priced and how many have a configured or a fetched
entry. It warns while the prices pass is failing, overdue, or running too long,
and says that fetching is off when the prices pass's record carries `off: true`,
which a Hub whose price source is `off` records in place of run times. A row
whose `last_runs` has no prices pass, from a Hub that predates it, shows the
fetch as unknown. Alert
delivery shows as failing after the 10 minutes Home waits, whether the failure
is recorded in the delivery status or on the delivery pass; a delivery pass that
falls behind shows as overdue on its own schedule. Missing runtime fields show
as unknown, and while the table itself is missing the page asks for a Hub
upgrade alongside anything else it reports. Parser failure reasons never reach
the dashboard. Rebuild start time and rejected Report counts are not
recorded.

## Hub scale history

The Hub measures archive growth and refresh work independently of System health
([ADR-0026](decisions/0026-the-hub-records-scale-history-and-reports-sustained-refresh-pressure.md)). It never sends a push for these measurements.
[Doctor](dashboard/check-the-hub.md#check-capacity-in-doctor) shows the recorded history and
level changes, and the [statistics API](#statistics-api) and the
[Hub statistics](#hub-statistics) tools serve them to agents.
Limits for statistics other than `max_requests` remain separate work.

### Refresh observations

After every refresh, including a failure, the Hub appends to `scale_passes` in
execution order. Each row has an increasing id, Hub run identifier, ordinal
within that run, UTC finish time, elapsed milliseconds from a monotonic clock,
work budget in milliseconds (currently 10,000), outcome, and the remaining
counts of eligible Sessions, set-aside Sessions and unexpanded ranges. A range
can cover many Sessions or overlap another range. Its count stays separate.
A failed observation warns and leaves a gap without rolling back refresh work.
A missing ordinal or known recording failure breaks coverage even within 70 seconds.

The Hub reserves a pass ID before it writes the observation. If it cannot
reserve the ID, it leaves a marker in `~/.local/state/heimdall/`. The marker
belongs to the configured database host, port and database name. It contains
no credentials. The next recorder using that state and database, including
after a restart, leaves an unused ID before storing another observation.
It clears the marker only after reserving the unused ID. Several consecutive
losses need only one gap. A gap breaks coverage across the interval between
the surrounding finishes, including both UTC days if it crosses midnight.
The Hub counts only recorded outcomes. A gap alone adds no abort.

Recovery across restarts requires the same state directory and database
address. If the Hub cannot save or clear the marker, it warns and continues
refreshing. A short gap may then go undetected after a restart. If the Hub
clears the marker on a later pass, the gap appears at that later time.

A pass contributes to pressure if it spent at least its work budget and left
eligible Sessions (fewer than three attempts). Record the longest consecutive
run reached in each UTC day, counting a pass on its finish day. Carry the
trailing length across midnight, even past the lifetime of the individual rows.
A measured pass that misses either test ends the run. An individual Session
failure counts under the same rule as success. An abort that prevents the Hub
from processing the queue, such as a failure expanding ranges or picking work,
makes the day's pressure evidence incomplete even if measurements survived.
An abort with both measurements extends the run if it meets both tests and
ends it otherwise. A missing measurement always breaks the run, including
at midnight. Keep valid measurements as lower bounds.

A Hub restart breaks a run. With at most 70 seconds between finishes and no
known lost observation, the restart alone leaves coverage intact. Longer gaps
or lost observations break the run and make the affected days incomplete.
Check both day boundaries against neighboring finishes, including gaps across
midnight. A day with no passes has no coverage. Incomplete evidence can raise
a level but cannot lower or clear one.

The third failure of a Session stamps `stale_sessions.set_aside_at` in the same
transaction. Becoming eligible or leaving the queue removes the stamp. Existing
waits start unknown. If any start is unknown, the oldest known wait gives only
a lower bound, or the age is unknown when no start is known. With none waiting,
the count is zero and the age is inapplicable.

### Nightly observations

The Hub checks for due work at startup and hourly. The scale pass summarizes
the previous UTC day after allowing 70 seconds for the next finish. In one
transaction it publishes rows in `scale_daily` keyed by UTC day and statistic.
Each has its actual observation time, value and evidence quality. Missing
evidence affects only the measurements that need it. A retry cannot duplicate
a day or overwrite a completed sample.

- From the day's passes keep counts by outcome (success, Session failure,
  abort), peak duration in milliseconds, peak eligible count and longest
  pressure run in passes. Keep the trailing run for continuation.
- At collection time sample eligible, pending range and set-aside counts and
  oldest set-aside age in milliseconds. Sample visible Session and request
  counts and maximum requests in one Session across all its conversations
  (zero for an empty archive). These follow `insight.sessions` and
  `insight.requests`, including current parser selection and the exclusion of
  Sessions being re-derived. They do not depend on refresh progress.

After downtime, process recoverable days oldest first. A recovered alert
therefore carries through subsequent incomplete days. A later evaluation takes
precedence over an older one. Reconstruct pass summaries only from surviving
evidence. Leave missed point samples absent, including when recovering an
older day alongside the current nightly collection. Never fill them with a
later archive or queue size. Retain passes for 14 days and daily results for
365 days. Expire observations independently of parser changes and rebuilds.

Historical measurements describe the whole Hub. They contain no System or
Session identifiers, transcript paths, content or error text. Transcript
deletion and System purge, including `--transcripts`, leave those aggregates
until normal expiry. A historical maximum can still describe the size of a
Session since deleted. The next observation reflects the surviving visible
archive. Any per-Session counts used to compute these observations are part
of the projection and follow its deletion rules.

### Nightly scale levels

The Hub evaluates new observations in the same transaction that publishes
them ([ADR-0026](decisions/0026-the-hub-records-scale-history-and-reports-sustained-refresh-pressure.md)). The maximum request count
in one Session (`max_requests`) reaches **warning at 10,000 requests** and
**alert at 30,000**. Use the highest limit reached, including equality.
These levels describe archive capacity. They never create Conditions,
change System health or send notifications.

Each new `scale_daily` row records its `unit`, `warning_limit`, `alert_limit`
and resulting `level` alongside the measurement. The limits are in the
measurement's units. Use `requests` for request counts, `ms` for durations and ages,
`ranges` for pending ranges, `passes` for pass outcomes and runs,
and `sessions` for Session counts and backlogs. Only `max_requests` has limits.
Other statistics have null limits and level `unevaluated`, regardless of
evidence quality. Rows collected before evaluation began stay unevaluated
with no recorded unit or limits. A change of limits applies to new rows only.

For a statistic with limits, complete evidence determines `clear`, `warning`
or `alert` afresh. For example, 12,000 after an alert steps down to warning,
and 9,999 clears it. A reliable lower bound can establish a warning or
alert or raise a warning to alert. Otherwise incomplete evidence carries
the last known level, or `unknown` if there is none. Keep the new row's
own value and quality so the gap stays visible. A day without a point
sample has no row for that statistic and makes no change.

In UTC day order, carry the following fields forward from the latest
evaluation of the same statistic, even if its row expires during this pass.

- `level_since` is the evaluation time when the current known level began.
  Keep it while the level holds, including across gaps.
- `level_observed_at` is the observation time of the evidence that last
  established, confirmed with complete evidence or raised that level.
  Carry it unchanged when retaining a level on incomplete evidence.
- `changed_from` records the previous level only on the row that changes
  it. The first warning or alert can rise from `unknown`. The first clear
  observation sets a baseline without recording a crossing.

Unknown and unevaluated rows have neither level timestamp nor a crossing.
The nightly pass uses its collection time for evaluation, including when
recovering older days. Order by day even when those times coincide. The
daily key makes a retry keep the original evaluation and crossing. History
expires with the daily rows, while the latest row retains the start of
an ongoing level.

### Statistics API

The dashboard serves the statistics Doctor reads to agents, with the same
trust as its pages and through the same reads
([ADR-0026](decisions/0026-the-hub-records-scale-history-and-reports-sustained-refresh-pressure.md)).
The Hub does not serve them. Three routes answer, each with aggregates only:
no System or Session identifier, transcript path, content or error text.

The statistics are `max_requests`, `sessions`, `requests`, `eligible`,
`pending_ranges`, `set_aside`, `oldest_wait_ms`, `longest_pressure_run`,
`peak_ms`, `peak_eligible`, `success`, `session_failure` and `abort`, as
[Nightly observations](#nightly-observations) defines them. The Hub's own
bookkeeping rows are not statistics and never appear. Days are UTC dates
written `YYYY-MM-DD`; times are UTC ISO 8601 with milliseconds.

A reading is one `scale_daily` row as the Hub stored it:

```json
{"statistic": "max_requests", "day": "2026-12-12",
 "observedAt": "2026-12-13T00:05:00.000Z", "quality": "complete",
 "value": 9831, "unit": "requests", "warningLimit": 10000, "alertLimit": 30000,
 "level": "clear", "levelSince": "2026-12-02T01:00:00.000Z",
 "levelObservedAt": "2026-12-13T00:05:00.000Z", "changedFrom": null}
```

`quality` is `complete`, `lower_bound`, `unknown` or `inapplicable`, and
`value` is null unless the evidence gave one. `level` is `alert`, `warning`,
`clear`, `unknown` or `unevaluated`. `unit`, the limits, `levelSince`,
`levelObservedAt` and `changedFrom` are null where
[Nightly scale levels](#nightly-scale-levels) leaves them unset.

`GET /api/v1/statistics` answers 200 with the latest reading of each
statistic:

```json
{"summarizedThrough": "2026-12-12", "expectedThrough": "2026-12-12", "pending": false,
 "statistics": [{"statistic": "max_requests",
   "latest": {"statistic": "max_requests", "day": "2026-12-12", "...": "..."}}]}
```

`statistics` lists every statistic above in that order. `latest` is that
statistic's own newest reading, whatever day other statistics last have, or
null when the Hub holds none for it. `summarizedThrough` is the newest day
any statistic has a reading for, or null when the Hub holds none.
`expectedThrough` is the newest day the Hub should have summarized by now:
yesterday, or the day before while `pending` is true, which it is from
midnight until the Hub's first nightly chance an hour and 70 seconds later,
as long as no reading for yesterday exists. A `summarizedThrough` older than
`expectedThrough` means the Hub missed its nightly pass. A `latest` whose
`day` is older than `expectedThrough` is a missed sample, never a value of
zero.

`GET /api/v1/statistics/daily[?statistic=<name>][&from=<day>][&to=<day>][&after=<cursor>]`
answers 200 with stored readings, oldest day first and, within a day, by
statistic name in code-unit order:

```json
{"readings": [{"statistic": "max_requests", "day": "2026-12-11", "...": "..."}],
 "next": "2026-12-11.max_requests"}
```

`statistic` keeps one statistic. `from` and `to` keep days on or after and
on or before those dates. A day the Hub missed has no row; the read never
fills a gap. An answer holds at most 500 readings. When more remain, `next`
names a cursor; ask again with the same parameters and `after` set to it.
`next` is null on the last page.

`GET /api/v1/statistics/passes?from=<time>&to=<time>[&after=<cursor>]`
answers 200 with the refresh passes that finished at or after `from` and
before `to`, in execution order:

```json
{"passes": [{"hubRun": "5f0c8e9a-3b7d-4c1e-9a2f-6d8b1e4c7a90", "ordinal": 412,
  "finishedAt": "2026-12-12T14:03:15.120Z", "elapsedMs": 10012.4, "budgetMs": 10000,
  "outcome": "success", "eligible": 37, "setAside": 1, "pendingRanges": 0}],
 "next": "88123"}
```

`hubRun` identifies one start of the Hub, and `ordinal` counts its passes,
so a new `hubRun` marks a restart and a skipped `ordinal` a lost
observation. `outcome` is `success`, `session_failure` or `abort`.
`eligible`, `setAside` and `pendingRanges` are what remained after the
pass. Both `from` and `to` are required, `to` must be later than `from`,
and the span may not exceed 14 days, the time the Hub keeps passes. An
answer holds at most 1,000 passes, with `next` and `after` as for the daily
read.

`from` and `to` on the passes read take the form `since` takes on the
[Service stops read](#reading-the-records-back). `from` and `to` on the
daily read are dates that exist. A cursor is what `next` gave. A repeated
or empty `statistic`, `from`, `to` or `after`, a missing `from` or `to` on
the passes read, a statistic not listed above, a day or time of another
form, a daily `from` after its `to`, a passes `to` no later than its `from`
or more than 14 days after it, or a cursor of another form answers 400 with
a short plain-text reason. Unknown parameters are ignored. A database that
cannot be read, or whose Hub has not yet migrated to record levels, answers
503. Other methods answer 405, with HEAD answered from GET.

## Reading the records back

### Report sections

The Collector sends its whole record set in a Report's `records` section when it starts, when a `record` or `forget` changes the set, and an hour after the Hub last answered a Report carrying the set. The section carries each record as the provisioner recorded it and the kind and name of each record the Collector could not read from its own state. A row whose kind or name the section cannot carry, which only a damaged state file holds, is left out, and the Collector logs a warning. A job's runs are not part of the set.

The Collector sends its jobs' latest runs in a Report's `runs` section when it starts, when a `record run` or `forget` changes them, and an hour after the Hub last answered a Report carrying them, so recording a run does not resend the record set. For each job that has reported a run, the section carries its latest run and its latest successful run, which may be the same run, or `null` when none of the runs the Collector keeps succeeded. A job whose latest run or latest success the Collector cannot read is listed by name as unreadable. Runs whose JSON is larger than 1 MiB are sent as their size alone.

The Collector sends the results of its checks in a Report's `checks` section when it starts, when they change, and an hour after the Hub last answered a Report carrying them. The section has parts, one for each kind of check, and the Collector builds them in loops of their own, so a part waits for no other. The files part has two fields, `fileRecords` and `files`. `fileRecords` lists each `files` record the Collector hashed, as the record's name (`record`) and its `digest`, which [Drift](#drift) defines. `files` lists only the recorded files in those records that are not matching. Each entry has the `record` that names the file, its `path`, its `state` (`drifted`, `missing`, or `unreadable`), and `since`, the Collector's clock as epoch milliseconds. A record whose row the Collector cannot read, or holds under a name other than its own or one the section cannot carry, is not listed in `fileRecords`, and the Collector logs a warning for the latter. An empty `files` beside a `fileRecords` that lists a record says every file in it matches, and is how the Hub learns that Drift has cleared. A section without a `files` part says the Collector has not finished a file pass yet, or is newer than this Hub, and judges no record.

The services part is `services`, which lists each check of each recorded Service: its `service` name, its `check` kind (`supervisor` or `health`), its `state` (`up`, `stopped`, `unhealthy`, `unknown`, or `unchecked`), its `detail`, and `since`, the Collector's clock as epoch milliseconds. [Service down](#service-down) defines them. A Docker supervisor check also carries optional `image`, the `Config.Image` reference from the same container inspect answer: nonempty text of at most 512 characters, with no control characters and well-formed Unicode. A missing or unusable reference is omitted, and no other check carries `image`. It is sent only when the Engine answered for that container, so a check that is unknown, or stopped because the container is missing, carries none; a missing `image` says the reference is unknown, not that it changed. The Hub mirrors the reference only on a supervisor check and returns it in the records read as sent; the installed version it derives from the reference is shown on the dashboard, not returned in the records read. An empty `services` says the Collector has no Service to check, and no `services` says nothing about any Service.

Every part is optional, and checks of other things join the section as further parts, so a section from a newer Collector that carries parts this Hub does not know, or only them, is still accepted, and the Hub drops what it does not know. The Collector sends no section until a loop has finished its first pass, and then sends the parts it has. Each part has a budget of 1 MiB of JSON. A part over it is sent as its size alone, in `overBudget` under the part's name (`files` or `services`), and the other parts are sent as they are, so a large files part never stops Services from being reported.

The Collector sends the [Service stops](#service-stops) it logged in a Report's `serviceStops` section while it holds any the Hub has not taken, oldest first and at most 1,000 to a Report. Each stop has the `service` name, `stoppedAt` and `startedAt` as epoch milliseconds on the System's clock, `startedAt` being `null` until the Service runs again or when its end is unknown, `ongoing`, `restarts`, `result`, a short word such as `exit-code` or `null`, and `exitStatus`, an integer or `null`. A Service and its `stoppedAt` name a stop, so a stop sent while `ongoing` is sent again with the same `stoppedAt` once it ends. Stops in one section have distinct (`service`, `stoppedAt`) keys. Each stop sent is the whole of what the Collector knows about it, `restarts` included, so the Hub replaces what it holds for that stop; the rule below for sections sent earlier does not apply to stops. A delivered Report settles the stops it carried, and the Collector drops those that ended; a stop that changes later is sent again. A failed delivery keeps them, and a refused one keeps them and holds them back for an hour. A Hub that predates the section drops it and still takes the Report, so the Hub is upgraded before its Collectors.

The Collector sends the runs it holds for the [run history](#job-run-history) in a Report's `jobRuns` section while it holds any, oldest first by `started` and at most 1,000 to a Report, so a longer backlog rides the next Reports. The Hub requires no order. Each run has `job`, the job's name, and the run's `started`, `finished`, `exitStatus`, and optional `output` with `file` and `sizeBytes`, as the job recorded them with `record run`:

### Job run payload

```json
{"jobRuns": {"runs": [
  {"job": "nightly-backup", "started": "2026-10-01T03:30:00Z", "finished": "2026-10-01T03:42:17Z", "exitStatus": 0,
   "output": {"file": "backup-2026-10-01.tar.gz", "sizeBytes": 73400320}},
  {"job": "nightly-backup", "started": "2026-10-02T03:30:00Z", "finished": "2026-10-02T03:30:09Z", "exitStatus": 1}
]}}
```

A run's fields follow these rules, and the Hub drops a run that breaks one, as described below:

- `job` is a record name: 1 to 128 characters, letters, digits, `.`, `_`, and `-`, starting with a letter or digit.
- `started` and `finished` are UTC times in ISO 8601 with whole seconds and a `Z`, such as `2026-10-01T03:00:05Z`, from year 0000 to year 9999, and `finished` is not earlier than `started`.
- `exitStatus` is an integer from 0 to 255, where 0 is success.
- `output`, when present, has `file`, 1 to 255 printable ASCII characters with no `/`, and neither `.` nor `..`, and `sizeBytes`, a non-negative integer.

The rules of `record run` that concern the Collector's own state do not apply at the Hub: it stores a run whether or not it mirrors a `job` record of that name, and stores a run already older than 90 days. A job and its `started` name a run, and the Collector sends the runs of one section with distinct (`job`, `started`) keys. Each run sent is the whole run, so the Hub replaces what it holds for it; the rule below for sections sent earlier does not apply to runs. The Hub drops a field it does not know from a run, at any depth.

The Hub takes the entries of `runs` one at a time, in the order sent, and drops each entry it cannot take:

- An entry that is not a valid run is dropped: one that breaks a rule above, and one that is not an object, such as `null` or a string. Such an entry has no key.
- Keys count only among the runs that pass the rules. The first run of a key that passes is kept, and every later run of that key is dropped, so a run that fails the rules, such as one with a malformed `job`, never shadows a later valid run of the same key.
- A run whose `started` or `finished` is more than 5 minutes after the Hub's clock when the Report arrived is dropped. It is the same 5-minute tolerance the Hub gives samples, measured once, at arrival, so a run stamped by a clock that runs ahead never outlasts real runs in the 90 days and the latest 14 of the [run history](#job-run-history).

Dropping a run never deletes or changes what the Hub already holds for its key, so a dropped replacement leaves the run stored earlier in place. The Hub logs a warning for each run it drops, and stores the other runs and the rest of the Report, so a run the Hub cannot take never makes the Report invalid. A dropped run therefore shows only as that warning in the Hub's log: unlike an invalid Report, it raises no Reports rejected Condition on the dashboard. The section's own structure follows the rule for every other section: a `jobRuns` that is not an object, a `runs` that is not a list, or a list of more than 1,000 entries makes the Report invalid. The Collector sends none of these, so only a Collector bug does, and the refusal keeps the runs held.

The shape of the section and its runs is in `packages/schema/src/job-runs-section.ts`, and the two sides check it differently. The section schema there is strict: it fails a section that holds a run breaking a rule or a repeated key, and it stays the Collector's own check before it sends a run, so a held run that fails it is left out and no longer held, as the [run history](#job-run-history) describes. The Hub does not read the section with that schema. It reads `runs` as a list of at most 1,000 entries and checks each entry against the run rules itself.

A delivered Report settles the runs it carried, including those the Hub dropped, since a delivered Report is one the Hub took, so delivery ends the Collector's automatic resending of a dropped run. Recording the run again, or pairing the Collector, holds it again, and it reaches the history if the Hub takes it then. The Collector stops holding each run it sent unless it was recorded again, held again by pairing, or removed with its job and recorded again, after the Collector read it for the section, which can be several Reports before the one that carries it: each held run counts its changes, and settling compares the count and the run read for the section with the run kept now, never a time. A failed delivery keeps them, and a refused one keeps them and holds them back for an hour. A Hub that predates the section drops it and still takes the Report, so those runs never reach its history, and the Hub is upgraded before its Collectors.

Every Report also carries the System's IANA time zone, such as `America/New_York`, in which its jobs' schedules are read. The Collector reads it on each Report from the zone `/etc/localtime` names, which is where systemd and macOS record the zone their schedulers follow, so a change of zone shows in the next Report. A Report carries no zone when `/etc/localtime` names none.

If the Hub refuses a Report carrying the set, the runs, the checks, the Service stops, or the job runs, the Collector sends the same samples again without them, so none ever costs Vitals, and offers each again an hour later. A Report that would be too large for the Hub with them is sent without them, and they ride a later, smaller Report.

The Hub replaces the System's mirror with each set, so a forgotten record leaves the mirror, and replaces the System's latest runs and latest checks with each runs and checks section in the same way, except that a job the runs section counts unreadable keeps the latest runs the Hub held for it. It ignores a section sent earlier than the one it holds, unless the held one claims a time later than the Hub's own clock. A Report without a section leaves what the Hub holds for it unchanged, and one without a time zone keeps the zone the Hub holds.

The Hub drops a field it does not know from a mirrored record or run. It counts a record of a kind or shape it does not know as unreadable, since the record still exists on the System, and likewise a job whose latest runs it cannot read, and a job whose latest run or latest success starts or finishes more than 5 minutes after the Hub's clock when the Report arrives. The Hub mirrors neither run of such a job and keeps the latest runs it held for it, so the dashboard shows the job's last readable run, and the job's Conditions keep their state until a Report carries runs within the tolerance. A set whose JSON is larger than 8 MiB is sent as its size alone, and the Hub then holds no records for that System until a smaller set arrives; runs over budget likewise leave it no jobs, a files part over budget no files, and a services part over budget no Service checks. The Hub counts a file state it does not know as unreadable and a Service state it does not know as unknown, and drops a Service check of a kind it does not know. It ignores a time zone it does not accept and keeps the one it holds. The shapes are in `packages/schema/src/records-section.ts`, `packages/schema/src/runs-section.ts`, and `packages/schema/src/checks-section.ts`.

### Records endpoint

The dashboard serves the records read at its own address: `GET /api/v1/records` returns every paired System's records, with the same trust as the dashboard's pages. The Hub does not serve it. The answer lists each paired System that has sent a Report, sorted by name as the dashboard sorts them, in one of three forms:

```json
{"systems": [
  {"system": "build-1", "paired": true, "timeZone": "UTC",
   "sentAt": "2026-10-10T08:00:00.000Z", "receivedAt": "2026-10-10T08:00:00.900Z",
   "overBudget": {"bytes": 9437184},
   "checks": {"sentAt": "2026-10-10T08:00:00.000Z", "receivedAt": "2026-10-10T08:00:00.900Z", "overBudget": {"files": {"bytes": 1310720}},
              "services": [{"service": "builder", "check": "supervisor", "state": "up", "detail": "ActiveState=active", "since": "2026-10-09T21:00:00.000Z"}]},
   "runs": {"sentAt": "2026-10-10T08:00:00.000Z", "receivedAt": "2026-10-10T08:00:00.900Z", "overBudget": {"bytes": 1310720}}},
  {"system": "laptop-1", "paired": true, "timeZone": null, "records": null, "checks": null, "runs": null},
  {"system": "web-1", "paired": true, "timeZone": "America/New_York",
   "sentAt": "2026-10-10T08:00:00.000Z", "receivedAt": "2026-10-10T08:00:01.250Z",
   "records": [{"kind": "job", "name": "nightly-backup", "record": {"name": "nightly-backup", "scheduler": "systemd-timer", "unit": "nightly-backup.timer", "schedule": [{"hour": 3, "minute": 30}]}}],
   "unreadable": [{"kind": "service", "name": "webapp"}],
   "checks": {"sentAt": "2026-10-10T07:43:00.000Z", "receivedAt": "2026-10-10T07:43:00.410Z",
              "fileRecords": [{"record": "webapp-config", "digest": "9f2b5c0e4a7d13d86b0c5e2f71a4d98c3e6b1f07a2d5c8e94b3f6a1d0c7e5b82"}],
              "files": [{"record": "webapp-config", "path": "/etc/webapp", "state": "unreadable", "since": "2026-10-10T07:41:12.000Z"},
                        {"record": "webapp-config", "path": "/etc/webapp/webapp.conf", "state": "drifted", "since": "2026-10-10T06:12:40.000Z"}],
              "services": [{"service": "webapp", "check": "supervisor", "state": "stopped", "detail": "ActiveState=failed", "since": "2026-10-10T07:40:05.000Z"}]},
   "runs": {"sentAt": "2026-10-10T07:43:00.000Z", "receivedAt": "2026-10-10T07:43:00.410Z",
            "jobs": [{"job": "nightly-backup",
                      "latestRun": {"started": "2026-10-10T07:30:00Z", "finished": "2026-10-10T07:30:09Z", "exitStatus": 1},
                      "latestSuccess": {"started": "2026-10-09T07:30:00Z", "finished": "2026-10-09T07:42:17Z", "exitStatus": 0,
                                        "output": {"file": "backup-2026-10-09.tar.gz", "sizeBytes": 73400320}}}],
            "unreadable": []}}
]}
```

### Paired and unpaired Systems

Every entry has a `paired` flag. By default, the API omits unpaired Systems. The dashboard and the API accept different query parameters.

| Request | Result |
| --- | --- |
| `GET /api/v1/records?unpaired=include` | Includes unpaired Systems with `paired: false` and their last records, runs, and checks. Repeated values must all be exactly `include`. Empty, uppercase, or other values return 400. |
| `/?unpaired` on the dashboard | Shows unpaired Systems below the paired tiles with their Last seen and Vitals. Any value except `false` enables this view. |

Each tile opens the System’s history. Activity labels unpaired Systems and places their gray lanes below the paired lanes. Redeeming a new Pairing code restores the System to the default view.

### Record response fields

Until a Report supplies a section, its value is unknown. Older Collectors can omit entire sections. The System’s `sentAt` and `receivedAt` apply to its record set. Runs and checks each have their own timestamps.

| Field or state | Meaning |
| --- | --- |
| `records`, `runs`, `checks`, or `timeZone` is null | No Report has supplied this information yet. |
| A job appears in both `runs.jobs` and `runs.unreadable` | The Hub kept the previous results because the latest observation was unreadable. |
| `checks.files` is empty | Every file in the records the Collector hashed matched. An unreadable file has its own entry and raises no Drift. |
| Both `files` and `fileRecords` are absent | No file pass has arrived or the part exceeded its budget. There is no judgment. |
| `checks.fileRecords` | Each hashed record and its [digest](#drift). A missing or different digest cannot establish a check of the mirrored version. |
| `checks.services` | Each Service check with its state, detail, `since`, and optional Docker `image`. A missing part differs from an empty list. |
| `overBudget` | The omitted part exceeded its limit. The response gives its size. |

Times use ISO 8601 in UTC, including each `since`. Sort order uses code units. Records sort by kind and name, runs by job, checked records by record, checked files by record and path, and Service checks by Service and check.

### Service stops API

The dashboard serves Service stops at `GET /api/v1/service-stops[?system=<name>][&service=<name>][&since=<ISO 8601 time>][&unpaired=include]`, apart from `GET /api/v1/records` ([ADR-0011](decisions/0011-collectors-hold-what-provisioners-record.md)). The answer is 200 with the stops the Hub holds:

```json
{"stops": [
  {"system": "web-1", "paired": true, "service": "webapp",
   "stoppedAt": "2026-10-24T07:40:05.000Z", "startedAt": "2026-10-24T07:41:30.000Z",
   "ongoing": false, "restarts": 2, "result": "exit-code", "exitStatus": 1,
   "sentAt": "2026-10-24T07:42:00.000Z", "receivedAt": "2026-10-24T07:42:00.410Z"}
]}
```

`system` and `service` are optional exact-match filters. `since` keeps stops whose `stoppedAt` is at or after that time, given as a date, `T`, and a time to the minute or second with optional fractions, then `Z` or an offset, such as `2026-10-24T07:40:05Z`; its date and hour must exist, so `2026-02-30` and `24:00` are refused. With no filters, the read returns every stop of paired Systems that the Hub holds: those of its 90 days, and any stop still under way, however old, since the Hub keeps that until it ends. `unpaired=include` adds unpaired Systems' stops, each with `paired: false`. Every `unpaired` value must be exactly `include`, and repeating it is allowed. A repeated or empty `system`, `service`, or `since`, a `since` of another form, or another `unpaired` value answers 400 with a short plain-text reason. Unknown parameters are ignored.

Stops sort by System, then Service, each by code unit, then by `stoppedAt` newest first. `startedAt`, `result`, and `exitStatus` can be null. Times are UTC ISO 8601 with milliseconds. `stoppedAt`, `startedAt`, and `sentAt` are on the System's clock, and `receivedAt` is on the Hub's. A database that cannot be opened or read answers 503. Other methods answer 405, with HEAD answered from GET as for the records read.

## MCP server

The dashboard answers Model Context Protocol (MCP) clients at `/mcp`, so an agent can ask about the fleet without a database role or a push to parse ([ADR-0027](decisions/0027-the-dashboard-serves-read-only-mcp-over-stateless-http.md)). The Hub does not serve it. The endpoint has the same trust as the dashboard's pages and needs no token.

The transport is Streamable HTTP, stateless. A client sends each JSON-RPC message as a `POST` with `content-type: application/json` and, as the transport requires of every client, an `accept` that names both `application/json` and `text/event-stream`. A request gets one JSON body back, and a notification gets 202 with no body. The server keeps no session, opens no event stream, and sends nothing a client did not ask for, so any method but `POST` answers 405. It names itself `heimdall` with the dashboard's version, and answers the protocol revisions its SDK serves.

The server offers tools only: no resource and no prompt. Its tool list never changes while it runs, so it offers no notification, and a request to listen for one is refused with a JSON-RPC error. Every tool is read-only and says so in its annotations. A tool's input is a strict object, so a key it does not declare, or a value of another type, is refused. A refusal, or a read that fails, is a tool result with `isError` true and one sentence of text, never an empty answer. A result that succeeds carries the answer as `structuredContent`, which the tool's output schema describes, and the same JSON as text. Times are UTC ISO 8601 with milliseconds, and a time the Hub does not hold is null.

### Fleet health

`fleet_health` answers which Systems need attention and when the Hub last heard from each, from the snapshot the dashboard's Home reads. Its schemas live in `packages/schema/src/fleet-health-read.ts`.

Its input has two optional fields. `system` names one System exactly, paired or not, and the answer holds that System alone. `unpaired`, when true, adds the Systems that are no longer paired to an answer about the whole fleet. A `system` the Hub does not hold is refused, naming it.

```json
{"now": "2026-12-14T16:00:00.000Z",
 "systems": [
   {"system": "server-1", "status": "needs_you",
    "lastSeenAt": "2026-12-14T15:59:48.000Z", "sleeps": false,
    "silencedUntil": null, "vitalsAt": "2026-12-14T15:59:45.000Z",
    "open": {"alert": 1, "warning": 0, "note": 0},
    "conditions": [
      {"id": "812", "kind": "low_disk", "level": "alert", "subject": "/",
       "reason": "4.1 GiB free of 100.0 GiB (4.1%).",
       "raisedAt": "2026-12-14T15:31:00.000Z",
       "evidence": "current", "evidenceAt": "2026-12-14T15:59:45.000Z"}],
    "evidenceGaps": []},
   {"system": "laptop-1", "status": "never_seen", "lastSeenAt": null,
    "sleeps": false, "silencedUntil": null, "vitalsAt": null,
    "open": {"alert": 0, "warning": 0, "note": 0},
    "conditions": [], "evidenceGaps": []}],
 "omitted": {"systems": 0, "conditions": 0, "evidenceGaps": 0},
 "unpairedSystems": 1}
```

`now` is the dashboard's clock when it read. `unpairedSystems` counts the Systems the Hub holds that are no longer paired, asked for or not.

Each entry of `systems` is one System:

- `status` is the first of these that holds: `unpaired` when the System is no longer paired; `never_seen` when the Hub has never heard from it; `needs_you` when it has an open Condition at warning or alert; `asleep` when it sleeps and the Hub last heard from it more than 2 minutes ago; otherwise `up`. A note never makes a System need attention. These are the dashboard's status words, decided by the same rule.
- `lastSeenAt` is its [Last seen](glossary.md), null for a System the Hub has never heard from. A status of `up` says only that nothing above holds, so `lastSeenAt` beside `now` says how recent that is.
- `sleeps` is what its Collector last said, false when it never said.
- `silencedUntil` is when the Hub's silence on its alerts ends, null when none holds. A silence changes no status, count, or Condition.
- `vitalsAt` is the time of its newest Vitals sample, null when it never sent one.
- `open` counts its open Conditions at each level. The counts are complete whatever the answer leaves out. They count every open Condition the Hub holds, so they include the Service restarted, Pending update, and Reboot required notes that the dashboard shows on its Services and Maintenance pages and leaves out of Home ([ADR-0017](decisions/0017-the-hub-sets-condition-levels.md)), and `note` can exceed the count Home shows.
- `conditions` lists its open Conditions, alerts first, then warnings, then notes, each newest raised first.
- `evidenceGaps` lists what the dashboard, not the Hub, found missing, newest first.

A Condition has the `id` its dashboard page opens by, at `/systems/<system>/conditions/<id>`, its `kind` as the Hub stores it, the `level` the Hub set, and `raisedAt`. `subject` is what the Condition is about as the dashboard labels it: a mount, a file's path, a Service, a job, a package source, a process by name and PID, or `Hub's clock` for clock skew the Hub's own clock causes, and empty for one about the whole System. `reason` is the Hub's latest reason, as its push carries it. `evidence` says how far the evidence behind the Condition holds at `now`, and `evidenceAt` when that evidence arrived, null when none has:

- `current` when the evidence is recent and none of the cases under `unknown` holds. A set of checks or job runs and a Vitals sample are recent for 2 hours, a clock offset for 10 minutes, and a package or reboot observation for 24 hours, with package metadata no older than 7 days. A Condition about what the Hub itself received is always current: stale System, Reports rejected, and Service restarted.
- `old` when the evidence arrived longer ago than that, or never.
- `unknown` when the evidence is recent but leaves the Condition in doubt: a file the Collector could not read, or one in a files record the checks did not judge in the version the Hub mirrors; a Service whose latest checks show it neither stopped nor unhealthy; a load or process Condition the Hub's judgment of the newest sample did not cover; and a package or reboot observation that is unavailable or no longer lists what the Condition is about.

The level is the Hub's whatever the evidence: evidence that is `old` or `unknown` neither clears a Condition nor lowers it. `current` says the Hub's judgment rests on a recent look, not that the look repeated the failure: a Drift, low disk, or job Condition is `current` on recency alone.

An evidence gap has a `kind`, a `subject`, `since`, `evidence`, and `evidenceAt`, and no level, since the Hub raises no Condition for it. `file_unreadable` is a recorded file the Collector could not read, so whether it drifted is unknown; its `subject` is the file's path. `checks_missing` is a set of results that stopped arriving while the System kept reporting; its `subject` is `checks` for Service and file checks, or `runs` for job runs.

An answer holds at most 100 Systems, 200 Conditions, and 200 evidence gaps. Systems are ordered paired first, then by their worst open level, alert first and those with no open Condition last, then by name in code-unit order, and the first 100 are kept. Among the Systems kept, the 200 Conditions kept are the first by level, then newest raised, and the 200 evidence gaps kept are the newest. `omitted` counts what each cap dropped, and each is 0 when nothing was. A System whose `open` counts exceed its `conditions` lost some to the cap. Asking again with `system` gives that one System the whole of each cap. The caps still apply to that answer, and `omitted` says whether it left anything out.

A fleet with no System answers with an empty `systems`. A database that cannot be read is a tool error that says the dashboard cannot answer right now.

### One System's Vitals, Services, and jobs

Three tools let an agent investigate one System after `fleet_health` names it. Each answers from the read a dashboard page uses: `system_vitals` from the Vitals that a Condition or Service page charts, `system_services` from the Services page and the [Service stops read](#service-stops-api), and `system_jobs` from the Jobs page. Their schemas live in `packages/schema/src/system-read.ts`.

Each tool takes `system`, one System by its exact name, paired or not. Each answer opens with the same fields about that System, decided as in [Fleet health](#fleet-health): `now`, `system`, `status`, `lastSeenAt`, and `sleeps`. An answer about a System that is asleep or unpaired therefore says so beside evidence that may be old. Open Conditions and evidence gaps stay in `fleet_health`; these tools name a Condition only where it decides what they report.

`range` names a window by one of the System page's ranges: `6h`, `12h`, `24h`, `7d`, `30d`, or `1y`. Other values fail the input schema.

Each of these answers with a tool error of one sentence:

- A `system` the Hub does not hold, named as `fleet_health` names it.
- A `service` or `job` the System does not hold, naming it and the System.
- An `until` of another form, or a window that starts before the Vitals the Hub keeps, as `system_vitals` describes.
- A database that cannot be read, which says the dashboard cannot answer right now.

#### System Vitals

`system_vitals` answers how a System's CPU, memory, and load ran over a window, where the Hub holds no Vitals, and what its newest sample says.

Its input has three fields. `system` is required. `range` defaults to `12h`, as on the System page. `until` is when the window ends, given as the [Service stops read](#service-stops-api) takes `since`; it defaults to `now`, and an `until` after `now` is read as `now`. The window runs from `range` before `until` to `until`. The Hub keeps 5-minute rollups for a year ([ADR-0008](decisions/0008-vitals-roll-up-as-they-arrive-serve-prunes.md)), so a window that starts more than a year before `now` is refused, saying so. A missing year would otherwise read as one long gap.

```json
{"now": "2026-12-14T16:00:00.000Z", "system": "laptop-1", "status": "asleep",
 "lastSeenAt": "2026-12-14T13:12:40.000Z", "sleeps": true, "cpuCores": 8,
 "latest": {"at": "2026-12-14T13:12:30.000Z", "cpuBusyPercent": 9.8,
   "memoryUsedBytes": 11274289152, "memoryTotalBytes": 17179869184,
   "load": [0.71, 0.8, 0.77], "uptimeSeconds": 412000,
   "disks": [{"mount": "/", "usedBytes": 312000000000, "totalBytes": 494384795648}]},
 "limits": {"cpuPercent": 90, "memoryPercent": null},
 "window": {"range": "12h", "from": "2026-12-14T04:00:00.000Z",
   "to": "2026-12-14T16:00:00.000Z", "bucketMs": 300000, "source": "rollups"},
 "points": [
   {"at": "2026-12-14T13:05:00.000Z", "samples": 20, "cpuPercent": 12.4,
    "memoryPercent": 61.2, "load1": 0.82},
   {"at": "2026-12-14T13:10:00.000Z", "samples": 11, "cpuPercent": 10.1,
    "memoryPercent": 65.6, "load1": 0.74}],
 "gaps": [
   {"from": "2026-12-14T07:20:00.000Z", "to": "2026-12-14T07:35:00.000Z"},
   {"from": "2026-12-14T13:15:00.000Z", "to": "2026-12-14T16:00:00.000Z"}],
 "omitted": {"disks": 0}}
```

The example shows only the last two of its points.

- `cpuCores` is the logical CPU count the Collector last reported, null until it reports one. It is the scale for `load1`.
- `latest` is the newest raw sample, whatever the window, and null when the Hub holds no raw sample. `load` holds the 1-, 5-, and 15-minute load averages. `disks` lists the sample's mounts in the order the sample holds them.
- `limits` holds the CPU and memory percent the Hub judges the System by now, each null when the Hub stores none. Memory is null for a macOS System, which the Hub judges by kernel pressure.
- `window` gives the window's `range`, `from`, and `to`, the width of its buckets as `bucketMs`, and `source`: `samples` when the points average raw samples, `rollups` when they average 5-minute rollups.
- `points` holds one entry for each bucket in which the Hub holds Vitals, oldest first. `at` is the bucket's start. `samples` counts the samples the bucket averages. `cpuPercent` is the average busy CPU, `memoryPercent` the average memory used of the System's total, and `load1` the average 1-minute load. A value is null when the bucket has no reading of it.
- `gaps` lists each run of buckets with no Vitals, oldest first, from the start of its first bucket to the end of its last.

A window's buckets are the narrowest of the widths the Condition and Service pages use that cover the window in at most 180 buckets. Buckets align to the epoch in UTC, so the first one can start before `from`. They run from the bucket that holds `from` through the bucket that holds `to`, so an answer holds at most 181 points and 90 gaps:

| `range` | Bucket | Read from |
| --- | --- | --- |
| `6h` starting within the last 14 days | 2 minutes | Raw samples |
| `6h` starting earlier | 5 minutes | 5-minute rollups |
| `12h` | 5 minutes | 5-minute rollups |
| `24h` | 10 minutes | 5-minute rollups |
| `7d` | 1 hour | 5-minute rollups |
| `30d` | 6 hours | 5-minute rollups |
| `1y` | 3 days | 5-minute rollups |

A Collector takes a sample every 15 seconds while its System is awake, so a full bucket holds its width divided by 15 seconds: 8 samples in 2 minutes and 20 in 5 minutes. A point with fewer samples covers part of its bucket. A gap says only that the Hub holds no Vitals there, not why: the System slept, was off, or its Collector stopped or could not deliver. The bucket containing `window.to` never counts as a gap. The window can end before that bucket's first sample, even when `until` is in the past. A point averages its bucket, so a short peak in a wide bucket reads lower than it was. To see that peak, ask for a shorter `range` with an `until` just after it.

`disks` holds at most 64 mounts. `omitted.disks` counts the mounts the cap dropped, and is 0 when it dropped none.

#### System Services

`system_services` answers whether each of a System's Services is up now, and when they stopped within a window. A Service's current status and its stops are separate fields, so a Service that stopped and ran again reads as up, with its restart beside it.

Its input has three fields. `system` is required. `service` names one Service exactly, and the answer then holds that Service alone; the System must hold a record, an open Service down or Service restarted, or a stop of that name. `range` defaults to `24h`, the time a [Service restarted](#service-stops) note stays open. The window runs from `range` before `now` to `now`.

```json
{"now": "2026-12-14T16:00:00.000Z", "system": "server-1", "status": "needs_you",
 "lastSeenAt": "2026-12-14T15:59:50.000Z", "sleeps": false,
 "checksAt": "2026-12-14T15:59:50.000Z",
 "window": {"range": "24h", "from": "2026-12-13T16:00:00.000Z",
   "to": "2026-12-14T16:00:00.000Z"},
 "services": [
   {"service": "web", "recorded": true, "supervisor": "systemd", "version": "1.4.2",
    "status": "down",
    "down": {"id": "915", "raisedAt": "2026-12-14T15:44:10.000Z",
      "reason": "Stopped: ActiveState=failed."},
    "restarted": {"id": "902", "raisedAt": "2026-12-14T09:03:12.000Z",
      "reason": "The Service stopped 2 times, first at 2026-12-14 09:02 UTC and last at 2026-12-14 15:41 UTC. It last failed (exit-code, exit status 1), with 3 automatic restarts in total; it is still stopped."},
    "checks": [{"check": "supervisor", "state": "stopped",
      "detail": "ActiveState=failed", "since": "2026-12-14T15:42:01.000Z"}],
    "latestStopAt": "2026-12-14T15:41:55.000Z", "stopsInWindow": 2},
   {"service": "api", "recorded": true, "supervisor": "docker", "version": "2.1.0",
    "status": "up", "down": null, "restarted": null,
    "checks": [
      {"check": "supervisor", "state": "up", "detail": "status running",
       "since": "2026-12-10T08:00:04.000Z"},
      {"check": "health", "state": "up", "detail": "HTTP 200",
       "since": "2026-12-10T08:00:04.000Z"}],
    "latestStopAt": null, "stopsInWindow": 0}],
 "stops": [
   {"service": "web", "stoppedAt": "2026-12-14T15:41:55.000Z", "startedAt": null,
    "ongoing": true, "restarts": 3, "result": "exit-code", "exitStatus": 1,
    "receivedAt": "2026-12-14T15:42:20.000Z"},
   {"service": "web", "stoppedAt": "2026-12-14T09:02:10.000Z",
    "startedAt": "2026-12-14T09:02:41.000Z", "ongoing": false, "restarts": 0,
    "result": null, "exitStatus": null, "receivedAt": "2026-12-14T09:03:05.000Z"}],
 "omitted": {"services": 0, "stops": 0}}
```

`checksAt` is when the Hub received the System's latest checks, on the Hub's clock, and null when it never has. `window` gives the window's `range`, `from`, and `to`.

`services` lists each Service the System records, and each Service that an open Service down or Service restarted still names after its record went, as on the Services page. With `service`, it lists that Service, even one the System holds only stops of.

- `recorded` is true while the System's provisioner records the Service. `supervisor` is the one its record names, `none` when the record names none, and null for a Service no longer recorded.
- `version` is its [installed version](glossary.md), null while unknown.
- `status` is the first of these that holds. `down` while Service down is open, whatever the checks say. `up` when the System's checks are current, the Service has at least one check, and all its checks pass. Otherwise `unknown`. Checks are current while the Hub last heard from the System no more than 2 minutes ago, and they arrived no more than 2 hours before that. Without an open Service down, a Service on a System that is asleep or went quiet reads `unknown`, with the checks it last held. So does one whose check has failed for less than the 2 minutes of awake time that [Service down](#service-down) waits for, with the failing check in `checks`. Service restarted never changes `status`. The Services page also keeps the restart out of the status, and differs only for a sleeping System, where it shows the checks last held as last known up.
- `down` is the open Service down, and `restarted` the open Service restarted note, each null when none is open. Each has the Condition's `id`, `raisedAt`, and the Hub's latest `reason`.
- `checks` lists the Service's checks as the Hub last held them, however old, the supervisor check first. Each has its `check`, `state` (`up`, `stopped`, `unhealthy`, `unknown`, or `unchecked`), `detail`, and `since`, on the System's clock.
- `latestStopAt` is the `stoppedAt` of the newest stop the Hub holds of the Service, however long before the window, and null when it holds none.
- `stopsInWindow` counts the Service's stops that `stops` would list without its cap.

`stops` lists the Service stops whose `stoppedAt` falls in the window, and any stop still under way however old, newest `stoppedAt` first. With `service`, it lists that Service's stops alone. Each has the fields of the Service stops read except `system`, `paired`, and `sentAt`. `stoppedAt` and `startedAt` are on the System's clock, and `receivedAt` is on the Hub's. The Hub keeps completed stops for 90 days. A `1y` window can include older stops only if they are still under way.

An answer holds at most 200 Services and 200 stops. Services are ordered `down` first, then those with an open Service restarted, then `unknown`, then `up`, each by name in code-unit order, and the first 200 are kept. The 200 newest stops are kept. `omitted.services` and `omitted.stops` count what each cap dropped, and each is 0 when nothing was.

#### System jobs

`system_jobs` answers whether each of a System's recorded jobs ran when it should have, how its runs ended, and when it runs next.

Its input has two fields. `system` is required. `job` names one job the System records, exactly, and the answer then holds that job alone.

```json
{"now": "2026-12-14T16:00:00.000Z", "system": "server-1", "status": "needs_you",
 "lastSeenAt": "2026-12-14T15:59:50.000Z", "sleeps": false,
 "timeZone": "Europe/Berlin", "runsAt": "2026-12-14T15:59:50.000Z",
 "jobs": [
   {"job": "backup", "graceMinutes": 60, "state": "overdue",
    "stateSince": "2026-12-14T03:01:00.000Z", "latestRun": null,
    "nextDueAt": "2026-12-15T02:00:00.000Z", "wasDueAt": "2026-12-14T02:00:00.000Z",
    "failing": null,
    "overdue": {"id": "888", "raisedAt": "2026-12-14T03:01:00.000Z",
      "reason": "Scheduled for 2026-12-14 03:00 Europe/Berlin; no successful run since."},
    "runsKnown": true, "omittedRuns": 0, "runs": [], "missed": ["2026-12-14T02:00:00.000Z"]},
   {"job": "rotate-logs", "graceMinutes": 60, "state": "ok",
    "stateSince": "2026-12-13T23:15:02.000Z",
    "latestRun": {"startedAt": "2026-12-13T23:15:00.000Z",
      "finishedAt": "2026-12-13T23:15:02.000Z", "exitStatus": 0},
    "nextDueAt": "2026-12-14T23:15:00.000Z", "wasDueAt": null,
    "failing": null, "overdue": null, "runsKnown": true, "omittedRuns": 76,
    "runs": [
      {"startedAt": "2026-12-13T23:15:00.000Z",
       "finishedAt": "2026-12-13T23:15:02.000Z", "exitStatus": 0},
      {"startedAt": "2026-12-12T23:15:00.000Z",
       "finishedAt": "2026-12-12T23:15:03.000Z", "exitStatus": 0}],
    "missed": []}],
 "omitted": {"jobs": 0}}
```

The example shows two of the 14 runs returned for `rotate-logs`. The Hub holds 76 older runs.

`timeZone` is the System's IANA time zone, which its schedules are read in, and null while unknown. Without it, `nextDueAt` and `wasDueAt` are null and the Hub raises no Job overdue. `runsAt` is when the Hub received the System's latest job runs, on the Hub's clock, and null when it never has.

`jobs` lists each job the System records, in the Jobs page's order: failing first, then overdue, then by latest run, newest first, with jobs that never ran last, then by name. An unpaired System's jobs are listed as its records were left.

- `graceMinutes` is the awake time the Hub waits after a scheduled time before it raises Job overdue.
- `state` is the Jobs page's word, the first of these that holds. `failing` when the latest run exited with a status other than 0, or Job failing is open. `overdue` while Job overdue is open. `ok` when the job has run. `due` when it has never run and is not overdue. Before the first run, `latestRun` is null. The job stays `due` through its awake-time grace period and reads `overdue` when the Hub raises Job overdue.
- `stateSince` is when that state began: the latest run's finish for `failing` and `ok`, and the Job overdue's raise for `overdue`. It is null for `due`, and for a `failing` job with no run the Hub mirrors.
- `latestRun` is the latest run the Hub mirrors, with `startedAt` and `finishedAt` on the System's clock, and null when it mirrors none.
- `nextDueAt` is the job's next scheduled time after `now`, and null when the time zone is unknown or the schedule names no time. `wasDueAt` is the scheduled time an overdue job missed, the latest one its grace has passed since on the wall clock, and null when the job is not overdue.
- `failing` and `overdue` are the open Job failing and Job overdue, each with its `id`, `raisedAt`, and the Hub's latest `reason`, and null when not open. Both can be open at once.
- `runsKnown` is false while the Hub cannot judge the job's runs: the System has never sent runs, its latest runs were too large to send, or the Collector or the Hub could not read this job's runs. While it is false, the Hub leaves the job's Conditions as they are, so `state` can be older than the job's real runs.
- `runs` lists the job's latest runs, at most 14, newest first. `missed` lists the scheduled times among the Jobs page's last 14 strip cells that no run answered, at most 14, newest first. Both are null when the System has sent no run history, as from an older Collector, so its earlier runs are unknown rather than missed. With known history, `runs` is empty when the job has never run. The job can still have missed scheduled times. `missed` is empty when it missed none. `missed` is also empty while the time zone is unknown. It reads the schedule against the runs by the wall clock, and no further back than the runs the Hub holds speak for. Job overdue waits for awake time instead, so a missed time raises nothing while the System slept through its grace.
- `omittedRuns` counts the job's runs beyond the latest 14. Count each start time once across stored history and the mirrored latest run. The count is null when `runs` is null. Selecting one job keeps the same limit. Older runs are unavailable through this tool.

An answer holds at most 200 jobs, the first 200 in that order. `omitted.jobs` counts the jobs the cap dropped, and is 0 when it dropped none.

### Hub statistics

The three tools share the [statistics API](#statistics-api) reads. `hub_statistics` and `hub_statistics_daily` return the latest and daily readings shown in Doctor. `hub_refresh_passes` returns individual refresh passes from the API. Their schemas live in `packages/schema/src/statistics-read.ts`.

The answers hold aggregates only, as the API's do: no System or Session identifier, transcript path, content, or error text. A reading, a pass, `summarizedThrough`, `expectedThrough`, and `pending` have the API's form and meaning. A tool's pages are smaller than the API's, so an answer fits in an agent's context. A cursor names a position, not a page, so a cursor from the API works in the matching tool, and the reverse. Each answer includes `now`, the dashboard's clock at the time of the read. `pending` and `expectedThrough` are judged as of `now`.

Each of these answers with a tool error of one sentence:

- A Hub that has not yet migrated to record scale levels, which says to upgrade the Hub.
- A database that cannot be read, which says the dashboard cannot answer right now.
- An input the statistics API refuses with 400, with the same reason: a day that does not exist, a daily `from` after its `to`, a time of another form, a passes `to` no later than its `from` or more than 14 days after it, or a cursor of another form.

A statistic not listed in [Statistics API](#statistics-api), or a day not written `YYYY-MM-DD`, fails the input schema.

#### Latest statistics

`hub_statistics` takes no input. It answers with the API's latest read and `now`:

```json
{"now": "2026-12-15T00:30:00.000Z",
 "summarizedThrough": "2026-12-13", "expectedThrough": "2026-12-13", "pending": true,
 "statistics": [
   {"statistic": "max_requests",
    "latest": {"statistic": "max_requests", "day": "2026-12-13",
      "observedAt": "2026-12-14T01:01:10.000Z", "quality": "complete",
      "value": 9910, "unit": "requests", "warningLimit": 10000, "alertLimit": 30000,
      "level": "clear", "levelSince": "2026-12-02T01:00:00.000Z",
      "levelObservedAt": "2026-12-14T01:01:10.000Z", "changedFrom": null}}]}
```

The example shows the first of the 13 statistics. `statistics` always lists all 13, in the API's order, so the answer needs no cap. `latest` is null for a statistic the Hub holds no reading of.

#### Daily statistics

`hub_statistics_daily` answers with stored daily readings and the days that have none.

Its input has four optional fields, as the API's daily read takes them. `statistic` keeps one statistic. `from` and `to` keep days on or after and on or before those dates. `after` is the cursor that `next` gave.

```json
{"now": "2026-12-15T00:30:00.000Z",
 "summarizedThrough": "2026-12-13", "expectedThrough": "2026-12-13", "pending": true,
 "readings": [
   {"statistic": "max_requests", "day": "2026-12-08",
    "observedAt": "2026-12-09T01:01:10.000Z", "quality": "complete",
    "value": 9604, "unit": "requests", "warningLimit": 10000, "alertLimit": 30000,
    "level": "clear", "levelSince": "2026-12-02T01:00:00.000Z",
    "levelObservedAt": "2026-12-09T01:01:10.000Z", "changedFrom": null},
   {"statistic": "max_requests", "day": "2026-12-09",
    "observedAt": "2026-12-10T01:01:10.000Z", "quality": "complete",
    "value": 9652, "unit": "requests", "warningLimit": 10000, "alertLimit": 30000,
    "level": "clear", "levelSince": "2026-12-02T01:00:00.000Z",
    "levelObservedAt": "2026-12-10T01:01:10.000Z", "changedFrom": null}],
 "next": null,
 "gaps": [{"statistic": "max_requests", "from": "2026-12-10", "to": "2026-12-10"}],
 "omitted": {"readings": 0, "gaps": 0}}
```

The example answers `statistic` `max_requests`, `from` `2026-12-08`, and `to` `2026-12-14`. It shows the first two of five readings, for 8, 9, 11, 12, and 13 December. 10 December has no reading, so it is a gap. 14 December is not a gap: `pending` is true, so the Hub is not yet due to have summarized it.

- `readings` holds the stored readings the input selects, in the API's order: oldest day first, then by statistic name in code-unit order. An answer holds at most 100 readings. When more remain, `next` names the cursor for the next page. Ask again with the same input and `after` set to it. `next` is null on the last page.
- `omitted.readings` counts the selected readings after this page. It is 0 on the last page. Readings on earlier pages are not counted.
- `gaps` lists, for each selected statistic, each run of consecutive days with no reading, from its first day to its last. The days checked run from `from` through `to`. Gap detection starts no earlier than the first day the Hub holds for any statistic, as in Doctor. Without `from`, it starts on that day. It ends at `expectedThrough` when `to` is absent or later. If the Hub holds no readings, `gaps` is empty. A night the Hub missed is a gap of every statistic. A missed point sample, which [Nightly observations](#nightly-observations) leaves absent, is a gap of that statistic alone. A gap is never a value of zero.
- Gaps follow the statistic order of `hub_statistics`, starting with `max_requests`. Within each statistic, the oldest gap comes first. An answer holds at most 100 gaps, and `omitted.gaps` counts the gaps the cap dropped. Gaps and `omitted.gaps` describe the whole question, so every page of one question carries the same gaps while the readings do not change. To see the gaps the cap dropped, narrow `statistic`, `from`, or `to`.

The Hub keeps daily readings for 365 days, so one question reads at most 13 × 366 rows to find its gaps.

#### Refresh passes

`hub_refresh_passes` answers with the refresh passes that finished in a window, and a summary of the whole window.

Its input has three fields, as the API's passes read takes them. `from` and `to` are required and take the form that the [Service stops read](#service-stops-api) takes for `since`. `to` must be later than `from` and no more than 14 days after it. `after` is the cursor that `next` gave. The Hub keeps passes for 14 days. The window can extend outside retention or end after `now`. The answer covers only passes the Hub still holds. An empty interval outside retention says nothing about how busy the Hub was. Each page reads a fresh snapshot, so pruning can change the summary between calls.

```json
{"now": "2026-12-12T15:00:00.000Z",
 "from": "2026-12-12T14:00:00.000Z", "to": "2026-12-12T15:00:00.000Z",
 "passes": [
   {"hubRun": "5f0c8e9a-3b7d-4c1e-9a2f-6d8b1e4c7a90", "ordinal": 412,
    "finishedAt": "2026-12-12T14:00:13.120Z", "elapsedMs": 10012.4, "budgetMs": 10000,
    "outcome": "success", "eligible": 37, "setAside": 1, "pendingRanges": 0}],
 "next": "88123",
 "summary": {"passes": 238,
   "outcomes": {"success": 236, "session_failure": 1, "abort": 1},
   "hubRuns": 2, "skippedOrdinals": 1},
 "omitted": {"passes": 38}}
```

The example shows the first of 200 passes on the page.

- `passes` holds the passes that finished at or after `from` and before `to`, in execution order. An answer holds at most 200 passes. `next` and `after` page through the rest as on the daily tool, and `omitted.passes` counts the passes after this page.
- `summary` describes every pass in the window, whatever the page. `passes` counts them. `outcomes` counts them by outcome. `hubRuns` counts the distinct `hubRun` values among them, so a value above 1 means the Hub restarted in the window. `skippedOrdinals` counts the ordinals missing between consecutive passes of one `hubRun`, each a lost observation. A loss before a run's first pass in the window, or after its last, is not counted.
- `from` and `to` repeat the window as UTC ISO 8601 times with milliseconds.

The summary does not judge coverage or pressure. Those stay with the Hub's nightly evaluation, and `hub_statistics_daily` reads its results.

Each of the three tools reads one snapshot and takes under a second with a full archive: 365 days of daily readings, and 14 days of passes, about 80,000 at one pass every 15 seconds.

### Session costs

`session_costs` answers what agent Sessions cost at list prices over one of the Agents page's periods. It splits the cost by project, System, model, or Harness, and lists the Sessions behind it. It answers from the read the Agents page uses: the period's Sessions and its cost chart ([Session time and list-price cost](reference/dashboard-sessions.md)). It leaves out the figures the page adds beside them: cost by role, Today's total on a longer period, **Usually by now**, and the running Sessions that had no request in the period. Its schemas live in `packages/schema/src/session-costs-read.ts`.

Its input has seven optional fields:

- `range` is one of the Agents page's periods: `today`, `7d`, or `30d`. It defaults to `today`. Other values fail the input schema.
- `timeZone` is an IANA time zone, such as `Europe/Berlin`. It defaults to `UTC`. Today starts at local midnight in it, and the buckets are its local hours or days. A zone the dashboard does not know is refused, naming it.
- `project` names one project exactly, as the Agents page names it ([ADR-0019](decisions/0019-a-sessions-project-is-the-git-repository-of-its-working-directory.md)).
- `system` names one System exactly, paired or not. This filter uses the Session’s System name, even after [a purge that kept transcripts](#purging-a-retired-system).
- `by` names the breakdown: `project`, `system`, `model`, or `harness`. It defaults to `project`.
- `sort` orders the Sessions by `cost`, `started`, `duration`, or `requests`, each greatest or latest first. It defaults to `cost`.
- `page` is a whole number from 1. It defaults to 1.

An empty `project`, `system`, or `timeZone` fails the input schema.

```json
{"now": "2026-12-16T09:00:00.000Z",
 "period": {"range": "7d", "timeZone": "Europe/Berlin",
   "from": "2026-12-09T09:00:00.000Z", "to": "2026-12-16T09:05:00.000Z"},
 "totals": {"sessions": 2, "systems": 2, "requests": 1840,
   "pricedCostUsd": 41.27, "unpricedRequests": 12, "costUsd": null},
 "buckets": [
   {"from": "2026-12-14T23:00:00.000Z", "to": "2026-12-15T23:00:00.000Z",
    "pricedCostUsd": 8.4, "unpricedRequests": 0},
   {"from": "2026-12-15T23:00:00.000Z", "to": "2026-12-16T09:05:00.000Z",
    "pricedCostUsd": 3.05, "unpricedRequests": 0}],
 "breakdown": {"by": "project", "rows": [
   {"key": "webapp", "requests": 1500, "pricedCostUsd": 35.1,
    "unpricedRequests": 0, "costUsd": 35.1},
   {"key": "notes", "requests": 340, "pricedCostUsd": 6.17,
    "unpricedRequests": 12, "costUsd": null}]},
 "sort": "cost", "page": 1, "pages": 1,
 "sessions": [
   {"system": "server-1", "harness": "claude-code", "source": "claude",
    "sessionId": "4f1c2a9e-7b3d-4e8a-9c21-0d5b6e7f8a90",
    "project": "webapp",
    "firstRequestAt": "2026-12-08T21:14:03.000Z",
    "lastRequestAt": "2026-12-16T08:58:41.000Z", "running": true,
    "requests": 1500, "pricedCostUsd": 35.1, "unpricedRequests": 0, "costUsd": 35.1,
    "topModel": "claude-opus-4-5", "models": ["claude-haiku-4-5", "claude-opus-4-5"]},
   {"system": "laptop-1", "harness": "codex", "source": "codex",
    "sessionId": "019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d",
    "project": "notes",
    "firstRequestAt": "2026-12-12T10:02:00.000Z",
    "lastRequestAt": "2026-12-12T11:40:00.000Z", "running": false,
    "requests": 340, "pricedCostUsd": 6.17, "unpricedRequests": 12, "costUsd": null,
    "topModel": "gpt-5.5", "models": ["gpt-5.5", "unknown"]}],
 "omitted": {"rows": 0, "sessions": 0, "models": 0}}
```

The example shows the last two of the period's eight buckets. The first Session started before the period, so only its requests from `period.from` count. The second Session's requests for the reserved model `unknown` have no list price, so its cost and the period's are lower bounds.

**The period.** `period.from` is local midnight in `timeZone` for `today`, and 168 or 720 hours before `now` for `7d` and `30d`. `period.to` is 5 minutes after `now`. A Collector whose clock runs ahead stamps a request after the dashboard's `now`, and the Agents page counts it while it is no more than 5 minutes ahead, so this answer counts it too. A request stamped later is not counted.

**Which requests count.** A Session counts when it has a request in the period, including its subagents' requests and the Sessions of unpaired Systems. A Session wholly inside the period counts its stored totals. A Session that crosses `period.from` counts only its requests from `period.from`, and so does each bucket a Session crosses. `project` and `system` narrow every figure in the answer to the matching Sessions, and both together keep Sessions that match both. When no Sessions match, the tool returns zero totals, zero-valued chart buckets and empty breakdown and Session lists. A Session with no working directory has a null `project`, and `project` cannot select it. With `project`, the figures match that project's row on the Agents page. The project's own page ends its period at `now`, so it can leave out a request stamped ahead that this answer counts.

**Refresh lag.** The Hub stores Session totals and spans and refreshes them about every 15 seconds ([ADR-0016](decisions/0016-session-stretches-and-totals-are-stored-and-refreshed.md)). A Session the refresh has not reached, a new one included, is absent until it does. After a price change, stored totals can lag until the Hub refreshes that Session.

**Cost.** Amounts are [list-price cost](glossary.md) in US dollars, an estimate and not a bill, as the dashboard reads it. `requests` counts requests. `pricedCostUsd` sums the cost of the priced requests, so it is a lower bound while `unpricedRequests` is above 0. `costUsd` equals `pricedCostUsd` when no request is unpriced, and is null otherwise, so a partial sum never reads as the total. A group whose requests are all unpriced has a `pricedCostUsd` of 0 and a null `costUsd`.

- `totals` covers every matching Session, whatever the page. `sessions` counts them, and `systems` counts the Systems they ran on.
- `buckets` lists local hours for `today` and local days for `7d` and `30d`, oldest first. The first bucket starts at `period.from`. The last bucket contains `now` and extends to `period.to`. The five-minute clock allowance can cross the next hour or midnight without adding a bucket. A day can hold 23 or 25 hours where the clock changes.
- Each bucket gives its `from`, `to`, `pricedCostUsd` and `unpricedRequests`. Once the Hub refreshes all counted Sessions, the bucket amounts and unpriced counts sum to the corresponding `totals`. As on the Agents page, a bucket can reflect new requests or prices before a whole Session's stored total catches up. See [Session time and list-price cost](reference/dashboard-sessions.md).
- `breakdown.rows` holds one row for each `key` of the dimension that `by` names. A project, System, or Harness row sums its Sessions, and a model row sums the requests to that model. The `key` is null for Sessions with no working directory, or for requests with no model. The Harness key is its id, such as `claude-code`. Rows are ordered by `pricedCostUsd`, highest first, then by `key` in code-unit order, with the null key last. An answer holds at most 50 rows, and `omitted.rows` counts the rows the cap dropped. All rows, including the dropped ones, sum to `totals`.

**Sessions.** `sessions` holds one page of the matching Sessions, 25 per page, in the order the Agents table uses. Running Sessions come first. Then the Sessions are ordered by `sort`, greatest or latest first, and a Session with no value for it comes last. Ties fall to `system`, `harness`, `source`, and `sessionId`, in code-unit order. `cost` sorts by `pricedCostUsd`, `started` by `firstRequestAt`, `duration` by `lastRequestAt` minus `firstRequestAt`, and `requests` by `requests`. `pages` counts the pages, and is at least 1. A `page` past the last one answers with an empty `sessions`, unlike the Agents page, which shows the first page. `omitted.sessions` counts the matching Sessions not on this page. Each page is a fresh snapshot, so a Session can move between pages as requests arrive.

- `system`, `harness`, `source`, and `sessionId` identify the Session. Its dashboard page is `/systems/<system>/sessions/<harness>/<source>/<sessionId>`.
- `project` is the Session's project, or null when unknown.
- `firstRequestAt` is the Session's first request, which can be before the period. `lastRequestAt` is its latest request in the period.
- `running` is true when its latest request is no more than 5 minutes before `now`, or after `now`.
- `requests`, `pricedCostUsd`, `unpricedRequests`, and `costUsd` cover its requests in the period.
- `topModel` is the model with the most requests in the period, the first in code-unit order on a tie. `models` lists the models with a request in the period, in code-unit order, at most 10 for each Session. Both use null for requests with no model. `omitted.models` counts the models the cap dropped across the page.

The answer carries no working directory, branch, transcript path, request, tool call, skill, or content. To look further into one Session, open its dashboard page.

Each of these answers with a tool error of one sentence: a `timeZone` refused as above, and a database that cannot be read, which says the dashboard cannot answer right now.

Every answer reads one snapshot and takes under a second at production scale: 10,000 Sessions, 100,000 subagents, and 10 million requests, with a 30-day `range` and no narrowing.

## Agent Session transcripts

A System captures transcripts only from the sources its Collector configuration lists ([ADR-0013](decisions/0013-transcripts-upload-as-acknowledged-chunks-into-postgresql.md)). Capture is off until a source is listed:

```toml
[[sessions.sources]]
harness = "claude-code"            # its standard directory

[[sessions.sources]]
harness = "claude-code"
dir = "~/.claude-work"             # a second profile
name = "claude-work"
```

Each source names a Harness, and optionally a directory and a name, which default to the Harness's standard location and its name. A directory is absolute or starts with `~/`. Two sources may not share a name or a directory, even through a symbolic link, and the Collector refuses to start with such a configuration or with a Harness it does not know. A source whose directory does not exist is skipped, so one configuration can list every source a fleet uses. The Collector reads each directory as its own account and reports each source as capturing, absent, or unreadable. Adding a source uploads the history already in it.

| Harness | Standard directory | Session tree |
| --- | --- | --- |
| `claude-code` | `~/.claude` | `projects/` |
| `codex` | `~/.codex` | `sessions/` |
| `antigravity` | `~/.gemini/antigravity-cli` | `brain/<conversation UUID>/.system_generated/logs/transcript_full.jsonl` |

For Antigravity CLI the session tree consists only of those full logs. The shorter `transcript.jsonl` repeats the steps and can truncate content. Other files under `brain/`, saved conversation binaries and settings stay local. An ACP host can use a separate data directory. Set `dir` to the parent of its `brain/` and give the source a distinct name.

The Collector uploads every file of a source's session tree to the Hub as it grows, separately from Reports, as gzipped chunks the Hub acknowledges by offset. It keeps content the Hub has not acknowledged in a spool, so a Harness pruning its files loses nothing. It reads the trees every 60 seconds, reads only regular files, follows no symbolic link inside a tree, and skips a file whose name is not UTF-8, which has no path the Hub accepts. A JSONL file's chunks end on line boundaries; a last line without a newline, and a whole file that is not JSONL, upload once the file is unchanged across two scans. The Hub stores transcripts as written and keeps them until they are deleted on purpose.

### Upload protocol

A Collector uploads with its System's token as a bearer token, like a Report. The limits and request shapes are in `packages/schema/src/transcripts.ts`.

1. **Open a generation** for each file the Collector has not uploaded before, and whenever a file it has uploaded shrinks, is replaced, or stops matching what it uploaded: `POST /api/v1/transcripts/generations` with `{"source": "claude-code", "path": "projects/my-project/0b1c.jsonl"}`. The path is relative to the source's directory, as the directory lists it, with `/` between segments, and is valid UTF-8 of at most 4096 bytes; a file whose name cannot be written so has no path the Hub accepts. The Hub answers `201` with `{"generation": 42, "held": 0}`.
2. **Send each chunk** of the file in order: `POST /api/v1/transcripts/generations/42/chunks` with the gzipped chunk as the body, as one gzip member or several concatenated, and its offset, counted in bytes of the file before compression, in the `Heimdall-Offset` header. A chunk carries at most 1 MiB of the file and its body at most 2 MiB. The Hub stores the chunk as uploaded and answers `{"held": <bytes of the file it holds>}` in the same transaction.

| Answer | Meaning | The Collector |
| --- | --- | --- |
| `200 {"held": n}` | The chunk is stored, or the Hub held it already. | Removes what the Hub holds from its spool. |
| `409 {"held": n}` | The offset is not where the Hub's content ends. | Resumes from `n` when its spool continues there. Otherwise, as when the Hub holds more than the file has, the file starts over in a new generation. |
| `410` to an open | Every generation at the path was deleted on purpose. | Stops uploading the path and drops its spooled content. |
| `410` to a chunk | The generation was deleted on purpose. A newer generation at the same path may survive. | Drops the generation's spooled content. If the file still grows into it, opens a new generation at the path, and stops the path when that open is refused. |
| `404` | The System opened no such generation. | Opens a new generation when the spool still holds the file from its first byte; otherwise drops the spooled content, and the file starts over in a new generation at the next scan. |
| `401`, `403` | No token, or a token no System holds. | Keeps its spool and retries. |
| `413`, `422` | The chunk body is over the cap, is not gzip, or unpacks past the chunk limit, or the request is malformed, such as an open with an invalid path or a body over 32 KiB. | Keeps that file's spool and retries after backing off, while other files still upload; it is a Collector bug. |

Every upload counts toward the System's Last seen, and no refusal raises a Condition. Every Report carries a `transcripts` section: each source's name, Harness, and status, and the spool's size and the time of its oldest content. A Collector that captures nothing sends no sources and, once what a removed source left is uploaded, an empty spool. The Hub keeps each System's section from the latest Report it was sent in; a Report from a Collector older than this section leaves it unchanged.

`heimdall-hub transcripts delete` deletes whole generations that match every filter given: `--system`, `--source`, and `--before <date>`, which compares a generation's last upload with the start of that day in UTC. At least one filter is required, and `--dry-run` reports what would be deleted. Once every generation at a path is deleted, the Hub refuses new generations there. The [Session insight](#session-insight) derived from deleted generations goes with them.

`heimdall-hub transcripts show` prints transcript lines to stdout as the Hub holds them. It runs on the Hub's System with the Hub's own database access, the only way the raw lines leave the database. It takes a Session, a request, or a locator:

- `--system`, `--source`, and `--session <id>` print the Session's main conversation. `--agent <id>` prints one of its subagents instead, by an `agent_id` from `insight.subagents`. It reads the newest generation at the transcript's path that is not deleted, which is the file as it stands.
- `--system`, `--source`, and `--request <id>` print every line of a request, by a `request_id` from `insight.requests`. A request can span several lines: Claude Code writes one line per content block of a response, thinking, text, and each tool use, all under its `message.id`. The Harness's parser names the request each line belongs to. The command reads every generation that holds the request, the one its locator names first, and prints a line that several generations hold once.
- `--generation <id>` prints that whole generation, and with `--offset <bytes>` only the line that starts at that offset, through its newline. These are the `generation` and `byte_offset` of a locator in `insight.requests` or `insight.tool_calls`. A tool call's locator names the line that holds the call. A request's names the line its usage was read from, which for Claude Code is the response's last line with a stop reason, and holds only that line's content block; `--request` prints the rest. `--system`, `--source`, and `--path` are optional with a locator, and when given, the generation must match them.

An unknown Session, subagent, request, or generation, a deleted generation, and an offset that does not start a line the generation holds each end the command with a message on stderr and exit code 1. Piped, the output is the bytes as stored. On a terminal, every control character is escaped, so no line can drive the terminal. A migration the command applies is reported on stderr, so stdout holds only transcript lines.

The Collector observes Harness processes beside transcripts; see [Harness processes](#harness-processes).

## Installed Harnesses

The Collector reports which Harnesses are installed on its System and at what version, in a Report's `harnesses` section. It finds them by reading directories and package metadata under the account's home directory and the well-known system locations, never by running a Harness: it starts no `claude` or `codex`, so a Harness's own update or telemetry check never runs because of Heimdall. Tool-manager install directories and package metadata are observations, not a provisioner's records.

The section is `{"installs": [{"harness": "claude-code", "location": "mise", "version": "2.1.296"}]}`. Each entry is one install: the `harness`, the `location` kind it was found in, and its `version`. No path is sent. A Harness that is not installed has no entry, and a System with none sends an empty list, which is not the same as a Report without the section. When the Collector finds an install and cannot read its version, in any location kind, the entry's version is `unknown`: a tool directory that is there (its parent lists it) and cannot be listed, a package directory that is there (its parent lists it) and whose `package.json` is missing, too large (over 64 KiB), not a regular file, or without a usable version, and an install that has no release version, such as a mise `ref-<name>` install or a Homebrew `HEAD-<sha>` keg. A System with two installs of one Harness lists both, one entry for each location and version found, in order of Harness, then location, then version; the same location and version found by two paths counts once. Each Harness keeps its newest 32 entries by version, so a Harness with many versions never crowds out another.

| Location kind | Where the Collector looks | The version comes from |
| --- | --- | --- |
| `mise` | `installs/<tool>/` under mise's data directory (`$MISE_DATA_DIR`, else `$XDG_DATA_HOME/mise`, else `~/.local/share/mise`), for the tool names `claude` and `npm-anthropic-ai-claude-code`, or `codex` and `npm-openai-codex` | The name of each directory that is a version. Names that are not a full version, such as the symbolic links `latest` and `2.1`, are skipped, but a link named for a full version counts, as `mise link` makes one. |
| `native` | `claude/versions/` under the data directory (`$XDG_DATA_HOME`, else `~/.local/share`), where Claude Code's native installer keeps one file per version | The name of each entry that is a version. |
| `npm` | `node_modules/@anthropic-ai/claude-code` or `node_modules/@openai/codex` under `~/.npm-global/lib`, `~/.local/lib`, `~/.bun/install/global`, and the system prefixes: `/usr/lib` and `/usr/local/lib` on Linux, `/opt/homebrew/lib` and `/usr/local/lib` on macOS; for Claude Code also `~/.claude/local/node_modules` | The `version` in the package's `package.json`. |
| `homebrew` | `Cellar/<name>/` and `Caskroom/<name>/` under the Homebrew prefix, for `claude-code` or `codex`: `/opt/homebrew` and `/usr/local` on macOS, `/home/linuxbrew/.linuxbrew` and `~/.linuxbrew` on Linux | The name of each directory that is a version. |

A directory name counts as a version when it reads as `major.minor.patch`, each number of at most 8 digits, with an optional `-` or `+` suffix, and the whole is at most 64 characters; a longer or stranger name is not a version. A Homebrew keg name may end in a revision such as `_1`; the reported version leaves it off. A directory the Collector cannot list costs only the installs under it, and it reports an unknown install only when its parent directory can be listed and holds it; when the parent cannot be listed either, nothing is reported for that place. Other places, such as Node version managers other than mise, are not read; a Harness installed only there is not reported.

The Collector looks for installs when it starts and every 10 minutes, and sends the section when it starts, when it changes, and an hour after the Hub last answered a Report carrying it. If the Hub refuses a Report carrying it, the samples are sent again without it, as for the other sections. The Hub keeps each System's latest list, ignores one sent earlier than the one it holds unless the held one claims a time later than the Hub's own clock, leaves it unchanged for a Report without the section, and shows it beside each System on the dashboard.

## Harness processes

The Collector watches the process table for Harness root processes and reports them in a Report's `harnessProcesses` section, so the Hub can set a Session's transcript beside the CPU and memory its Harness used. From the process table it reads only an executable's name, its parent, start, CPU time, resident memory, and working directory. It never reads command-line arguments or environment variables ([ADR-0002](decisions/0002-collector-observes-processes-never-content.md)).

### What counts

A process is a Harness process when its name is exactly one of the Harness's names: `claude` for Claude Code and `codex` for Codex. On Linux the name is the kernel's command name, and the Collector confirms it with the process's executable: the executable's file name must be the same name, or the executable must sit in the Harness's native install directory (`claude/versions` under a data directory), where Claude Code's native installer names each executable by its version. A process whose executable is something else, such as `node`, is named by its executable. On macOS the name is the accounting name `ps` prints as `ucomm`, the file name of the executable the process runs, cut to 16 bytes. For a process whose accounting name is a Harness's or reads as a version, the Collector asks the kernel for the executable's path and applies the same rule as on Linux, so a native Claude Code, whose accounting name is its version, counts as Claude Code when its executable sits in `claude/versions`, and a version-named executable anywhere else does not. Identity is by name, so any executable named `claude` counts as Claude Code. A Harness that runs as a script under another runtime shows as that runtime, is not matched, and cannot be told apart without its arguments. A **root** is a Harness process whose parent is not a process of the same Harness, so a helper Claude Code starts under itself is part of its root's tree, while a Claude Code that an SDK host, a shell, or another Harness starts is a root of its own. Codex runs its subagents as threads of one process, so they get no process of their own and are not told apart here.

### What a row says

Each process in the section has its `harness`, `pid`, `startedAt` (to the second), `cwd` (null when unreadable, such as another user's process; a directory removed while the process runs is reported by the path it had), `repository`, `cpuMicros`, `rssBytes`, `peakRssBytes`, `lastSeenAt`, and, once gone, `endedAt`.

- `repository` is the absolute path of the repository `cwd` belongs to, whose last folder names the project, and null when it belongs to none or the Collector could not tell. A Collector older than [ADR-0019](decisions/0019-a-sessions-project-is-the-git-repository-of-its-working-directory.md) omits it. The Collector looks a directory up when a process is first seen in it and again only when the process's `cwd` changes, walking up from `cwd` to the first `.git` entry and reading only git's pointer files, never running git and never reading anything else in the repository. A `.git` directory makes its parent the repository. A `.git` file holds `gitdir: <path>` on its first line: when that git directory has a `commondir` file, which every linked worktree's has, the repository follows from the common directory it names: one whose name starts with a dot, such as `.git` or a `.bare` kept inside a project folder, names its parent; one whose name ends in `.git` names itself without the suffix; any other names itself. A git directory without a `commondir` file, such as a submodule's or the `.bare` a project folder's own `.git` file points to, makes the working directory its own repository. A `.git` entry that is there but unusable, or a `commondir` file that is empty or cannot be read, makes `repository` null without looking further up. ADR-0019 lists the layouts this names wrongly.
- `cpuMicros` is the user and system CPU time the process and its descendants have used, as read at `lastSeenAt`. On Linux it includes children already reaped, so a build that has finished still counts; on macOS it is the live processes' time. CPU used over a span is the difference of two readings.
- Each CPU second counts once. A root's totals leave out the trees of other roots under it, which count in their own root. On Linux, when a nested root ends and a process in the enclosing root's tree waits for it, its time moves into that tree's reaped children's time (`cutime` and `cstime`), so the Collector subtracts the nested root's last reading from the enclosing root's from then on. It subtracts no more than the tree's reaped children's time grew on the tick that found the nested root gone and the tick after, so time that arrives a tick late still counts once, and a nested root that something outside the tree waited for, such as init after it was orphaned, takes nothing from its former enclosing root. CPU the nested root used after its last reading still counts in the enclosing root. The kernel sums reaped time without saying which child it came from, so this is an approximation at its edges: time reaped two or more ticks late counts twice, and an unrelated child reaped within those two ticks, while an orphaned nested root takes nothing, is subtracted in its place. On macOS no reaped time is counted, so nothing is subtracted. A process's reported `cpuMicros` never falls: a reading below the last one reported, as when a descendant leaves the tree, reports the last one again.
- `rssBytes` is the sum of the tree's resident memory at `lastSeenAt`, which counts shared pages once per process. `peakRssBytes` is the highest of those the Collector saw.
- One Harness process can run several Sessions in turn, and one Session can run in several processes in turn. The Hub links each stretch of a Session to the process that ran it by Harness, System, working directory, and time, and only when the match is unambiguous, as [Linking Harness processes to Sessions](#linking-harness-processes-to-sessions) describes.

### How it is read

The Collector shares one table pass per 15-second Vitals interval between Harness tracking and hot-process observations.
On Linux it reads each process's `/proc/<pid>/stat`, at most 64 at once.
It reads `exe` links for Harness candidates and the hottest processes, and `cwd` links for Harness roots.
On macOS it runs `ps -axww -o pid=,ppid=,rss=,etime=,time=,ucomm=` once.
Through libproc in libSystem and `bun:ffi`, `proc_pidpath` resolves executable paths for Harness candidates and the hottest processes.
`proc_pidinfo` reads each root's working directory and exact BSD start where permitted.
When it first sees a root, and again when the root's working directory changes, on either platform, the Collector checks for a `.git` entry in it and each folder above it until it finds one, and reads the first 4 KiB of that entry when it is a regular file, and of the `commondir` file in the git directory it points to; it opens each without blocking and reads it only when the open file is regular, and an entry it cannot examine stops the walk as an unusable one.
It also reads every process's cross-user lifetime identifier for hot-process observations, which `ps` does not supply.
No column or call reads a process's arguments or environment.

### Identity

A process is its System, Harness, pid, and start. Within one Collector run, a pid read again is the same process when the kernel's record of its start is the same: the start in clock ticks since boot on Linux, and the start time the kernel recorded on macOS. A wall-clock step moves neither, and a process's `startedAt` is the one the Collector computed when it first saw the process, so a step never splits a running process. On macOS, when the kernel will not give a process's start, the start is the time `etime` ago, to the second, and a pid seen again with a start more than 5 seconds apart is a new process. The Hub matches a section to its rows by Harness, pid, and a start within the same 5 seconds; when a pid was reused within them, each process takes the row whose start is closest, and each row is taken by one process. Across a Collector restart, a Linux start is computed again from the boot time, which moves with every wall-clock step since boot; a restart after a step of more than 5 seconds splits each running process into the row the Hub closes as missed and a new one.

### Ends

The section lists every root running now, with no `endedAt`, and every root that ended and the Hub has not acknowledged, with an `endedAt` that is the time of the tick that found it gone, so the true end falls up to one interval earlier. The Collector keeps ended roots until the Hub answers a Report carrying them, so an outage loses no end. A section lists at most 512 processes, running and ended together: the running ones first, then as many ended ones as fit, the oldest dropped first. If the Hub refuses a Report carrying the section, the ended roots it carried count as answered and are dropped too, since a refused Report counts as seen ([ADR-0005](decisions/0005-rejected-reports-count-as-seen-conditions-keep-a-timeline.md)). A dropped end reaches the Hub as a missed one, as below, when the Hub held the process as running; a process that started and ended between Reports the Hub stored never reaches it. When the Collector was not running to see a process end, the Hub closes it too: a process the Hub holds as running that a later section no longer lists gets the last time the Collector saw it as its end, and is marked as an end the Collector missed, since the real end is later than that. A process that is running has no end in the Hub either.

### What the Hub keeps

The Hub keeps one row per process, with its working directory, repository, start, end, peak memory, and last sighting, and keeps the rows. A section that carries a working directory sets the repository with it, null included, unless it comes from a Collector that does not send `repository`. A row changes only for a section sent no earlier than the one that last touched it, unless the row claims a time later than the Hub's own clock. Each reading a section carries, a process's `cpuMicros` and `rssBytes` at its `lastSeenAt`, is a sample on the Vitals time axis, stored once however often it is resent, and rolled up into 5-minute buckets as it arrives. Samples and their rollups follow Vitals retention: samples for 14 days and rollups for a year ([ADR-0008](decisions/0008-vitals-roll-up-as-they-arrive-serve-prunes.md)). A Report without the section leaves the rows as they are.

## Session insight

The Hub derives Session insight from the transcripts it holds: each Session, each of its subagents, each request, and each tool call. The facts are a projection of the archive that the Hub can always rebuild from it ([ADR-0014](decisions/0014-session-insight-is-a-rebuildable-projection-read-through-insight-views.md)). The Hub parses transcripts after it stores them, never as they arrive. Every reader reads the facts through the views and functions in the `insight` schema, described [below](#the-insight-views). The views also compute [cost](#cost) when read. The Hub uses each request's list-price cost to refresh the Session's stored totals.

### How the Hub parses

Each Harness has a parser with a version number. Claude Code, Codex and Antigravity CLI have parsers. A source runs the Harness the latest Report sent for its System names for it. The Hub remembers that Harness after the source leaves the Collector's configuration, so a removed source's transcripts are still parsed. A source no Report has named waits until one does. Transcripts the Hub held before it remembered Harnesses, from a source that no held set names, run the Harness the source is named after, which is the default name.

`serve` parses every 15 seconds. Each run reads up to a budget of 64 MiB of transcript content, and every chunk it fetches counts in full, including a chunk it fetches again and a read that fails. A read asks for no more than is left of the budget, unless no whole line fits in that: then the run reads again from the same byte, up to 16 MiB and a byte, to finish the line that crosses the budget. A read fetches whole chunks, so up to 1 MiB more than it asks for at each end, and a run fetches at most 84 MiB. It reads each generation from where its parser last stopped, in batches of at most 16 MiB and a byte, enough for a line at the cap and its newline, joining the generation's chunks in offset order, oldest upload first. A read fetches the chunks two at a time and unpacks them one at a time, so it holds no more than its batch, two packed chunks, and one unpacked. A line without its newline waits for the rest unless it is the last line the generation holds and reads as JSON, so a line the Collector split across chunks is parsed once it is whole. A batch stops after the line at which it holds 100,000 requests and tool calls, and the next batch starts after that line; the database stores a batch's facts in statements of at most 5,000 rows each. A batch's facts and the generation's progress commit together, and the progress moves only from where the batch was read, so a run that fails, a Hub that restarts, or a delete during a run loses nothing: the next run resumes from the progress as it stands. When the Hub keeps up, Session insight trails an upload by about 15 seconds, and a Session by about a minute more, since a Collector uploads every 60 seconds. A backlog or a rebuild parses up to 64 MiB a run, so it trails further until it catches up.

The parser holds every line to bounds, so one bad line never stops the rest:

- A line longer than 16 MiB is unreadable. The Hub skips it 16 MiB at a time as it reads, so it never holds the line whole.
- NUL and unpaired surrogates in text become U+FFFD.
- An id or a name is at most 255 characters, and other text at most 4096. A working directory and a branch are text, kept as written.
- A token count is a whole number from 0 to 1,000,000,000.
- A time is within the years 1 to 9999, and a response must have one.

A line that breaks a bound, or is not JSON, yields nothing and is counted unreadable.

A field that names or identifies something holds only a value shaped as one, so no prose a line carries there reaches the views:

- A model, a tool, an MCP server, an agent type, a workflow phase, or a stop reason is a letter or digit followed by letters, digits, and `:_./@+-`.
- An id, such as a response's, a tool call's, a line's `uuid`, a subagent's spawning tool call, or its parent agent, is a letter or digit followed by letters, digits, and `_.:-`. So are the Session id, agent id, and workflow run a file's path names. A file whose path names any of them otherwise is misnamed: it yields no Session or subagent, and `insight.parse_status` counts it.
- A Harness version is a digit followed by letters, digits, and `.+-`.
- A command or a skill is shaped as the [Claude Code](#claude-code) section describes.

A value not shaped as its field requires is left out. When a fact needs it, as a request needs its id and model, a tool call its id, name, and MCP server, and a command its name and its line's `uuid`, the fact is left out too and the line is counted unreadable. Otherwise the field is null, and the line is read.

A generation that cannot be read, through a gap between its chunks or a chunk that does not unpack to its stored length, is recorded failed for the parser's version, and so is one whose facts the database refuses. Any other error parsing a generation, such as a parser error or a statement that outlasts its timeout, fails that attempt, and the run goes on to the next generation; a generation whose attempts fail three runs in a row is recorded failed too. A batch that stores starts the count again. `serve` logs each generation recorded failed. A failed generation no longer counts as pending, so the rest of the archive proceeds and the views can switch without it. The parser's next version tries it again. An error that is no generation's fault counts against none: a lost or refused connection, or a server out of resources, shutting down, or restarting, which are SQLSTATE classes 08 and 53 and the states 57P01 to 57P03, and Bun's own errors for a connection it could not open, lost, or found the server had ended, including a socket it could not open at all, which carries no code. The run stops, `serve` logs it, and the next run tries again.

Every fact carries its Harness and the parser version that wrote it, and the `insight` views show only each Harness's current version. A Harness's first parser version becomes current once no generation is pending for it. Codex and Antigravity CLI also require a source mapped to that Harness. A Report can establish the mapping before the first upload, even for an absent source. Claude Code needs no source mapping. A Hub whose parser has a later version than the current one rebuilds: it writes that version's facts beside the current ones, and runs only its own parser, so the current set stays as it was while the views keep showing it. The views switch to the new version in one statement once it has read every generation at least as far as the current version had, unless it failed there. An upload that lands during the rebuild, which the current version has not read either, does not hold the switch back. `serve` logs the switch. That run and the ones after it delete the earlier version's facts, at most 10,000 rows of each table a run. A restart during a rebuild resumes it. Until a Harness's first version is current, the views show none of its Sessions.

Versions only move forward. A Hub whose parser is older than its Harness's current version, as when two Hubs share a database during an upgrade, leaves that Harness alone and logs why. No Hub switches a Harness back to an earlier version. A Hub deletes only facts of versions earlier than both the current version, which each delete reads as it runs, and its own. A version earlier than the current one never becomes current again, so no Hub deletes the current version's facts or a newer Hub's rebuild, and a Hub that falls behind during a run deletes none of a version later than its own.

A request counts once within a System's source, however many generations or files hold it, keyed by the identity its parser derives from the transcript, and so does a tool call. Deleting generations with `heimdall-hub transcripts delete` deletes, in the same transaction, the facts of every Session the generations touched, and resets that Session's other generations so the next runs parse them again. The Session leaves the views until its current version has parsed it again from the generations that still hold it, so it reappears whole and never half-built. A request or a tool call that another Session's generation still holds is derived again from that generation, and that Session stays shown. A live Session that only grows stays shown, its new facts appearing as they are parsed. The cleanup of an earlier version's facts takes no lock, so it can deadlock with a delete, and PostgreSQL aborts one of them. An aborted cleanup loses nothing and a later run repeats it; an aborted delete tries its transaction again, up to three tries with a short backoff, and fails with the deadlock after the third, having deleted nothing. A delete waits for any batch being stored to commit, and no batch is stored while a delete runs: a run that finds one under way leaves the rest to the next run. So a batch either commits before the delete reads the facts, or finds its generation deleted or its progress reset, and no Session-level projection outlives its transcript. A Session touched during a rebuild stays hidden until the rebuild's version is current and has parsed it again, since only the new parser runs.

### Claude Code

The parser reads a source's `projects/` tree:

- **A Session** is a main conversation, `projects/<encoded cwd>/<session id>.jsonl`. A resumed Session appends to its file under the same id, so it stays one Session, and the Harness version at its first and last line can differ. `/clear` starts a new Session in a new file. A Session that keeps its file and id when it is compacted stays one Session; no compaction appeared in the transcripts the parser was checked against.
- **A subagent** is `<session id>/subagents/agent-<agent id>.jsonl`, and a workflow agent `<session id>/subagents/workflows/<run>/agent-<agent id>.jsonl`. The `.meta.json` beside each names its agent type and spawn depth, and either the tool call that spawned it, which the parent conversation, the main conversation or another subagent, made, or the phase of the workflow run that started it. A workflow's `journal.jsonl`, tool outputs in `tool-results/`, and memory files hold no facts and are not read.
- **A request** is one API response. Claude Code writes one line per content block and repeats the response's usage on each, so the parser keeps one line per `message.id`: the last line with a stop reason, or, for a response that was interrupted and has none, the last line. A `<synthetic>` message, which Claude Code writes itself, is not a request. A request names the model the API answered with, such as `claude-haiku-4-5-20251001`, which can differ from the alias Claude Code's own cost tally uses.
- **Tokens** are as Claude Code recorded them. Reasoning tokens are within output tokens, and cache write tokens are split into 5-minute and 1-hour writes. Context fill is input, cache read, and cache write tokens together.
- **A tool call** is a `tool_use` block, and the first line that holds a call keeps it. An MCP tool, `mcp__<server>__<tool>`, names its server, and the `Skill` tool names its skill. A slash command a person typed, from `<command-name>` in a user line, is a tool call of kind `command` that names the command and no skill, since a built-in command such as `/doctor` is none. A request also names the skill Claude Code attributed it to. A command or skill name is a letter or digit followed by at most 63 letters, digits, and `:_./-`, after an optional `/`. A command named anything else, such as prose a prompt wrapped in the tag, is left out and the line counted unreadable, and a skill named anything else is null: the views carry no content. Listings of the skills available invoke none.
- **A command's id** is its line's `uuid` for the line's first command, and `<uuid>#1`, `<uuid>#2`, and so on for the rest, or, where that would pass 255 characters, the `uuid`'s SHA-256 in hex followed by `#1` and so on. The first line with a command under a `uuid` owns every command under it, so a later line with the same `uuid`, as when Claude Code writes a line again, adds none, however many commands it carries.
- **Times** are not in order within a file, so a Session or subagent spans its earliest and latest line, with the working directory, branch, and Harness version of each.

Totals from transcripts match Claude Code's own running tally, the `cost-state` lines in a main transcript, with three known gaps. Claude Code counts side requests, such as naming the Session, that it never writes to a transcript. An interrupted response is recorded with the usage of its last line, which can be lower than what the response used. And the tally can miss an interrupted subagent response that the transcript records, which the totals count.

### Codex

The versioned parser reads a Codex source's `sessions/**/rollout-*.jsonl` files. Its fixtures pin the format measured in Codex 0.154.0–0.162.1.

- **Identity** comes from `session_meta.payload.id` in the file's first record, with `cwd` and `cli_version` from that header. Git is a start snapshot and may be absent. A copied parent's header never replaces the file's identity. The first record is the header attempt: anything other than a valid `session_meta` invalidates the file's identity, so it has no owner and yields no facts. A run started as a separate program, including `codex exec`, is a Session of its own.
- **A subagent** carries `session_meta.payload.parent_thread_id`, its immediate parent thread. The Hub links nested subagents to the root Session and exposes their immediate parent in `insight.subagents.parent_agent_id`. Upload order does not change the resulting hierarchy. A missing parent's transcript leaves a Session with a null main path, as with Claude Code.
- **Fork replay** is identified only by explicit rollout `ordinal < subagent_history_start_ordinal`. The parser keeps the child's own header and drops every inherited record, including copied headers and the 3–4 replayed lines per measured file with no parent match. Those unmatched lines are inherited context, not new child work. Timestamps and matching against the parent's file do not decide ownership. A fork with a cutoff but no ordinal drops the affected record and counts it unreadable. A legacy fork with `forked_from_id` but no cutoff is counted unreadable and yields no facts: its replay boundary cannot be recovered reliably. Other legacy files with no fork need no ordinal.
- **A request** is `token_usage_record.payload.usage`, keyed by its unique `response_id`. The parser never sums `total_*`, `thread_*`, or `turn_*` fields or counts requests from `token_count` events. Repeated token-count events, including the measured 195 of 4,153 events that repeat the previous total, add no usage. Requests use the model in `turn_context.payload.model` for their own `turn_id`, even across a model switch. A request conflict cannot move a Codex response to another conversation. Usage before any turn context, or for an unknown turn id, is retained with model `unknown`, a reserved unpriced sentinel. Every Codex request's `stop_reason` is `completed`. Interrupted responses have no usage record and are absent from requests and totals, rather than estimated from token-count events.
- **Tokens** keep the shared projection's meaning. Codex's `cached_input_tokens` are within `input_tokens`, so the projection separates cache reads from uncached input. Reasoning is within output. A request whose cache reads plus writes exceed input, or whose reasoning exceeds output, is dropped and counted unreadable, including when its model is unknown. Cache writes are kept separately and were zero in every measured request; Codex records no duration split. A main fixture's per-request totals reconcile with its final cumulative usage. A compacted Session's do not: the request that compacts it has a usage record, which the totals count, and Codex's cumulative usage leaves it out. A fork's cumulative usage also contains the inherited baseline, which must be removed before reconciling its own requests.
- **Context window** is stored per request in `projected_requests.context_window`, and `insight.requests.context_window` reads it before the price table's (see [Cost](#cost)). It comes from the request's `turn_started.model_context_window`; `token_count.info.model_context_window` can fill an unknown window for later requests in the current turn. A missing window stays null; a later turn-start event without a window preserves the window already learned. Token-count events usually follow their usage record, so they are not assumed to describe the next turn's model. Continuation state retains the header, replay boundary, the latest 1,000 turn identities, models, and windows, and the shaped facts drawn from the opening so far ([Session tags](#session-tags)) across batches. The projection stores the owner agent id separately in `parse_progress.agent_id`; continuation state is opaque to the projection.
- **Tools** are completed `CommandExecution`, `McpToolCall`, `FileChange`, and `CollabAgentToolCall` items in `event_msg/item_completed`. The enclosing `exec` custom call adds none. MCP items expose their server and tool, and collaboration items expose their tool. Commands and file changes use their item type as the name. Item ids are hashed with the thread id to count a local item once without collisions between threads. Completed items identify a turn rather than an API response, so their `request_id` stays null.
- **Skills** have no recorded invocation event. Reads of `skills/<name>/SKILL.md` and user `<skill><name>…</name>…</skill>` messages infer a skill. `insight.tool_calls.skill_inferred`, appended at the end, is true for these facts and false for Claude Code's recorded invocations. Every inferred skill has its own row of kind `tool`, name `Skill`, and `skill_inferred = true`. CommandExecution rows carry no skill annotation. Counts of completed tool items exclude inferred skill rows. Skill messages count once by thread, timestamp, and shaped skill name. Listings of available skills infer none. Message text, commands, file changes, and tool output never reach a view.

**Parent cumulative totals exclude later subagent usage.** The pinned [0.154.0 Session state](https://github.com/openai/codex/blob/rust-v0.154.0/codex-rs/core/src/state/session.rs) and [0.162.1 Session state](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/core/src/state/session.rs) accumulate only that thread's responses. The [Session implementation](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/core/src/session/mod.rs) records usage with its own thread id, seeds a fork from inherited history, and sends a child's completion status to its parent without usage. The Hub therefore sums each conversation's own requests once into `insight.session_totals`; `insight.main_conversation_totals` excludes subagents. The [ordinal implementation](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/rollout/src/ordinal.rs) confirms that the replay boundary uses explicit persisted ordinals, not physical line numbers.

### Antigravity CLI

The parser reads the full JSONL log verified with Antigravity CLI 1.5.29 over ACP. The conversation UUID in the path identifies one Session within its System and source. A resume appends steps to that Session. The dashboard calls the Harness Antigravity.

- Each step has a zero-based `step_index` and a `created_at` timestamp. The earliest and latest times bound the Session. The log supplies no structured working directory, branch, CLI version or parent conversation. The parser leaves them unknown.
- A `PLANNER_RESPONSE` with a model and usage records one request. The conversation UUID, step index and creation time identify it across scans and generations. Each named entry in its `tool_calls` adds a tool call identified by the same fields and the entry's position. A later result step adds no call.
- `input_tokens` counts uncached input. Add `cache_read_tokens` to get total input. `output_tokens` gives the output. There is no separate cache write charge or reasoning breakdown in these logs. The Hub counts a response missing a required count or model as unreadable. It records no request, tool calls or cost estimate for that response. The Hub keeps the original line in the archive. Model names retain their effort suffix, so a model without a matching price stays unpriced.

### Session tags

A started conversation's role, review seat, and launching Session come from a session tag, or from T3 Code's sub-agent preamble when it has no tag, in the conversation's opening messages ([ADR-0025](decisions/0025-session-tags-name-a-started-conversations-role-seat-and-launcher.md)). The parsers read them for every Session's main conversation and every subagent, except a Codex subagent, whose brief is encrypted: it has no role of its own.

**The opening messages** are a conversation's user messages before its first response, in file order:

- On Claude Code, the `user` records before the first `assistant` record from the model. A `<synthetic>` record, which Claude Code writes itself, does not end the opening. No other record type is read for it or ends it, `last-prompt` included.
- On Antigravity CLI, the string `content` of `USER_INPUT` steps before the first `PLANNER_RESPONSE`.
- On Codex, the `response_item` messages with role `user` before the first `response_item` the model produced: a `reasoning` item, an item whose type ends in `_call`, such as `function_call` or `custom_tool_call`, or a `message` with role `assistant`. Every other `response_item`, such as a `developer` message or `additional_tools`, neither is read nor ends the opening, and neither does any other record type. No line a fork replays from its parent is read.

A line the parser cannot read, such as one that is not JSON or one that breaks a bound, is no record: it neither ends an opening nor belongs to one, so a tag on such a line is not read, and a response written on one leaves the opening open. A user message with no time, or whose time is outside the years 1 to 9999, is not part of the opening, so every opening has a time. The opening's text is never stored, so it is not held to the 4096-character bound on text, and a long brief is read whole. A message's text is its string `content`, or the `text` of each of its content blocks in order: on Claude Code, of its `text` blocks only, the blocks a command is read from too. Each string is split into lines at `\r\n`, `\n`, and `\r` on its own, so two blocks never join into one line. A thread title is never read.

**A session tag** is a line that, with leading and trailing whitespace removed, starts with `session-tag:`. What follows `session-tag:` on the trimmed line, with spaces and tabs removed from its start and then split at runs of spaces and tabs, must be one or more pairs and nothing else. A pair is a key, `=`, and a value:

```text
session-tag: role=review seat=<seat> parent=<launching session id>
```

- A key is a letter followed by letters, digits, `_`, and `-`, matched as written: `Role` is not `role`. A value is one or more characters up to the next space or tab. A pair splits at its first `=`.
- `role` is required. `seat` is kept only when the role is `review`; on another role it is still checked and then dropped. `parent` is optional. Any other key is ignored, whatever its value.
- `role` and `seat` are lowercase names: a letter followed by at most 62 lowercase letters, digits, and `-`. `parent` is shaped as an id, as [How the Hub parses](#how-the-hub-parses) defines one: a letter or digit followed by letters, digits, and `_.:-`, at most 255 characters. It is the launching agent's own Harness id for its Session, or for a Codex launcher its subagent's thread id, with no Harness or System prefix; the Hub checks only its shape. No list of roles or seats is kept, so one the Hub has never seen is kept as written.
- A line that starts with `session-tag:` and breaks any of these rules is no tag: text that is not a pair, such as `seat=` with an empty value; a key that repeats; a missing `role`; or a `role`, `seat`, or `parent` not shaped as above, such as `role=<role>`. Reading goes on to the next line.
- The first well-formed tag counts, and ends the search for a tag and a preamble: no line after it is read for one. The opening itself still runs to the first response. A line that mentions `session-tag:` after other text is no tag.
- A record whose text holds a line that is no tag but starts with `session-tag:`, before the first well-formed tag, counts one unreadable line in `insight.parse_status`, however many such lines it holds. It still yields its other facts, such as its commands.

**T3 Code's preamble** gives a conversation its role when no opening line is a well-formed tag. It is the first opening line that, with leading and trailing whitespace removed, reads exactly `Act as the <role> sub-agent for this task.`, where `<role>` is shaped as a tag's role. A preamble gives no seat and no launching Session. A tag anywhere in the opening wins over a preamble.

**What a conversation keeps:** `role`, `seat`, the tag's `parent` as written in `launching_session_id`, and `role_source`: `tag`, `preamble`, or null when its opening held neither. A conversation whose opening held neither, or that has no opening the Hub holds, has all four null. Resolving `launching_session_id` to a held Session is not a parsed fact, so the parsers do not attempt it.

**Batches and generations.** An opening that a batch ends in the middle of, or that has had no response yet, counts as far as it has been read, and a later batch of the same generation that reads more of it replaces what it gave. Each parser carries what it has drawn from the opening so far in its continuation state: the shaped facts above, the opening's time, null until an opening message is read, and whether its first response has arrived, never its text. A generation's opening is its own user messages before its first response, and a generation with none has no opening. When generations of one conversation give different openings, the one with the earliest time wins, whether or not it held a tag. An opening's time is the time of its first message. Of openings with the same time, one whose first response has arrived wins over one still open, as when a generation was cut off before the brief, and then the generation with the lower id. Generation ids are random ([ADR-0013](decisions/0013-transcripts-upload-as-acknowledged-chunks-into-postgresql.md)), so this last rule only makes the choice the same whatever order the Hub parses the generations in. Deleting generations re-derives these facts from what survives, like every other fact.

### Linking Harness processes to Sessions

The Hub links each stretch of a Session to the [Harness process](#harness-processes) that ran it, so a Session's requests can be set beside the CPU and memory its process tree used. A Session resumed in a new process links to both processes, each for its own stretch. `insight.request_links` computes the links each time it is read. The Hub stores each Session's stretches and refreshes them whenever anything they are computed from changes ([ADR-0016](decisions/0016-session-stretches-and-totals-are-stored-and-refreshed.md)), so `insight.session_stretches` can lag a change by one refresh, about 15 seconds. Either way a link lasts exactly as long as its Session and its process, and a rebuild or a delete changes it with nothing to redo. A link means that one process the Collector saw, and no other it saw, could have run the stretch. A process the Collector never saw can still have run part of a linked stretch, as **Processes the Collector did not see** below describes.

#### Clocks

Every time the link compares comes from the observed System's own clock: a request's time, which the Harness writes; a process's start, end, readings, and last sighting, which the Collector reads; and a Vitals sample's time. The Hub's clock stamps only when a Report arrived, which the link never reads, so a Hub whose clock is off, even by many seconds, links the same. What is left is the precision of a process's start. It is to the second, from the boot time and the kernel's start ticks on Linux and from the kernel or `etime` on macOS, so it reads up to two seconds early or one second late. A process's window therefore opens 2 seconds before its start. A seen end needs no allowance: it is the time of the tick that found the process gone, never before the process ended. A wall-clock step on the System while a process runs moves the transcript's times but not the process's start, so a step of more than 2 seconds can leave a stretch unlinked, or link it to a process it did not run when the step moves it into that process's window alone. The link relies on the System keeping time, as through NTP.

#### Windows

A process's window opens 2 seconds before its start. It **surely ran** until its seen end. While the Hub holds it as running, it surely ran only until 60 seconds, four reading intervals, after its last sighting, since a System whose Reports stopped arriving says nothing of what ran after. After a missed end, it surely ran until its last sighting. It **may have run** until its seen end, and while the Hub holds it as running, without end. After a missed end, it may have run until the Collector looked again: the Hub bounds that by the end of the first 5-minute Vitals bucket after the one that holds the last sighting, since the Collector that sent those Vitals was reading the process table and no longer saw the process. With no Vitals since, it may still be running. Vitals rollups are pruned after a year; a missed end older than that may then have run until a later bucket, which can only unlink a stretch, never link one.

#### Candidates

The candidates for a Session at a time are the processes of its System and Harness that may have run then, from 2 seconds before the start, and whose working directory is the Session's first or last one or is unknown. A process's working directory is the last one the Collector read, and the Hub keeps no earlier one, so the rule assumes a Harness process keeps the directory it started in. A process that changed directory is compared by its new one: it can drop out of a Session it ran in its old directory and leave another process there as the only candidate.

#### Stretches

A stretch of a Session is the Session's requests, its subagents' included, within one longest span of time over which its candidates stay the same, from the first of those requests to the last. Every request belongs to exactly one stretch. A window that opens or closes between two requests starts a new stretch, even if the candidates on either side are the same processes. A Session with no requests has no stretches. A stretch is:

- `linked` to a process when that process is its only candidate, the process's working directory is the Session's first or last one, the process surely ran until the stretch's last request, and the Collector read the process during the stretch: a reading of it lies between the stretch's first and last request. Its last sighting counts as a reading. Readings are kept for 14 days; after that, a whole 5-minute rollup of its readings within the stretch counts as one, so a shorter stretch can lose its link when its readings are pruned, and never gains one.
- `ambiguous` when two or more processes are its candidates: the Hub cannot tell which one ran it, and it links to none. Two processes of one Harness in one directory at once make every stretch they both may have run ambiguous, as does a Session that moved between two directories with a process in each, or a process in a directory the Collector could not read beside another candidate.
- `unmatched` otherwise: it has no candidate, or its one candidate is in a directory the Collector could not read, did not surely run until its last request, or was not read during it.

One process can run several Sessions in turn, as after `/clear`, or at once, as after `/resume` within it, and their stretches all link to it.

#### Processes the Collector did not see

A process the Collector never saw is no candidate: a Harness run as a script under another runtime, a process that started and ended between two readings, one that ran while the Collector was not running, and any beyond the 512 a section lists. That is why a link needs a reading of its process during the stretch. The Collector read the whole process table then, so a process that made requests of the stretch on both sides of that reading was running at it and was seen. A stretch an unseen process ran between two readings has no reading inside it and stays unmatched, and so does a stretch from before its process was first seen. What remains is a Harness the Collector cannot recognize or that a full section left out while it ran, and an unseen process that made requests of a stretch a seen process ran too, so the stretch links to the seen process, the unseen process's requests included. That happens when an unseen process resumes a Session between two readings after a seen process ran it, and when an unseen process starts a Session between two readings and a seen process resumes it later. No rule can tell these apart, since the Collector never read the unseen process. A seen end stamped before a stretch's last request, which a clock step can cause, leaves that stretch unmatched.

### The insight views

The views carry facts and locators, never transcript content, and read no chunk of a transcript. A locator is a System, a source, a path within the source, a generation, and a byte offset in the generation's uncompressed content, from which a reader on the Hub's System can find a line. Times are `timestamptz`, token counts `bigint`, and dollar amounts and context fill `numeric`. A Vitals sample's `cpu_busy_percent` and `load_1` and a process's `cpu_cores` are `double precision`, as the Collector measures them. A request's counts are bounded, so no total can overflow a `bigint`. Every view but the totals, `insight.session_parents`, `insight.session_stretches`, `insight.session_spans`, `insight.session_bursts`, and `insight.request_agents` carries `parser_version`, the version that wrote its rows. A Session a delete is deriving again is in none of them. `insight.session_totals`, `insight.session_model_totals`, `insight.session_role_totals`, `insight.session_stretches`, `insight.session_spans`, and `insight.session_bursts` read what the Hub stored at its last refresh, which `serve` runs every 15 seconds, so they can lag a change, a new Session included, by that long, and after a parser switch until the refresh has reached every Session of its Harness ([ADR-0016](decisions/0016-session-stretches-and-totals-are-stored-and-refreshed.md)). Changing a view's columns is a documented change ([ADR-0014](decisions/0014-session-insight-is-a-rebuildable-projection-read-through-insight-views.md)).

Every view in this table but `insight.parse_status` starts with the Session's key: `harness`, `system`, `source`, and `session_id`, the Harness's id for the Session.

| View | One row per | Columns after the key |
| --- | --- | --- |
| `insight.sessions` | Session | `path` of its main transcript, null when the Hub holds only its subagents; `started_at` and `ended_at`; `first_cwd` and `last_cwd`; `first_git_branch` and `last_git_branch`; `first_harness_version` and `last_harness_version`; and `repository`, the repository of the most recently started Harness process on the Session's System whose working directory is the Session's last (else first) one and that reported a repository, whether or not it ran the Session, null when there is none. The first and last are as of `started_at` and `ended_at`. After `repository`: the main conversation's `role`, `seat`, `launching_session_id`, and `role_source`, as [Session tags](#session-tags) describes. Then `effective_role`, `effective_seat`, and `role_class` follow the [role split](#cost-by-role-and-review-seat). |
| `insight.subagents` | subagent | `agent_id`; `parent_agent_id`, null when the main conversation or a workflow run spawned it; `agent_type`; `depth`, 1 for a subagent the main conversation spawned; `tool_use_id`, the spawning tool call's `call_id`; `workflow_run` and `workflow_phase` for a workflow agent; `path`; `started_at` and `ended_at`. After `parser_version`: `role`, `seat`, `launching_session_id`, and `role_source`, as [Session tags](#session-tags) describes. Then `effective_role`, `effective_seat`, and `role_class` follow the [role split](#cost-by-role-and-review-seat). |
| `insight.requests` | request | `agent_id`, null for the main conversation; `request_id`; `at`; `model`; `input_tokens`; `output_tokens`; `reasoning_tokens`, null when the Harness did not record them; `cache_read_tokens`; `cache_write_tokens`, with `cache_write_5m_tokens` and `cache_write_1h_tokens`, null when the Harness did not split them; `context_tokens`; `stop_reason`, null for an interrupted response; `skill`; and the locator: `path`, `generation`, `byte_offset`. After `parser_version`: `cost_usd`, `context_window`, `context_fill_percent`, `input_cost_usd`, `output_cost_usd`, `cache_read_cost_usd`, and `cache_write_cost_usd`, described under [Cost](#cost). |
| `insight.request_agents` | request | `agent_id`, null for the main conversation, and `at`: who made each request and when, without its price. Computed when read. |
| `insight.tool_calls` | tool call | `agent_id`; `request_id`, null for a command; `call_id`; `at`; `kind`, `tool` or `command`; `name`; `mcp_server`; `skill`; and the locator: `path`, `generation`, `byte_offset`. After `parser_version`: `skill_inferred`, true for a skill the parser inferred rather than one the Harness recorded. |
| `insight.session_totals` | Session | Totals over the Session's requests, its subagents' included: `requests`, `input_tokens`, `output_tokens`, `reasoning_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cache_write_5m_tokens`, `cache_write_1h_tokens`. A count no request recorded, reasoning or a cache write split, is null; the others are zero for a Session with no requests. After them: `cost_usd`, `priced_cost_usd`, and `unpriced_requests`, described under [Cost](#cost). |
| `insight.session_model_totals` | Session and model | The Session's requests split by `model`: `requests`, `priced_cost_usd` (the sum over the priced requests, null when none is priced), and `unpriced_requests`, over the Session's requests, its subagents' included. Stored like `insight.session_totals`, so a Session with no row yet has none. |
| `insight.session_role_totals` | Session, role class, and seat | `role_class`, either `main`, `review`, or `delegated`. `seat` is null for an unknown review seat and for the other classes. `requests` counts all requests in the group. `cost_usd` is null if any request is unpriced, `priced_cost_usd` is null if none is priced, and `unpriced_requests` counts the unpriced requests. A group needs at least one request to have a row. See [Cost by role and review seat](#cost-by-role-and-review-seat). |
| `insight.session_spans` | Session with a stored stretch | `first_request_at` and `last_request_at`, the earliest start and the latest end of the Session's stretches in `insight.session_stretches`, so its first and last request, its subagents' included. Stored like `insight.session_stretches`, so a Session the refresh has not reached has no row yet. A read with a lower bound on `last_request_at` costs in proportion to the Sessions it returns. |
| `insight.session_bursts` | burst of a Session, or of one of its subagents | `agent_id`, null for a burst of the Session's requests in every conversation, else the subagent whose own requests the burst holds, only for a subagent `insight.subagents` lists, so the bursts alone tell which listed subagents made requests in a period; `started_at` and `ended_at`, its first and last request. A burst joins requests at most 5 minutes apart, so a gap of more than 5 minutes starts the next one, and requests that share a time share a burst. Stored like `insight.session_totals`, so it lags new requests by one refresh. |
| `insight.main_conversation_totals` | Session | The same totals over the main conversation's requests alone. |
| `insight.session_parents` | Session with a `launching_session_id` | `launching_session_id`, the raw id from the Session's tag; `parent_harness`, `parent_system`, `parent_source`, and `parent_session_id`, the key of the Session it resolves to, all null while unresolved; and `parent_state`: `resolved`, `unmatched` (no Session has the id), `ambiguous` (more than one does), or `self` (the id names the Session itself). The id matches a Session with that `session_id` on any Harness, System, or source, or a Codex subagent's `agent_id`, which resolves to the subagent's Session when the Hub holds that Session ([ADR-0025](decisions/0025-session-tags-name-a-started-conversations-role-seat-and-launcher.md)). Computed when read, so a parent that arrives later resolves with no reparse. |
| `insight.parse_status` | Harness, System, and source | `harness`, `system`, `source`, and `parser_version`; `generations` the current version has read; `failed_generations`, those it recorded failed; `unreadable_lines`; `misnamed_files`, files whose path names a Session, agent, or workflow run by no id, which yield nothing. Counts only, never what a line or a failure said. |

Two functions in the `insight` schema read the tree of one Session ([ADR-0025](decisions/0025-session-tags-name-a-started-conversations-role-seat-and-launcher.md)). Each takes the root's key as `root_harness`, `root_system`, `root_source`, and `root_session_id`. A tree is the root and every Session whose parent, as `insight.session_parents` resolves it, is a member, transitively. Each member counts once, so a cycle ends. A Session a delete is deriving again is left out, and a Session it launched reads `unmatched`, so that Session is left out as well. A read is indexed lookups over the tree's members, their Codex subagents, and the Sessions that name one of them as launcher, never a scan of every Session the Hub holds: on 80,000 synthetic Sessions, a 41-member tree with 20 Codex members reads in about 10 milliseconds on a warm connection, and about twice that on a connection's first call. A Session the Hub does not hold has no tree, so both functions return no rows for it.

| Function | Returns | Columns |
| --- | --- | --- |
| `insight.session_tree(root_harness, root_system, root_source, root_session_id)` | one row per member, the root first | The member's key as `harness`, `system`, `source`, and `session_id`; `parent_harness`, `parent_system`, `parent_source`, and `parent_session_id`, the key of the member it was launched by, null for the root; and `depth`, 0 for the root and one more than its parent's for every other member. A Session that launched nothing returns itself alone. |
| `insight.session_tree_total(root_harness, root_system, root_source, root_session_id)` | one row | `sessions`, the members; `missing_sessions`, the members whose totals the refresh has not stored; then the sums of the stored members' `requests`, `input_tokens`, `output_tokens`, `reasoning_tokens` (null when none recorded them), `cache_read_tokens`, and `cache_write_tokens`; and `cost_usd`, `priced_cost_usd`, and `unpriced_requests` as `insight.session_totals` defines them, over the stored members. `cost_usd` is also null when `missing_sessions` is above 0, so an incomplete tree never reads as a total. |

These views set Sessions beside the Harness processes and Vitals of their System. They read the processes and Vitals as the Hub holds them, so they carry no `parser_version`. A process runs at a time when its start is at or before that time and its end, if it has one, at or after it; a missed end counts as its last sighting. A Vitals sample covers the interval from the System's sample before it, exclusive, to its own `t`, inclusive; the oldest sample the Hub keeps covers the 15 seconds before it. Vitals samples and process readings are kept for 14 days ([ADR-0008](decisions/0008-vitals-roll-up-as-they-arrive-serve-prunes.md)), so the Vitals views reach back that far; processes, requests, and links are kept. A query costs in proportion to the time it reads, not to the history held, when it names a `system` and a range of `t`, of `at` for `insight.request_links`, or of `started_at` for `insight.session_stretches`, or when it reads `insight.session_stretches` from a lower bound on `ended_at`, for any System. `insight.vitals_sessions` finds the stretch of each Session at every sample, so it suits one sample or a short range: on a year of synthetic history it reads a sample in a few milliseconds, an hour in about 0.2 seconds, and a day in about 5 seconds. A day-long overlay of Sessions on Vitals reads `insight.session_stretches` for the day instead and sets each stretch beside the samples from its `started_at` to its `ended_at`.

| View | One row per | Columns |
| --- | --- | --- |
| `insight.request_links` | request | The Session's key; `agent_id`; `request_id`; `at`; `model`; `link`, which is `linked`, `ambiguous`, or `unmatched` for the request's stretch, as [the rule](#linking-harness-processes-to-sessions) defines; `process_id` and `pid` of the process the stretch is linked to, null unless linked; `candidates`, how many processes may have run the stretch; `stretch_started_at` and `stretch_ended_at`, its stretch's first and last request. |
| `insight.session_stretches` | stretch | The Session's key; `started_at` and `ended_at`, its first and last request; `requests`; `link`; `process_id` and `pid`, null unless linked; `candidates`. |
| `insight.harness_processes` | Harness process | `system`; `harness`; `process_id`, the Hub's id for the process; `pid`; `started_at`; `ended_at`, null while running, and the last sighting when `end_missed`; `end_missed`; `cwd`, null when unreadable; `peak_rss_bytes`; `last_seen_at`; `may_have_run_until`, the latest the process may have run, null while it may still be running; `repository`, the repository `cwd` belongs to as the Collector reported it, null when it found none. |
| `insight.vitals` | Vitals sample | `system`; `t`; `since`, the start of the interval the sample covers; `cpu_busy_percent`, averaged over that interval; `memory_used_bytes`; `memory_total_bytes`; `load_1`. |
| `insight.vitals_processes` | Vitals sample and Harness process running at its `t` | `system`; `t`; the process's `harness`, `process_id`, `pid`, `cwd`, `process_started_at`, and `repository`; its latest reading in the sample's interval: `read_at`, `cpu_micros`, and `rss_bytes`, null when it has none; `cpu_cores`, its tree's CPU seconds per second since the reading before that one, null without one. A process appears once per sample, so its `cpu_cores` and `rss_bytes` sum safely. |
| `insight.vitals_sessions` | Vitals sample, Harness process running at its `t`, and Session with a stretch linked to that process that holds `t` | `system`; `t`; `harness`, `process_id`, and `pid`; the Session's `source` and `session_id`; `stretch_started_at` and `stretch_ended_at`. A process running two Sessions at once has a row for each. |
| `insight.vitals_requests` | Vitals sample and request answered in its interval | `system`; `t`; the request's `harness`, `source`, `session_id`, `agent_id`, `request_id`, `at`, and `model`; its stretch's `link`, `process_id`, and `pid`. Every request after the oldest kept sample's interval begins and up to the latest sample belongs to exactly one sample. |

A spike in `insight.vitals` reads as the rows of the other Vitals views at the same `system` and `t`: the processes running then with what each used, the Sessions each was running, and the requests answered during the sample's interval. A request carries only the time its response was recorded, so these are the requests answered in the interval, not every request in flight during it; when a request started is not known.

### Cost

Cost is list-price cost (glossary): what a request's tokens would cost at the model's API list prices on the day they were used, an approximation and not what a subscription plan billed. `insight.requests` computes it when read. `insight.session_totals` reads the totals the Hub stores, computed by the same rules, and a price change marks every Session's totals for the next refresh ([ADR-0016](decisions/0016-session-stretches-and-totals-are-stored-and-refreshed.md)). A price fix therefore shows within a few refreshes, with no rebuild.

**The price table** has one entry per model, `valid_from` day (UTC), prompt tier, and source. Each entry gives a price in US dollars per million tokens for each kind of token: `input`, `output`, `cache_read`, `cache_write_5m`, and `cache_write_1h`. It also gives the model's `context_window` in tokens, which Claude Code transcripts do not record. An entry may also carry `promptOver`, a prompt size in tokens, for a model that reprices the whole request above it; see below.

Entries come from three sources ([ADR-0024](decisions/0024-the-hub-fetches-list-prices-daily.md)):

- `bundled`: real list prices for the Anthropic models Claude Code runs and the OpenAI models Codex runs, in `packages/hub/src/prices.ts`, which records each provider's source and when it was read;
- `configured`: the overrides the configuration adds;
- `fetched`: prices the Hub fetches from a public price list.

Bundled and configured entries live in `model_prices`, which `serve` replaces whole when it starts. `model_prices.source` tells a bundled row from a configured one. Fetched entries live in `fetched_model_prices`, with the same columns except `source`, keyed by model, `valid_from`, and tier, and every row there is fetched. Only a fetch writes that table, so a restart, or a Hub rolled back to a release that predates it, never touches them. The migration that adds `fetched_model_prices` marks every Session's totals for recalculation, because it changes which entry applies. It gives the table the same statement-level trigger as `model_prices`, so every later write to it marks the totals too.

#### Which entry applies

An entry is in force for a request when its `valid_from` is on or before the request's time and the request's prompt reaches its tier. Of the entries in force for the request's model, the highest tier the prompt reaches applies. Within that tier, the first source with an entry in force applies, in the order `configured`, `fetched`, `bundled`, and within that source the latest `valid_from`. In each tier, a configured entry therefore wins over fetched and bundled entries of any date, and a fetched entry wins over bundled entries of any date. A change of price is a new entry, so it never reprices a request from an earlier day. A model id is matched without a trailing `-YYYYMMDD`, so `claude-haiku-4-5-20251001` takes `claude-haiku-4-5`'s entry. A request before its model's first entry, or for a model with no entry, is unpriced.

The model name `unknown` is reserved for usage a Harness cannot attribute to a model, as when Codex stores usage it cannot attribute to a turn. A request for it is always unpriced. The price table refuses an entry for `unknown` from any source, and a configured one stops `serve` like any other entry that does not fit.

#### Prompt tiers

Some models reprice the whole request when its prompt is over a size: every kind of token, not only the excess. Claude Haiku 5.5 does so over 100,000 tokens, and gpt-5.4, gpt-5.5, gpt-5.6, and gpt-6.x over 272,000. A tier is an entry with `promptOver`; an entry without it applies to every prompt. A request's prompt is its input, cache read, and cache write tokens together, which is `context_tokens`. A prompt of exactly `promptOver` tokens is in the lower tier, and one token more is in the higher. Tiers are independent: an entry replaces only its own tier, whatever its source, and a model that stops tiering needs a new entry for each tier it had. A model with a tier needs a base entry, or its smaller prompts are unpriced.

#### Configuration overrides

`[prices] overrides` in the Hub's configuration file, `--price-overrides`, or `HEIMDALL_PRICE_OVERRIDES` names a JSON file, `{"prices": [...]}`. Its entries have the table's fields: `model`, `validFrom` (`YYYY-MM-DD`), `input`, `output`, `contextWindow`, and optionally `cacheRead`, `cacheWrite5m`, `cacheWrite1h`, and `promptOver`. A relative path resolves from the working directory the Hub runs in. When the file cannot be read or does not fit, `serve` and `heimdall-hub prices update` stop before they touch the database, with a line that names the file. An override is dated, so it never reprices a request from before its date. It wins over fetched and bundled prices in its tier until it is removed from the file, and an override that names only the base leaves a model's other tiers to the other sources. A change to the file takes effect at the next start of `serve` or the next `heimdall-hub prices update`. An entry omits a cache price the model has none of, and a request with tokens of that kind is unpriced.

#### Fetched prices

`serve` runs a `prices` pass every hour. The pass fetches the price list when the process has had no successful fetch in the last 24 hours, so it fetches as `serve` starts and about once a day after that. `serve` loads the bundled and configured entries before the pass first runs. `heimdall-hub prices update` first loads the bundled and configured entries, as `serve` does when it starts, and then fetches the list.

Both take `[prices] source` in the Hub's configuration, `--price-source`, or `HEIMDALL_PRICE_SOURCE`. The value is an `https://` URL, an `http://` URL for a list served nearby, or `off`, which stops the fetch. A URL with a user name or password is refused, since a fetch sends no credentials. It defaults to LiteLLM's list, `https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json`. A fetch sends no credentials, waits at most 30 seconds, and reads at most 32 MiB of the answer.

The list is a JSON object keyed by model. The Hub reads only the entries whose `litellm_provider` is `anthropic` or `openai` and whose `mode` is `chat` or `responses`. It reads standard prices and ignores batch, flex, and priority prices. It also ignores cache-write TTLs that no Harness reports, such as `_above_12hr`. Each price in the list is per token. The Hub multiplies it by 1,000,000 and rounds it to a millionth of a dollar:

| List field | Entry field |
| --- | --- |
| `input_cost_per_token` | `input` |
| `output_cost_per_token` | `output` |
| `cache_read_input_token_cost` | `cacheRead` |
| `cache_creation_input_token_cost` | `cacheWrite5m` |
| `cache_creation_input_token_cost_above_1hr` | `cacheWrite1h` |
| `max_input_tokens` | `contextWindow`, for a model the table has never priced |

A field with the suffix `_above_<N>k_tokens`, such as `input_cost_per_token_above_272k_tokens`, prices the tier with `promptOver` N × 1,000. That tier's cache prices come from fields with the same suffix, and its 1-hour write from `cache_creation_input_token_cost_above_1hr_above_<N>k_tokens`. A tier without a cache price leaves it absent, so a request in that tier with that kind of token is unpriced.

The Hub skips a model in any of these cases:

- its key holds a `/`;
- it lacks an input price, an output price, or `max_input_tokens`, or names a tier without both an input and an output price;
- its input and output prices are both 0;
- it fails the rules an override entry follows, including the reserved model `unknown`;
- one of its prices, in any tier and of any kind, is over $10,000 per million tokens, as a unit error would be, whether or not the table prices it;
- one of its prices is more than 100 times, or less than a hundredth of, the price for the same tier and kind of token that a request gets today, as a unit error would be. Only two present, nonzero prices are compared this way, and a tier whose entry in force today at exactly that tier is configured is not compared, since it gets nothing.

The Hub warns of a model skipped for either of the last two reasons as a possible unit error.

A key that ends in `-YYYYMMDD` stands for the model without that suffix, unless the list also has the undated key, which always wins over a dated one, whatever the keys' order. Of several dated keys for one model, the latest date is used; two dated keys for one model cannot share a date, since they would be the same key. A key with a dashed date, such as `o3-2025-04-16`, is a model of its own.

#### What a fetch adds

For each model it reads, a fetch first works out the entries it wants. It wants one entry for each tier the list gives. For each tier the table has in force today that the list no longer names, it wants an entry at the list's price for a prompt one token over that tier's threshold. A tier the list dropped then takes the base prices, and a tier whose threshold moved takes the price the list now gives there. It then compares each wanted entry with the entry in force today, the UTC day on the database's clock once the fetch holds the lock, at exactly that tier's threshold, from any source, by the rule above. A tier with no such entry counts as changed, even when a lower tier would price its requests the same. Prices match when input, output, and the three cache prices are equal, and an absent price matches only an absent one. The context window is not compared. Then:

- **A tier with a configured entry in force today** gets nothing.
- **A model with no entry in the table** gets its wanted entries from 2020-01-01, with the list's context window.
- **A tier whose prices match** gets nothing.
- **Any other tier** gets its wanted entry from today.

A new entry for a model the table already prices keeps a context window from the table. It takes the window of the entry in force today for its tier, or else of the model's base entry in force today, or else the list's window. A fetch never changes or deletes an entry from an earlier day. A later fetch on the same day replaces that day's fetched entry for the tier. A model the list drops keeps its entries.

A fetch takes the next number of the database sequence `fetched_price_fetches` before it requests the list, and takes the migrations' lock before it reads the prices in force. It reads them and writes its entries in one transaction, or does nothing. Under the lock, a fetch whose number is lower than that of the last fetch that applied applies nothing, so two overlapping fetches, such as a `serve` pass and `heimdall-hub prices update`, never leave the older list standing over the newer one. The order needs no clock, so a clock that steps does not skip a newer fetch or apply an older one. A fetch that applies records its number, even when it adds no entry. When it adds no entry, it writes no price, so it marks no totals for recalculation.

#### When a fetch fails

A fetch fails, and leaves `fetched_model_prices` unchanged, in any of these cases:

- it gets no answer;
- a redirect leads from HTTPS to an address that is not HTTPS, to one that is neither HTTP nor HTTPS, or to one that carries a user name or password, or to a `Location` that is not a URL, or the redirects go on past 5. Only 301, 302, 303, 307, and 308 redirect; any other status but 200 fails the fetch;
- the answer has a status other than 200;
- the answer is over 32 MiB;
- the answer is not a JSON object;
- no model in the list fits.

A skipped model does not fail it. In `serve`, a failed fetch is a failed run of the `prices` pass: it logs a warning, `serve` keeps running, and the next run comes an hour later. `serve` logs an info line for each model a fetch adds entries for, naming the date the entries start from. It logs a warning for each model skipped as a possible unit error.

#### The command's output

`heimdall-hub prices update` applies pending migrations like every command. It prints the same line for each model it adds entries for, or `Prices are up to date.` when there are none, as when its fetch started before the last applied one and applies nothing. It then prints a count of skipped models and exits 0. When the source is `off`, it loads the bundled and configured entries, says that fetching is off, and exits 0. When the fetch fails, it prints why and exits 1, and the bundled and configured entries it loaded first stay loaded.

**What each token kind costs.**

- Input, output, and cache read tokens cost their own price. Reasoning tokens are within output tokens and cost the output price once.
- A cache write costs `cache_write_5m` at the 5-minute TTL and `cache_write_1h` at the 1-hour TTL. A write the Harness did not split into the two costs the 5-minute price, the TTL Claude Code writes by default, and a 1-hour count above the write total leaves no negative 5-minute remainder. Anthropic prices them at 1.25 and 2 times input. OpenAI states one write price, for gpt-5.6 and later, and no TTL; it is the `cache_write_5m` price, as for an unsplit write, and a 1-hour write on such a model is unpriced.
- A cached input token, which OpenAI prices apart from input and Codex reports within its input count, costs `cache_read`. Cost reads `input_tokens` as excluding cached input, as Claude Code's counts do, so a Harness whose input count includes cached input, as Codex's does, stores the uncached part in `input_tokens` and the cached part in `cache_read_tokens`; otherwise a token would be priced twice, and `context_tokens` would count it twice.

**The columns.**

- `insight.requests` ends with `cost_usd`, `context_window`, `context_fill_percent`, and the cost by kind of token. `cost_usd` is null, never 0, when no entry applies to the request, and when the applying entry has no price for a kind of token the request used, such as a cache write on a model with no write price. `context_window` is the applying entry's window in tokens, null only when no entry applies and the Harness recorded none, so a request can have a window and no cost. A window the Harness recorded on the request, as Codex does, takes precedence over the entry's, so a request whose model has no entry can still have a window. `context_fill_percent` is `context_tokens` as a percentage of `context_window`, null when `context_window` is.
- `input_cost_usd`, `output_cost_usd`, `cache_read_cost_usd`, and `cache_write_cost_usd` split `cost_usd` by kind of token. A cache write is the 5-minute write plus the 1-hour write. Each is null when no entry applies to the request, and when the entry has no price for the kind of token it covers and the request used it. When `cost_usd` is not null none is, and the four sum to it.
- `insight.session_totals` and `insight.main_conversation_totals` end with `cost_usd`, `priced_cost_usd`, and `unpriced_requests`. `unpriced_requests` counts the Session's unpriced requests. `cost_usd` is the sum of the requests' costs, and is null when any request is unpriced, so a partial sum is never read as the total; a Session with no requests costs 0. `priced_cost_usd` is the sum over the priced requests alone, a lower bound when some are not, and null when none is priced.

#### Cost by role and review seat

`insight.sessions` and `insight.subagents` compute a conversation's `effective_role` and `effective_seat` when read. A conversation with a role uses its own role and seat. A subagent with no role of its own takes the first role and its seat as it follows its parents within the Session. A parent comes from the subagent's own parent id or, when absent, from the tool call that spawned it. The Hub stores a copy of that call's conversation on the subagent's row, and keeps it as either row is written, changed, or deleted. So that two writers never miss each other's rows, every transaction that writes subagents or tool calls takes one lock first: projection writes, Codex links, version cleanup, transcript deletes, and purges run one at a time. A missing parent or one already visited sends the walk straight to the Session's main conversation. If the main conversation has no role either, the effective role is null. Only a review role can carry an effective seat. The seat is null when the conversation that supplied the review role had no seat, as with a role from T3 Code's preamble.

`insight.subagents` finds every effective role of a Session in one pass down from the subagents that have a role of their own, so a read costs in proportion to the subagents it reads, however deeply they nest. A query that names a Session's `harness`, `system`, `source`, and `session_id` reads only that Session's subagents; a filter on `agent_id` alone still reads every Session's. On 100,000 synthetic subagents in 10,000 Sessions, reading them all takes about half a second, and reading one Session's takes a few milliseconds, a chain 600 deep included.

`role_class` places each conversation's requests in one of three groups.

- `main` is the Session's main conversation when it has no role.
- `review` is any conversation with the effective role `review`. Each review seat gets a separate group, including the null seat for reviews with an unknown seat.
- `delegated` covers all remaining conversations, including a subagent with no effective role.

`insight.session_role_totals` reads the stored split over each Session's requests, including its subagents' requests. A request with a subagent id whose row is missing takes the main conversation's role and seat and still counts as a subagent request. The Hub replaces the split when it refreshes the Session totals. Changes to subagent rows or to tool calls that supply a parent mark those totals stale. [ADR-0025](decisions/0025-session-tags-name-a-started-conversations-role-seat-and-launcher.md)

## Purging a retired System

`heimdall-hub purge system <system>` deletes everything the Hub holds for a System that is no longer paired:

- its row, with its Last seen and Collector details
- its Vitals samples and rollups, and its disk rollups
- its Conditions, with their transitions, their deliveries, and its stored limits. `serve` stores the limits again when it starts, if `hub.toml` still names the System.
- its load and hot-process evaluations
- its mirrored records, runs, checks, and Service stops, and its job run history
- its Harness installs and Harness processes
- its update and reboot observations, and its transcript spool status

The purge runs in one transaction, so a purge that fails deletes nothing. It refuses a System that is paired or that holds a pending Pairing code, and `heimdall-hub unpair` clears both. It exits 1 when the Hub holds nothing for the name, so a mistyped name purges nothing. Once purged, the System leaves the dashboard, its unpaired view included, and the records read.

The System's transcripts stay, with the [Session insight](#session-insight) derived from them, so its Sessions and their cost still count. When the Hub next refreshes the stored stretches, none links to a purged Harness process. `--transcripts` deletes the transcripts and their Session insight too. Unlike `heimdall-hub transcripts delete`, it deletes each generation's row, so the Hub keeps no record of their paths. After a purge that kept them, `purge system --transcripts` deletes them; without `--transcripts`, it exits 1 and says to add it. A System paired again under a purged name starts with no history, and the transcripts kept under that name are its own again. Like `serve`, the command first applies any pending database migrations.

## Purging a forgotten Service

`heimdall-hub purge service <system> <service>` deletes the Service stops and the [Service down](#service-down) and [Service restarted](#service-stops) Conditions the Hub holds for a Service on one System, with their transitions and their deliveries, so the Service leaves the System's history, Activity, and its Condition pages. It works whether the System is paired or not, and leaves every other Condition alone, including one of another kind whose subject has the same name.

The provisioner forgets the Service first, with `heimdall-collector forget service <service>` on the System. A stop under way when the Service is forgotten ends at the Collector's next Service check and is sent in its next Report, so the purge follows that Report. A purge before that Report is followed by that stop and a new Service restarted note, which purging again removes. The purge refuses while the Hub's copy of the System's records still holds a `service` record of that name, and exits 1. An unreadable `service` record does not hold it back, although it holds back clearing Service down. Open Service down and Service restarted Conditions are deleted too, and no recovered message follows. The purge runs in one transaction, in order with the System's Reports, and waits out an [alert delivery](#alert-delivery) pass in progress, as a silence does. Stops alone or a Service restarted note alone count as something held. It exits 1 when the Hub holds nothing for the Service on that System, so a mistyped name purges nothing. Like `serve`, the command first applies any pending database migrations.

## Trust

Collectors send Reports with their System's token, but the dashboard, its records read included, has no authentication; it relies on a tailnet only its operator can reach. Its [MCP server](#mcp-server) is one of those reads, with the same trust. Its database holds every transcript, including anything an agent read. Authentication, and handling of secrets in transcripts, come before Heimdall is used anywhere else.

The Hub's database has two readers. The Hub's own role reads everything, transcripts included, and [ADR-0009](decisions/0009-collectors-pair-with-the-hub.md) treats that access as trusted. The insight reader is narrower: a role the provisioner creates and names in the Hub's configuration, which reads the [`insight` views](#the-insight-views) and nothing else ([ADR-0014](decisions/0014-session-insight-is-a-rebuildable-projection-read-through-insight-views.md)). It cannot read the tables beneath them, so no transcript, token, or Pairing code, and Vitals and Harness processes only as the views show them, and it cannot write to any table or view. Each view is a security barrier, so the reader's own filters run only on the rows a view shows: no error or function a filter raises can show a row a view hides, such as a Session a delete is deriving again or a deleted generation's path. A view a migration creates or replaces says `WITH (security_barrier = true)` each time, since CREATE OR REPLACE VIEW resets it, and a test fails for any `insight` view without it. A view calls only functions that read no table: a security-invoker function that reads a table beneath the views would deny the reader. The views carry facts and locators, not transcript content. A few columns are text as the Harness or the Collector wrote it rather than an id: the working directories, repository, and branches in `insight.sessions`, a Harness process's working directory and repository in `insight.harness_processes` and `insight.vitals_processes`, and the paths of transcript files. Raw transcript lines reach a reader only through [`heimdall-hub transcripts show`](#upload-protocol), on the Hub's System. [Querying the insight views](insight-reader.md) describes the role, its configuration, and example queries.

Within the database, the insight reader keeps what PostgreSQL lets every role do, less what the Hub's role can take away. When the Hub's role owns its database, `serve` revokes the right to create temporary tables from every role but the owner. The insight reader needs PostgreSQL 15 or later, where no role but the database's owner can create objects in the `public` schema by default. What only a superuser can change remains: any role can call PostgreSQL's large object functions, such as `lo_create`, which store data that persists, unless the provisioner revokes them; any role can take advisory locks, including the one the Hub's migrations take, which holds a starting Hub back while it is held; and any role can run queries as long and as heavy as the server allows. [ADR-0009](decisions/0009-collectors-pair-with-the-hub.md) treats database access as trusted, and the insight reader is trusted the same way not to abuse those rights; it is never trusted with what the views leave out.
