---
description: Choose what to archive, understand Session insight, and follow the link between a System’s load and agent work.
---

# Sessions and transcripts

A Session includes a Harness conversation and its subagents. Heimdall can show which Sessions ran during a spike in CPU use and estimate their cost at model list prices.

**Transcript capture is off by default.** You can monitor a System’s Vitals without archiving any prompts. When you enable capture, the Collector uploads existing history as well as new content. [Review what leaves the System](capture.md#choose-a-source) before you turn it on.

## Choose a task

- [Start or stop capture and check uploads](capture.md)
- [Read an archived transcript or preview a deletion](archive.md)
- [Trace a list-price estimate to a project, model, or Session](../dashboard/session-costs.md)
- [Label delegated work and trace review costs](roles.md)
- [Correct a missing or inaccurate model price](prices.md)
- [Query Session insight with SQL](../insight-reader.md)

## Why a running Harness can have no Session yet

The Collector observes processes and reads transcripts independently. The Hub combines the two when it can identify a match.

| Evidence | What you can learn |
| --- | --- |
| Harness process | When Claude Code or Codex ran, its working directory, and the CPU and memory used by the process and its descendants. |
| Transcript | Which requests the Harness made, which tools it called, and how many tokens it reported. Capture also supports Antigravity CLI. |

One Harness process can run several Sessions. A short Session can finish between process samples. The Hub leaves an uncertain match unlinked. Overlapping times alone do not tell you which Session caused a spike.

## How a Session reaches the dashboard

The Collector sends transcript content separately from Reports. Reports identify the sources and their Harnesses. The Hub needs both the transcript and the correct parser to derive Session insight.

```mermaid
flowchart TD
    F[Harness files] -->|Collector scans| S[Local spool]
    S -->|Collector uploads| A[Hub archive]
    A -->|Hub parses| I[Session insight]
    I -->|Dashboard reads| D[Agents page]
```

The Collector scans about once a minute. The Hub normally parses new uploads within another 15 seconds. The first upload of a large history can take longer. A parser rebuild or a backlog can also delay results.

If Vitals are current but a Session is missing, [check capture and parsing](capture.md#check-the-upload-backlog). For the matching rules, see [how the Hub links processes to Sessions](../insight-reader.md#find-sessions-during-a-cpu-spike).

[Dashboard guide](../dashboard/README.md) · [User guide](../README.md)
