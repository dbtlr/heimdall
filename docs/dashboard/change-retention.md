---
description: "Choose how long the Hub keeps raw Vitals and five-minute rollups, see what a shorter window would delete before you confirm it, and undo it in time."
---

# Change how long history is kept

The Hub keeps raw Vitals for 14 days and the five-minute rollups made from them for 365 days. You can keep either for longer, for example to open single samples from last month, or for less time to save space. The running Hub uses the new window without a restart.

## Before you start

- [Approve this browser](../hosting/approve-devices.md). A browser that is not approved shows the windows and offers no control.
- Decide which history you need.

| Window | You lose it when it ends | Range |
| --- | --- | --- |
| **Raw Vitals** | Single samples, with their top processes and memory holders. Charts keep five-minute averages. | 2 to 90 days |
| **Five-minute rollups** | The charts of that time, and the graphs of past Conditions | 90 to 3,650 days |

**A shorter window deletes history, and nothing brings it back.** Conditions, Sessions, transcripts, job runs, and Service stops stay.

## Keep history for longer

1. Open **More**, then **Hub settings**, then **Retention and storage**.
2. Select **Raw Vitals** or **Five-minute rollups**, then **Change**. An editor opens over the page.
3. Type the number of days. The empty bars are days that the Hub no longer holds. The text says when the window is full and about how much more space it takes by then.
4. Select **Keep 30 days**, or the number you typed.

The editor closes, and a notice says how long the history is now kept. What was pruned earlier does not come back, so the window fills one day at a time.

## Keep history for less time

1. Open the window and select **Change**, as above.
2. Type the number of days. The hatched bars would go. The lists below count what would be deleted and what stays.
3. Select **Keep 7 days…**. The Hub counts again, and a question opens over the editor.
4. Check the date in the question, then select **Delete and keep 7 days**. To keep everything, select **Cancel**, which returns you to the editor.

The change deletes nothing by itself. The Hub prunes about once an hour. A notice says when, and stays until you dismiss it. **To undo the change, set the longer window again before then.**

A Session can lose the link to the process that ran it, even a recent one if older Vitals told two processes apart. The list says how many do. They keep their requests, costs, and project.

## If the change is refused

| The editor says | What to do |
| --- | --- |
| The window is too short for a limit | The Hub judges that Condition from raw Vitals, which must stay at least one day longer. Keep the number of days it names, or [shorten the limit’s window](change-a-limit.md) first. |
| Somebody changed the window after you read it | An open question closes, and the editor stays. Your number is still in the field, and the counts are new. Check them, then confirm again. |
| The counts were more than 10 minutes old | The editor asks for new ones. Check them, then confirm again. |
| **Managed by** a name | A provisioner has locked the window. Change it in that provisioner’s [configuration document](../integrations/provision.md#manage-retention), or select **Release** under **Managed settings**. |

## Change it on the Hub’s System

Run these commands as the account that runs the Hub. They work while the Hub is stopped.

```sh
heimdall-hub settings set retention.rawVitalsDays 30
```

**Expected output**, where the version varies

```text
Stored version 2 of the retention windows. A running Hub uses it within seconds.
```

A shorter window shows what goes and asks before it stores anything. In a script, add `--yes`.

```sh
heimdall-hub settings set retention.rawVitalsDays 7
```

To go back to the default, use `--clear` instead of a number. If the default is shorter than what is stored, the command asks too.

[Fixed windows and exact rules](../reference/configuration.md#retention-windows) · [Give an agent this change](../integrations/agents.md#change-retention) · [Use the dashboard](README.md)
