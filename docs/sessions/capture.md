---
description: Select transcript sources for Claude Code, Codex, and Antigravity CLI. Check capture, diagnose a backlog, and stop reading a source.
---

# Archive Session transcripts

Configure capture on each [paired System](../collectors/pair.md) that runs a Harness. Use the account that runs the Collector. These steps assume the Collector runs as a [Service](../reference/services.md).

## Choose a source

**Review the files before you enable a source.** The Collector uploads existing and new content, including prompts, responses, recorded reasoning, and tool output. These files can contain secrets. Protect the Hub database, its backups, and the Collector’s state directory. Keep the dashboard on a [private network](../hosting/README.md).

Each source points to a Harness directory. The Collector reads the relevant files below that directory.

| `harness` value | Default directory | Files the Collector reads |
| --- | --- | --- |
| `claude-code` | `~/.claude` | Regular files under `projects/`, including subagent files and saved tool results |
| `codex` | `~/.codex` | Regular files under `sessions/` |
| `antigravity` | `~/.gemini/antigravity-cli` | Only the full conversation logs under `brain/` |

An Agent Client Protocol (ACP) host can run Antigravity CLI with a separate profile. Find the directory **containing** that profile’s `brain/`. Check where any symbolic link at the root of the tree points. The Collector skips symbolic links inside the tree.

For example, if the full log is here, set `dir` to `~/.antigravity-work`.

```text
~/.antigravity-work/
└── brain/
    └── <conversation UUID>/
        └── .system_generated/
            └── logs/
                └── transcript_full.jsonl
```

The shorter `transcript.jsonl` can truncate content. The Collector skips it.

## Enable capture

1. Open `~/.config/heimdall/collector.toml` on the monitored System.
2. Add one table for each source you chose. To capture only Codex from its default directory, append this table.

   ```toml
   [[sessions.sources]]
   harness = "codex"
   ```

   To add a separate Antigravity CLI profile, append another table. Replace the example directory with your profile directory.

   ```toml
   [[sessions.sources]]
   harness = "antigravity"
   dir = "~/.antigravity-work"
   name = "antigravity-work"
   ```

   The name defaults to the Harness name. If you add a second profile, give the source a distinct name. Use lowercase letters, digits, and internal hyphens. Use an absolute path or a path that starts with `~/`.

3. Restart the Collector Service.

   ```sh
   heimdall-collector service restart
   ```

4. In `~/.local/state/heimdall/collector.log`, find the latest `Capturing transcripts from` line. Check the names and resolved directories.
5. In the dashboard, open **Agents**. Select a period that includes a known Session from the source. Check that the Session appears after the upload and parse passes.

The startup message confirms the configuration. A missing directory still appears in that message. The Collector skips the directory until it exists. An unknown Harness, duplicate name, or duplicate directory prevents startup. Two paths that resolve to the same directory also count as duplicates.

## Check the upload backlog

On the monitored System, run the status command.

```sh
heimdall-collector service status
```

**Example output excerpt**

```text
  spool    2.0 KiB waiting, oldest spooled 3 h ago
```

| What you see | What to check next |
| --- | --- |
| The oldest content gets older | Check the Collector log for `Uploading transcripts failed`. Verify the connection to the Hub and the free disk space on the System. |
| `spool    empty` but no Sessions | Check that the Harness wrote files in the selected tree. Confirm that the Collector account can read them. Check for recent Vitals from the same System. The Hub learns which Harness to use from Reports. |
| The upload finished but the Session is still missing | Open **Hub status** in the dashboard. Check **Session insight** for a parser backlog, a rebuild, or failed generations. |

An empty spool means no content is waiting for acknowledgment. It does not prove that the Collector found the intended files. The Collector waits for two scans with no changes before sending a final line without a newline. It also waits for non-JSONL files to stop changing.

The spool has no size limit. The Collector warns when its oldest pending content has waited more than a day. For a remote view, open **Hub status** and find **Systems and Collectors**. Its backlog reflects the last Report the Hub received.

## Stop reading a source

**Pending uploads continue after you remove a source.** The Hub keeps transcripts it already holds until you [delete them explicitly](archive.md#preview-a-deletion).

1. In `collector.toml`, remove the source’s entire `[[sessions.sources]]` table, including its settings. To stop all capture, remove every source table.
2. Run `heimdall-collector service restart`.
3. Check the latest startup messages in the Collector log. The removed name should be absent. With no sources, the message starts with `Transcript capture is off`.

If you enable the source again, the Collector can read history that accumulated while capture was off.

[Sessions and transcripts](README.md) · [Upload protocol](../reference/http.md#transcript-uploads)
