---
description: "Delete a retired System's monitoring history from an approved browser, decide separately about its transcripts, and know what a reused System name takes over."
---

# Purge a retired System

You can delete what the Hub keeps of a System you no longer use. The Hub counts what goes and what stays, and the page asks once.

**A purge permanently deletes history.** [Back up the database](../hosting/maintenance.md) first if you may need any of it.

## Before you start

- [Approve this browser](../hosting/approve-devices.md). A browser that is not approved shows what is left of the System and offers no control.
- [Unpair the System](../hosting/maintenance.md#retire-a-system). The Hub refuses to purge a paired System, or one with a waiting Pairing code.
- Decide what to keep.

| You purge | It deletes | It keeps |
| --- | --- | --- |
| The monitoring history | Vitals, Conditions and their alert deliveries, job runs, Service stops, installed Service versions, records, available updates, reboot readings, Harness installs and processes, and the Condition limits that the System has for itself, with any [lock](../architecture.md#what-a-provisioner-can-set) on them | Its transcripts. Its Sessions keep their cost and their project on **Agents**. |
| The transcripts too | Also the transcripts and every Session derived from them. Their cost leaves **Agents** and project totals. | Nothing of the System |

[Hub capacity history](check-the-hub.md#check-capacity-in-doctor) and the [record of the purge](../reference/http.md#change-records) stay either way. If you only want the System out of the overview, unpairing already does that.

## Delete the monitoring history

1. Open **More**, then **Collectors**. Under **Unpaired, history kept**, select the System.
2. Select **Purge build-2…**, with your System’s name.
3. Read the list. Each row ends in **Deleted** or **Kept**. To delete the transcripts now as well, select **Delete its transcripts too**, and their rows change to **Deleted**. There is no such choice for a System without transcripts. If you deleted them earlier, their [paths](../sessions/archive.md) go with the monitoring history.
4. Select **Purge build-2**, or **Purge with transcripts** if you chose them. To keep everything, select **Cancel**.

The page says **Purging build-2…** until the Hub is done. A large System can take a few minutes. You can close the page. The purge goes on, and any browser that opens the System sees how it stands.

A notice says **build-2 is purged.** when it ends while the page is open. If you kept its transcripts, the System moves to **Purged, transcripts kept**.

## Delete the transcripts later

1. On **Collectors**, under **Purged, transcripts kept**, select the System. A System that an earlier release purged is there too. If no record says when, the page says **Not recorded**.
2. Select **Delete its transcripts…** and read what is deleted.
3. Select **Delete build-2’s transcripts**.

## If the System is not purged

The Hub deletes everything you confirmed, or nothing.

| The dashboard says | What to do |
| --- | --- |
| Somebody issued a Pairing code | Select **Withdraw it** and [withdraw the code](../collectors/pair.md#withdraw-a-code), then purge. An expired code does not matter. |
| The System is paired again | Check who paired it. Unpair it before you purge. |
| It holds something that was not there when you reviewed it | An upload arrived, or somebody changed a limit of its own. The list is new. Check it, then confirm again. |
| The Hub is purging another System | It runs one purge at a time. Try again when that one has finished. |
| The purge stopped before it finished | The Hub or its database stopped. Nothing was deleted. Purge again. |
| The purge failed | Nothing was deleted. For a purge from a browser, the [Hub’s log](../reference/services.md) says why. For one from the local CLI, the command does. |

## Before you reuse the name

The Hub knows a System by its name alone.

- **If you kept the transcripts,** the next System paired under that name takes over their Sessions. They count as its work. To avoid that, choose another name or delete the transcripts first.
- **If you deleted the transcripts,** the Hub also forgot which files it had. A Collector paired under that name uploads any that are still on its System.
- **Limits do not come back.** A System paired under the name starts with the fleet defaults, unless your provisioner’s configuration document still names it.

[Purge on the Hub’s System](../hosting/maintenance.md#delete-a-retired-systems-history) · [Let an agent purge](../integrations/agents.md#purge-a-retired-system) · [Exact rules](../reference/http.md#system-purge-endpoints) · [Use the dashboard](README.md)
