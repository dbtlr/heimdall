---
description: Read a transcript by Session or request, preview the effect of retention filters, and understand which data survives deletion.
---

# Manage archived transcripts

Run these commands on the Hub’s System with the account that has access to the Hub database. The Hub keeps transcripts until you delete them, even if the Harness removes its local copy.

## Read a Session

**The output can contain private content.** Use a private terminal. A pipe or redirected file receives the raw stored bytes, including control characters.

1. Find the System, source name, and Session ID in the [Session insight views](../insight-reader.md). For a named profile, use the configured name of the source.
2. Substitute those values in this example.

   ```sh
   heimdall-hub transcripts show \
       --system laptop-1 --source codex \
       --session 12345678-1234-4234-8234-123456789abc
   ```

3. Check for the lines of the main conversation. To read a subagent instead, add `--agent` with its `agent_id` from `insight.subagents`.

If the command reports no match, check the System and source as well as the ID. To read one request or a single transcript line, see [how to read raw lines by locator](../insight-reader.md#from-a-locator-to-the-raw-lines).

## Preview a deletion

The Hub tracks a file’s continuous content as a **generation**. A replacement file or a file that shrinks can start a new generation. Deletion removes whole generations.

**Deleting all generations at a path prevents future uploads to that path for the same System and source.** A resumed conversation that still writes to that file can no longer extend the archive. Deletion also removes the Session insight that depended on the deleted content. Other generations can still supply the same facts.

1. Choose the System and source. A source name alone can match several Systems.
2. Choose a cutoff date. `--before` uses the last upload to each generation, measured against midnight UTC at the start of the date. A file that started earlier but received a later upload stays.
3. Preview the effect. This example selects Codex generations on `laptop-1` whose last upload was before 1 October 2026.

   ```sh
   heimdall-hub transcripts delete --dry-run \
       --system laptop-1 --source codex --before 2026-10-01
   ```

   **Example output**

   ```text
   Would delete 2 generations of transcripts, 1,024 gzipped bytes.
   ```

4. Check the filters and counts. If you intend to delete the matching generations permanently, repeat the command without `--dry-run`. The Hub evaluates the filters again when the command runs.
5. Check the count in the `Deleted` message.

Deleting transcripts leaves the original Harness files, existing backups, and [aggregate Hub scale history](../dashboard/check-the-hub.md#check-capacity-in-doctor) intact. To stop future collection from other paths, [remove the source](capture.md#stop-reading-a-source).

[Retiring a System](../hosting/maintenance.md#retire-a-system) follows different rules. By default, a [System purge](../dashboard/purge-a-system.md) preserves its transcripts, and their Sessions keep their cost and their project. Deleting the transcripts too, then or later, removes the path history with them.

[Sessions and transcripts](README.md) · [Read raw lines by locator](../insight-reader.md#from-a-locator-to-the-raw-lines)
