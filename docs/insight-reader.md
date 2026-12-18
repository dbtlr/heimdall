---
description: "Set up a PostgreSQL role for Session insight, run example queries, and use a locator to find the corresponding transcript lines."
---

# Querying the insight views

Use the `insight` schema to query Session activity, token counts, and Vitals without granting access to transcript content. For aggregate information about the Hub itself, use the dashboard’s [Statistics API](integrations/records.md#check-hub-capacity).

If you already have access, go to the [example queries](#example-queries).

## Set up the reader

Use PostgreSQL 15 or later. In new databases on these versions, only the database owner can create objects in the `public` schema by default.

Give this role only to a trusted reader. The views can expose file paths and repository names. Review [what the reader can still do](#what-the-reader-can-still-do) before you grant access.

1. On the database server, have the provisioner create a dedicated login role such as `heimdall_insight`. Allow the role to connect to the Hub’s database. The provisioner manages the password. The Hub refuses its own role, superusers, members of the Hub’s role, and members of `pg_read_all_data`.

   Use lowercase letters, digits, or underscores. The name must start with a letter or underscore and fit in 63 characters. Avoid `public`, `none`, and names that start with `pg_`.

2. On the Hub’s System, set `insight_reader` in the existing `[database]` table of `~/.config/heimdall/hub.toml`. Keep your current database URL.

   ```toml
   [database]
   url = "postgres://heimdall@db.example:5432/heimdall"
   insight_reader = "heimdall_insight"
   ```

   You can also set the role name with `--insight-reader` or `HEIMDALL_INSIGHT_READER`.

3. Restart the Hub. If you installed the Hub as a Service, run the following command.

   ```sh
   heimdall-hub service restart
   ```

4. Check the Hub log for this message.

   ```text
   Granted heimdall_insight read access to the insight views.
   ```

5. Connect to the Hub’s database as `heimdall_insight`. Run this query to verify the role and access.

   ```sql
   SELECT current_user, session_id
   FROM insight.sessions
   LIMIT 1;
   ```

   A row confirms that you can read a Session. An empty result also confirms access. To populate the views, [enable transcript capture](sessions/capture.md) on a Collector.

## What serve grants

After applying migrations, `heimdall-hub serve` grants the configured role the following privileges.

| Privilege | Scope |
| --- | --- |
| `USAGE` | The `insight` schema |
| `SELECT` | Existing views in the schema and future views that the Hub’s role creates there |
| `EXECUTE` | The functions `insight.session_tree` and `insight.session_tree_total` |

The views use the owner’s rights. The Hub grants no access to the underlying tables, transcripts, tokens, or Pairing codes. The grant gives no permission to write to Heimdall tables or views.

The Hub repeats the grant at startup. Default privileges cover views that a migration drops and recreates.

Each view must keep `WITH (security_barrier = true)` when a migration replaces it. Any function that runs with the reader’s rights must work without reading underlying tables. See [the trust model](architecture.md#what-stays-private).

| If the log shows… | What happens next |
| --- | --- |
| The role does not exist | The Hub warns once and retries every minute. Create the role on the correct PostgreSQL server. |
| The role already has broad access | The Hub refuses the grant and stops retrying. Choose a separate role and restart the Hub. |
| A grant failed, for example because a backup holds a lock | The Hub warns and retries every minute. |
| No grant message | Check which configuration file the Hub loaded. Without a configured reader, the Hub skips the grant. |

**Removing the setting leaves existing grants in place.** To retire a reader, remove the setting and restart the Hub. Have the database administrator revoke the role’s privileges and default grants. Before dropping the role, check its ownership and dependencies in every database.

## What the reader can still do

The grant limits access to Heimdall data. PostgreSQL also assigns rights independently of the Hub.

| Capability | Effect |
| --- | --- |
| Temporary tables | When the Hub’s role owns the database and a reader is configured, the Hub revokes `TEMPORARY` from `PUBLIC`. Otherwise, check the database grants. |
| Large objects | By default, functions such as `lo_create`, `lo_creat`, and `lo_from_bytea` can store persistent data. A database administrator can restrict them. |
| Advisory locks | A reader can hold a lock that delays a migration. |
| Long queries | The provisioner can set a `statement_timeout` for the reader. |

## What the views hold

In `psql`, run `\dv insight.*` to list the views in your installed version. Use `\d+ insight.requests` to inspect a view’s columns and types, or `\df insight.*` for function arguments and results.

| Question | Views or functions in `insight` |
| --- | --- |
| Which Sessions ran? | `sessions`, `subagents`, `session_spans`, `session_bursts` |
| What did they do? | `requests`, `request_agents`, `tool_calls` |
| What did they cost at list prices? | `session_totals`, `session_model_totals`, `session_role_totals`, `main_conversation_totals` |
| Who launched the work? | `conversation_roles`, `session_parents`, `session_tree()`, `session_tree_total()` |
| Which processes ran during a spike? | `request_links`, `session_stretches`, `harness_processes`, `vitals`, `vitals_processes`, `vitals_sessions`, `vitals_requests` |
| Did the Hub parse the transcripts? | `parse_status` |

The Hub refreshes stored totals, spans, bursts, and stretches in batches. Tree totals also use stored values. A new Session can appear before its totals do. Allow time for the next refresh, especially during a backlog.

The views expose facts and locators. They omit prompts, responses, reasoning, tool inputs, and tool outputs. [Session tags](sessions/roles.md#tag-syntax) can supply a role, review seat, and launching Session ID. Working directories, repositories, branch names, and transcript paths can contain personal information.

## Example queries

Use the full Session key when selecting or joining one Session. The key consists of `harness`, `system`, `source`, and `session_id`. Replace the example values with those from your own rows.

### Count Sessions by start date

This query groups Sessions that started in the last 30 days. The input and output token counts include subagents and cover the entire Session. The `awaiting_totals` column counts Sessions whose totals are missing.

```sql
SELECT date_trunc('day', s.started_at) AS day,
       count(*) AS sessions,
       count(*) FILTER (WHERE t.session_id IS NULL) AS awaiting_totals,
       sum(t.input_tokens + t.output_tokens) AS tokens
FROM insight.sessions s
LEFT JOIN insight.session_totals t USING (harness, system, source, session_id)
WHERE s.started_at > now() - interval '30 days'
GROUP BY day
ORDER BY day;
```

### Compare output tokens by hour and model

This query counts requests during the last week, regardless of when each Session started.

```sql
SELECT date_trunc('hour', at) AS hour, model, sum(output_tokens) AS output_tokens
FROM insight.requests
WHERE at > now() - interval '7 days'
GROUP BY hour, model
ORDER BY hour, model;
```

### Count tool calls in one Session

```sql
SELECT name, mcp_server, count(*) AS calls
FROM insight.tool_calls
WHERE harness = 'claude-code' AND system = 'laptop-1'
  AND source = 'claude-code' AND session_id = '0b1c2d3e-0000-4000-8000-000000000001'
GROUP BY name, mcp_server
ORDER BY calls DESC;
```

### Find Sessions during a CPU spike

Use a sample’s exact timestamp for this query. For a day or more, query `insight.session_stretches` by `started_at`. A process link identifies the only observed Harness process that could have run that stretch of the Session. A short process can escape sampling. Overlap alone cannot establish what caused the spike.

```sql
SELECT pid, harness, source, session_id, stretch_started_at, stretch_ended_at
FROM insight.vitals_sessions
WHERE system = 'laptop-1' AND t = '2026-10-01 12:00:15+00'
ORDER BY pid, session_id;
```

### List a Session’s subagents

```sql
SELECT agent_id, parent_agent_id, agent_type, depth, started_at, ended_at
FROM insight.subagents
WHERE harness = 'claude-code' AND system = 'laptop-1'
  AND source = 'claude-code' AND session_id = '0b1c2d3e-0000-4000-8000-000000000001'
ORDER BY started_at;
```

## From a locator to the raw lines

The insight reader can find the location of a request or tool call. For example, use the request ID to find its source, path, generation, and byte offset.

```sql
SELECT system, source, path, generation, byte_offset
FROM insight.requests
WHERE request_id = 'msg_01AbCdEf';
```

**Raw transcript lines can contain private content.** Only an operator with the Hub’s access should read them. On the Hub’s System, substitute the returned System and source in the command.

```sh
heimdall-hub transcripts show --system laptop-1 --source claude-code --request msg_01AbCdEf
```

A Claude Code request can occupy several lines. The locator identifies the line that supplied the usage data. To print only that line, use the returned path, generation, and offset.

```sh
heimdall-hub transcripts show --system laptop-1 --source claude-code \
	--path 'projects/-home-someone-work-my-project/0b1c2d3e-0000-4000-8000-000000000001.jsonl' \
	--generation 42 --offset 1234
```

To read the main conversation, use `--session <id>` instead of `--request`. To select a subagent, add `--agent <id>`. Run `heimdall-hub transcripts show --help` to list the options.

[Session guide](sessions/README.md) · [Integrations](integrations/README.md) · [User guide](README.md)
