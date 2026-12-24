import type { SQL } from 'bun';

import { cancelOnStop } from './migration-stop.ts';
import type { Backend, MigrationStop } from './migration-stop.ts';

// One schema change. Versions strictly increase, and an applied migration is
// never edited: a later change is a new migration. `serve` runs migrations
// under a 30-second statement timeout; a longer one raises it with SET LOCAL.
export type Migration = { sql: string; version: number };

export const MIGRATIONS: readonly Migration[] = [
  {
    // Each System the Hub has heard from, and the time it last did (glossary: Last
    // seen). Migration 10 also lets a paired System it never heard from have a row.
    // Samples keep their Vitals in columns and their disks as JSON, keyed by
    // System and time so a resent sample is skipped.
    sql: `
      CREATE TABLE systems (
        name text PRIMARY KEY,
        last_seen_at timestamptz NOT NULL,
        collector_version text NOT NULL,
        collector_platform text NOT NULL,
        collector_arch text NOT NULL
      );

      CREATE TABLE vitals_samples (
        system text NOT NULL REFERENCES systems (name),
        t timestamptz NOT NULL,
        cpu_busy_percent double precision NOT NULL,
        memory_total_bytes bigint NOT NULL,
        memory_used_bytes bigint NOT NULL,
        load_1 double precision NOT NULL,
        load_5 double precision NOT NULL,
        load_15 double precision NOT NULL,
        uptime_seconds double precision NOT NULL,
        disks jsonb NOT NULL,
        collector_cpu_percent double precision NOT NULL,
        collector_rss_bytes bigint NOT NULL,
        PRIMARY KEY (system, t)
      );
    `,
    version: 1,
  },
  {
    // A System may be seen before any Report from it is stored, through a
    // rejected one, so its Collector build can be unknown. Each
    // Condition is raised once and cleared once. A System holds at most one open
    // Condition of each kind and subject, so M4 can hold one per Service or
    // job; a Condition about the System itself has an empty subject.
    // The Timeline is read from these rows.
    sql: `
      ALTER TABLE systems
        ALTER COLUMN collector_version DROP NOT NULL,
        ALTER COLUMN collector_platform DROP NOT NULL,
        ALTER COLUMN collector_arch DROP NOT NULL;

      CREATE TABLE conditions (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        system text NOT NULL REFERENCES systems (name),
        kind text NOT NULL,
        subject text NOT NULL DEFAULT '',
        raised_at timestamptz NOT NULL,
        raised_reason text NOT NULL,
        latest_at timestamptz NOT NULL,
        latest_reason text NOT NULL,
        cleared_at timestamptz
      );

      CREATE UNIQUE INDEX conditions_open ON conditions (system, kind, subject) WHERE cleared_at IS NULL;
      CREATE INDEX conditions_by_system ON conditions (system, raised_at DESC);
    `,
    version: 2,
  },
  {
    // Vitals roll up into 5-minute buckets, aligned to UTC, as samples arrive,
    // so raw samples can be pruned. A bucket keeps the count, min,
    // sum, and max of each rolled-up Vital; average is sum over count. Byte
    // sums are numeric: a bucket may hold a sample per millisecond, which
    // could overflow bigint. The smallest uptime marks a reboot in the bucket.
    // Disks roll up per mount. The rollups are backfilled from the samples
    // already stored, which can outlast the usual statement timeout.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE TABLE vitals_rollups (
        system text NOT NULL REFERENCES systems (name),
        bucket timestamptz NOT NULL,
        samples integer NOT NULL,
        cpu_busy_min double precision NOT NULL,
        cpu_busy_sum double precision NOT NULL,
        cpu_busy_max double precision NOT NULL,
        memory_used_min bigint NOT NULL,
        memory_used_sum numeric NOT NULL,
        memory_used_max bigint NOT NULL,
        memory_total_max bigint NOT NULL,
        load_1_min double precision NOT NULL,
        load_1_sum double precision NOT NULL,
        load_1_max double precision NOT NULL,
        uptime_min double precision NOT NULL,
        collector_cpu_sum double precision NOT NULL,
        collector_cpu_max double precision NOT NULL,
        collector_rss_sum numeric NOT NULL,
        collector_rss_max bigint NOT NULL,
        PRIMARY KEY (system, bucket)
      );

      CREATE TABLE disk_rollups (
        system text NOT NULL REFERENCES systems (name),
        bucket timestamptz NOT NULL,
        mount text NOT NULL,
        used_max bigint NOT NULL,
        total_max bigint NOT NULL,
        PRIMARY KEY (system, bucket, mount)
      );

      INSERT INTO vitals_rollups
      SELECT
        system,
        date_bin('5 minutes', t, timestamptz '2000-01-01 00:00:00+00'),
        count(*),
        min(cpu_busy_percent), sum(cpu_busy_percent), max(cpu_busy_percent),
        min(memory_used_bytes), sum(memory_used_bytes), max(memory_used_bytes),
        max(memory_total_bytes),
        min(load_1), sum(load_1), max(load_1),
        min(uptime_seconds),
        sum(collector_cpu_percent), max(collector_cpu_percent),
        sum(collector_rss_bytes), max(collector_rss_bytes)
      FROM vitals_samples
      GROUP BY 1, 2;

      INSERT INTO disk_rollups
      SELECT
        system,
        date_bin('5 minutes', t, timestamptz '2000-01-01 00:00:00+00'),
        d->>'mount',
        max((d->>'usedBytes')::bigint),
        max((d->>'totalBytes')::bigint)
      FROM vitals_samples, jsonb_array_elements(disks) AS d
      GROUP BY 1, 2, 3;
    `,
    version: 3,
  },
  {
    // Each paired System's token, and the Pairing codes issued and not yet
    // redeemed, kept only as SHA-256 hashes. A System may pair
    // before the Hub hears from it, so neither table refers to `systems`, and
    // unpairing leaves the System's history. A System has at most one token and
    // at most one pending code: issuing deletes its earlier code.
    sql: `
      CREATE TABLE paired_systems (
        system text PRIMARY KEY,
        token_hash bytea NOT NULL UNIQUE,
        paired_at timestamptz NOT NULL
      );

      CREATE TABLE pairing_codes (
        code_hash bytea PRIMARY KEY,
        system text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL
      );
    `,
    version: 4,
  },
  {
    // Transcripts as their Collectors uploaded them. A generation
    // is one continuous run of a file's content; `held` counts the bytes of
    // the file it holds and `stored_bytes` the gzipped bytes of its chunks.
    // Each chunk is stored gzipped, as uploaded, at the file offset it starts
    // from; its content is a gzip stream, which may hold several members. A
    // path is indexed by its hash, since a long path outgrows an index entry.
    // A deleted generation keeps its row without its chunks, so the Hub
    // refuses its later chunks, and a path whose every generation is deleted
    // refuses new ones. Each System's latest set of sources and its spool
    // replace the earlier set; `sent_at` keeps an older Report from replacing
    // a newer one.
    sql: `
      CREATE TABLE transcript_generations (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        system text NOT NULL REFERENCES systems (name),
        source text NOT NULL,
        path text NOT NULL,
        held bigint NOT NULL DEFAULT 0,
        stored_bytes bigint NOT NULL DEFAULT 0,
        opened_at timestamptz NOT NULL,
        last_upload_at timestamptz NOT NULL,
        deleted_at timestamptz
      );

      CREATE INDEX transcript_generations_by_path
        ON transcript_generations (system, source, md5(path));
      CREATE INDEX transcript_generations_by_last_upload ON transcript_generations (last_upload_at);

      CREATE TABLE transcript_chunks (
        generation bigint NOT NULL REFERENCES transcript_generations (id),
        offset_bytes bigint NOT NULL,
        length bigint NOT NULL,
        content bytea NOT NULL,
        PRIMARY KEY (generation, offset_bytes)
      );

      CREATE TABLE transcript_sources (
        system text PRIMARY KEY REFERENCES systems (name),
        sources jsonb NOT NULL,
        spool_bytes bigint NOT NULL,
        spool_oldest_at timestamptz,
        sent_at timestamptz NOT NULL
      );
    `,
    version: 5,
  },
  {
    // Generation ids are random from here on: a sequence goes
    // back with a restored backup and would reissue ids Collectors still hold.
    sql: 'ALTER TABLE transcript_generations ALTER COLUMN id DROP IDENTITY',
    version: 6,
  },
  {
    // Each System's mirror of the records its Collector holds.
    // `record_sets` holds the latest set a Report carried: when it was sent
    // and received, the rows the Collector could not read, and, for a set too
    // large to send, its size with no records. `mirrored_records` holds the
    // readable records, each as the provisioner recorded it. A System with no
    // `record_sets` row has never sent a set. `sent_at` keeps an older Report
    // from replacing a newer set.
    sql: `
      CREATE TABLE record_sets (
        system text PRIMARY KEY REFERENCES systems (name),
        sent_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL,
        unreadable jsonb NOT NULL DEFAULT '[]',
        over_budget_bytes bigint
      );

      CREATE TABLE mirrored_records (
        system text NOT NULL REFERENCES systems (name),
        kind text NOT NULL,
        name text NOT NULL,
        record jsonb NOT NULL,
        PRIMARY KEY (system, kind, name)
      );
    `,
    version: 7,
  },
  {
    // Each System's time zone and the latest runs of its jobs. `time_zone` is
    // the IANA name its Collector last reported, null until one does. `run_sets`
    // holds the latest runs a Report carried the way `record_sets` holds a set
    // of records: when they were sent and received, the jobs the Collector or
    // the Hub could not read, and, for runs too large to send, their size with
    // no jobs. `mirrored_runs` holds each readable job's latest run and its
    // latest success, null for a job that has not succeeded. A System with no
    // `run_sets` row has never sent runs. `sent_at` keeps an older Report from
    // replacing newer runs.
    sql: `
      ALTER TABLE systems ADD COLUMN time_zone text;

      CREATE TABLE run_sets (
        system text PRIMARY KEY REFERENCES systems (name),
        sent_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL,
        unreadable jsonb NOT NULL DEFAULT '[]',
        over_budget_bytes bigint
      );

      CREATE TABLE mirrored_runs (
        system text NOT NULL REFERENCES systems (name),
        job text NOT NULL,
        latest_run jsonb NOT NULL,
        latest_success jsonb,
        PRIMARY KEY (system, job)
      );
    `,
    version: 8,
  },
  {
    // When the Hub first mirrored each record. A job's scheduled times count
    // only from then, so a job recorded today is not overdue for a time that
    // passed before. A row outlasts a set over budget or one that lists the
    // record as unreadable, since the record is still on the System, and goes
    // only when a set leaves the record out. Records mirrored before this
    // migration count from it.
    sql: `
      CREATE TABLE records_first_mirrored (
        system text NOT NULL REFERENCES systems (name),
        kind text NOT NULL,
        name text NOT NULL,
        first_mirrored_at timestamptz NOT NULL,
        PRIMARY KEY (system, kind, name)
      );

      INSERT INTO records_first_mirrored (system, kind, name, first_mirrored_at)
      SELECT system, kind, name, now() FROM mirrored_records;
    `,
    version: 9,
  },
  {
    // Whether a System sleeps, as its Collector says in every Report. Null until
    // a Report says, which counts as always on. A paired System the Hub has
    // never heard from can have a row, so that a Condition can be about it; its
    // last seen is null.
    sql: `
      ALTER TABLE systems ADD COLUMN sleeps boolean;
      ALTER TABLE systems ALTER COLUMN last_seen_at DROP NOT NULL;
    `,
    version: 10,
  },
  {
    // Each System's latest checks: what its Collector observed against its
    // records. `check_sets` holds the latest checks a Report carried the way
    // `record_sets` holds a set of records: when they were sent and received
    // and, for checks too large to send, their size with no files. `files`
    // lists the recorded files that did not match, each with its record, path,
    // state, and the epoch milliseconds the Collector first saw that state.
    // `file_records` lists the files records the Collector hashed, each with the
    // digest of the record it read. A System with no `check_sets` row has never
    // sent checks. `sent_at` keeps an older Report from replacing newer checks.
    sql: `
      CREATE TABLE check_sets (
        system text PRIMARY KEY REFERENCES systems (name),
        sent_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL,
        over_budget_bytes bigint,
        files jsonb NOT NULL DEFAULT '[]',
        file_records jsonb NOT NULL DEFAULT '[]'
      );
    `,
    version: 11,
  },
  {
    // Checks arrive in parts, and a part over budget no longer hides the
    // others, so `check_sets` keeps the size of each part that was too large to
    // send: the files part's in `files_over_budget_bytes`, which was
    // `over_budget_bytes` when it covered the whole section, and the services
    // part's in `services_over_budget_bytes`. `services` lists each check of
    // each recorded Service: its service, check, state, detail, and the epoch
    // milliseconds the Collector first saw that state. It is null when the
    // section carried no services part, which is not the same as an empty list:
    // a Collector without Service checks says nothing about any Service.
    // `files` and `file_records` are null when the section carried no files
    // part, which says the Collector has not finished a file pass yet and is
    // not the same as a files part that lists nothing, or when the files part
    // was too large to send. Checks stored before keep their lists.
    sql: `
      ALTER TABLE check_sets RENAME COLUMN over_budget_bytes TO files_over_budget_bytes;
      ALTER TABLE check_sets ADD COLUMN services jsonb;
      ALTER TABLE check_sets ADD COLUMN services_over_budget_bytes bigint;
      ALTER TABLE check_sets ALTER COLUMN files DROP NOT NULL;
      ALTER TABLE check_sets ALTER COLUMN files DROP DEFAULT;
      ALTER TABLE check_sets ALTER COLUMN file_records DROP NOT NULL;
      ALTER TABLE check_sets ALTER COLUMN file_records DROP DEFAULT;
    `,
    version: 12,
  },
  {
    // Each System's latest Harness installs, from the harnesses section of
    // its Reports. `installs` is the list as sent, each with its Harness,
    // location kind, and version. An empty list is a System with no Harness
    // installed; no row is a System that never sent the section. `sent_at`
    // keeps an older Report from replacing a newer list.
    sql: `
      CREATE TABLE harness_installs (
        system text PRIMARY KEY REFERENCES systems (name),
        installs jsonb NOT NULL,
        sent_at timestamptz NOT NULL
      );
    `,
    version: 13,
  },
  {
    // The Harness root processes each System's Collector saw: one
    // row per process, identified by Harness, pid, and start, since a pid is
    // reused. A running process has no `ended_at`. One whose end the Collector
    // did not see has `end_missed` and ends at the last time it was seen. The
    // highest memory the Collector saw is kept on the row. `sent_at` is the
    // Report that last touched the row, so an older Report does not undo a
    // newer one. The index serves the join to Sessions by System, Harness, and
    // time. Process rows are kept.
    //
    // Each reading of a process's tree, cumulative CPU time and resident memory
    // at a time, is a sample on the Vitals time axis, and rolls up into a
    // 5-minute bucket as it arrives, as Vitals do: CPU used in a
    // bucket is its max less its min, or less the bucket before's max. Samples
    // and rollups are pruned as Vitals are.
    sql: `
      CREATE TABLE harness_processes (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        system text NOT NULL REFERENCES systems (name),
        harness text NOT NULL,
        pid integer NOT NULL,
        started_at timestamptz NOT NULL,
        ended_at timestamptz,
        end_missed boolean NOT NULL DEFAULT false,
        cwd text,
        peak_rss_bytes bigint NOT NULL,
        last_seen_at timestamptz NOT NULL,
        sent_at timestamptz NOT NULL
      );
      CREATE INDEX harness_processes_by_system_harness_start
        ON harness_processes (system, harness, started_at);

      CREATE TABLE harness_process_samples (
        process bigint NOT NULL REFERENCES harness_processes (id),
        t timestamptz NOT NULL,
        cpu_micros bigint NOT NULL,
        rss_bytes bigint NOT NULL,
        PRIMARY KEY (process, t)
      );
      CREATE INDEX harness_process_samples_by_t ON harness_process_samples (t);

      CREATE TABLE harness_process_rollups (
        process bigint NOT NULL REFERENCES harness_processes (id),
        bucket timestamptz NOT NULL,
        samples integer NOT NULL,
        cpu_micros_min bigint NOT NULL,
        cpu_micros_max bigint NOT NULL,
        rss_min bigint NOT NULL,
        rss_sum numeric NOT NULL,
        rss_max bigint NOT NULL,
        PRIMARY KEY (process, bucket)
      );
      CREATE INDEX harness_process_rollups_by_bucket ON harness_process_rollups (bucket);
    `,
    version: 14,
  },
  {
    // Session insight: a projection of the transcript archive, rebuilt from it
    // whenever a Harness's parser version changes.
    //
    // `transcript_source_harnesses` remembers which Harness each System's
    // source runs, from the latest Report sent that names it, so a source
    // removed from a Collector's configuration keeps its Harness. It starts
    // from the sets the Hub holds, and a source no set names whose name is a
    // Harness's, the default name, runs that Harness.
    //
    // Every projected row carries its Harness and the parser version that
    // wrote it. `current_parsers` names each Harness's current version, the
    // one the views read; a Harness with no row has no complete set yet. A
    // rebuild writes the next version's rows beside the current ones, then
    // switches. `parse_progress` holds, per Harness, version, and generation,
    // the byte offset the next batch starts from, the generation's `held` when
    // it was last read, whether the next batch starts inside a line too long
    // to read, the lines it could not read, whether its path names its owner
    // by a name shaped as no id, how many attempts in a row to parse it failed, when and why it was recorded failed, and the Session
    // the file belongs to, null for a file that holds no conversation. Facts
    // are keyed by the Harness's own ids within a System's source, so content
    // two generations hold counts once, and `projected_holders` names the
    // generations that held a fact more than one generation holds.
    // `rederiving_sessions` names the Sessions a delete touched, hidden from
    // the views until they are derived again. Requests and tool calls locate
    // the line they were read from by generation and byte offset in its
    // uncompressed content.
    //
    // The `insight` views are the read model: facts and locators, never
    // transcript content, and only each Harness's current version.
    sql: `
      CREATE TABLE transcript_source_harnesses (
        system text NOT NULL REFERENCES systems (name),
        source text NOT NULL,
        harness text NOT NULL,
        sent_at timestamptz NOT NULL,
        PRIMARY KEY (system, source)
      );

      INSERT INTO transcript_source_harnesses (system, source, harness, sent_at)
      SELECT system, s->>'name', s->>'harness', sent_at
      FROM transcript_sources, jsonb_array_elements(sources) AS s
      ON CONFLICT DO NOTHING;

      INSERT INTO transcript_source_harnesses (system, source, harness, sent_at)
      SELECT DISTINCT system, source, source, '-infinity'::timestamptz FROM transcript_generations
      WHERE source IN ('claude-code', 'codex')
      ON CONFLICT DO NOTHING;

      CREATE TABLE current_parsers (
        harness text PRIMARY KEY,
        version integer NOT NULL
      );

      CREATE TABLE parse_progress (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        generation bigint NOT NULL REFERENCES transcript_generations (id),
        session_id text,
        parsed_through bigint NOT NULL,
        held_seen bigint NOT NULL,
        skipping_line boolean NOT NULL DEFAULT false,
        unreadable_lines bigint NOT NULL DEFAULT 0,
        misnamed boolean NOT NULL DEFAULT false,
        failed_attempts integer NOT NULL DEFAULT 0,
        failed_at timestamptz,
        failure text,
        PRIMARY KEY (harness, parser_version, generation)
      );

      CREATE INDEX parse_progress_by_generation ON parse_progress (generation);
      CREATE INDEX parse_progress_by_session ON parse_progress (harness, session_id);

      CREATE TABLE projected_sessions (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        path text,
        started_at timestamptz,
        ended_at timestamptz,
        first_cwd text,
        last_cwd text,
        first_git_branch text,
        last_git_branch text,
        first_harness_version text,
        last_harness_version text,
        PRIMARY KEY (harness, parser_version, system, source, session_id)
      );

      CREATE INDEX projected_sessions_by_session
        ON projected_sessions (harness, system, source, session_id);

      CREATE TABLE projected_subagents (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        agent_id text NOT NULL,
        path text,
        agent_type text,
        depth integer,
        parent_agent_id text,
        tool_use_id text,
        workflow_run text,
        workflow_phase text,
        started_at timestamptz,
        ended_at timestamptz,
        PRIMARY KEY (harness, parser_version, system, source, session_id, agent_id)
      );

      CREATE INDEX projected_subagents_by_session
        ON projected_subagents (harness, system, source, session_id);

      CREATE TABLE projected_requests (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        agent_id text,
        request_id text NOT NULL,
        at timestamptz NOT NULL,
        model text NOT NULL,
        input_tokens bigint NOT NULL,
        output_tokens bigint NOT NULL,
        reasoning_tokens bigint,
        cache_read_tokens bigint NOT NULL,
        cache_write_tokens bigint NOT NULL,
        cache_write_5m_tokens bigint,
        cache_write_1h_tokens bigint,
        stop_reason text,
        skill text,
        generation bigint NOT NULL,
        byte_offset bigint NOT NULL,
        PRIMARY KEY (harness, parser_version, system, source, request_id)
      );

      CREATE INDEX projected_requests_by_session
        ON projected_requests (harness, system, source, session_id);

      CREATE TABLE projected_tool_calls (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        agent_id text,
        call_id text NOT NULL,
        request_id text,
        at timestamptz NOT NULL,
        kind text NOT NULL,
        name text NOT NULL,
        mcp_server text,
        skill text,
        generation bigint NOT NULL,
        byte_offset bigint NOT NULL,
        PRIMARY KEY (harness, parser_version, system, source, call_id)
      );

      CREATE INDEX projected_tool_calls_by_session
        ON projected_tool_calls (harness, system, source, session_id);

      CREATE TABLE projected_holders (
        harness text NOT NULL,
        parser_version integer NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        fact_id text NOT NULL,
        generation bigint NOT NULL REFERENCES transcript_generations (id),
        PRIMARY KEY (harness, parser_version, system, source, fact_id, generation)
      );

      CREATE INDEX projected_holders_by_generation ON projected_holders (generation);

      CREATE TABLE rederiving_sessions (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        PRIMARY KEY (harness, system, source, session_id)
      );

      CREATE SCHEMA insight;

      CREATE VIEW insight.sessions AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.session_id = s.session_id
      );

      CREATE VIEW insight.subagents AS
      SELECT a.harness, a.system, a.source, a.session_id, a.agent_id,
             COALESCE(a.parent_agent_id, spawn.agent_id) AS parent_agent_id,
             a.agent_type, a.depth, a.tool_use_id, a.workflow_run, a.workflow_phase,
             a.path, a.started_at, a.ended_at, a.parser_version
      FROM projected_subagents a
      JOIN current_parsers c ON c.harness = a.harness AND c.version = a.parser_version
      LEFT JOIN projected_tool_calls spawn
        ON spawn.harness = a.harness AND spawn.parser_version = a.parser_version
       AND spawn.system = a.system AND spawn.source = a.source AND spawn.call_id = a.tool_use_id
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = a.harness AND x.system = a.system AND x.source = a.source
          AND x.session_id = a.session_id
      );

      CREATE VIEW insight.requests AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );

      CREATE VIEW insight.tool_calls AS
      SELECT t.harness, t.system, t.source, t.session_id, t.agent_id, t.request_id, t.call_id,
             t.at, t.kind, t.name, t.mcp_server, t.skill, g.path, t.generation, t.byte_offset,
             t.parser_version
      FROM projected_tool_calls t
      JOIN current_parsers c ON c.harness = t.harness AND c.version = t.parser_version
      JOIN transcript_generations g ON g.id = t.generation
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = t.harness AND x.system = t.system AND x.source = t.source
          AND x.session_id = t.session_id
      );

      -- Per-request counts are bounded at parse time, so a bigint sum cannot
      -- overflow. A count no request recorded sums to null.
      CREATE VIEW insight.session_totals AS
      SELECT s.harness, s.system, s.source, s.session_id,
             count(r.request_id)::bigint AS requests,
             COALESCE(sum(r.input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(r.output_tokens), 0)::bigint AS output_tokens,
             sum(r.reasoning_tokens)::bigint AS reasoning_tokens,
             COALESCE(sum(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
             COALESCE(sum(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
             sum(r.cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
             sum(r.cache_write_1h_tokens)::bigint AS cache_write_1h_tokens
      FROM insight.sessions s
      LEFT JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id
      GROUP BY s.harness, s.system, s.source, s.session_id;

      CREATE VIEW insight.main_conversation_totals AS
      SELECT s.harness, s.system, s.source, s.session_id,
             count(r.request_id)::bigint AS requests,
             COALESCE(sum(r.input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(r.output_tokens), 0)::bigint AS output_tokens,
             sum(r.reasoning_tokens)::bigint AS reasoning_tokens,
             COALESCE(sum(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
             COALESCE(sum(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
             sum(r.cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
             sum(r.cache_write_1h_tokens)::bigint AS cache_write_1h_tokens
      FROM insight.sessions s
      LEFT JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id AND r.agent_id IS NULL
      GROUP BY s.harness, s.system, s.source, s.session_id;

      -- How well the current version read each source: counts only, never
      -- what a line or a failure said.
      CREATE VIEW insight.parse_status AS
      SELECT p.harness, g.system, g.source, p.parser_version,
             count(*)::bigint AS generations,
             count(p.failed_at)::bigint AS failed_generations,
             sum(p.unreadable_lines)::bigint AS unreadable_lines,
             count(*) FILTER (WHERE p.misnamed)::bigint AS misnamed_files
      FROM parse_progress p
      JOIN current_parsers c ON c.harness = p.harness AND c.version = p.parser_version
      JOIN transcript_generations g ON g.id = p.generation
      WHERE g.deleted_at IS NULL
      GROUP BY p.harness, g.system, g.source, p.parser_version;
    `,
    version: 15,
  },
  {
    // Request prices and context fill are computed at read time.
    // `model_prices` holds the Hub's price table, loaded by
    // `serve` from the bundled prices and the configured ones (prices.ts,
    // price-table.ts): one row per model, start day, prompt tier, and source,
    // in dollars per million tokens. A model that reprices the whole request
    // above a prompt size has a row per tier; `min_prompt_tokens` is the
    // smallest prompt, its input, cache read, and cache write tokens, a tier
    // applies to, and 0 for a model with one price. A request is priced, for
    // its model without a `-YYYYMMDD` suffix, by the row in force at its time
    // (`valid_from` on or before it) of the highest tier its prompt reaches,
    // then the latest `valid_from`, then a configured row before a bundled
    // one: so a dated row replaces only its own tier. A
    // request with no such row, or with tokens of a kind the row has no price
    // for, has a null cost; it is never free. A cache write the Harness did
    // not split is priced as a 5-minute write. A request's context window
    // comes from the row here; migration 18 prefers one the Harness recorded.
    sql: `
      CREATE TABLE model_prices (
        model text NOT NULL,
        valid_from timestamptz NOT NULL,
        source text NOT NULL CHECK (source IN ('bundled', 'configured')),
        input_per_mtok numeric NOT NULL CHECK (input_per_mtok >= 0),
        output_per_mtok numeric NOT NULL CHECK (output_per_mtok >= 0),
        cache_read_per_mtok numeric CHECK (cache_read_per_mtok >= 0),
        cache_write_5m_per_mtok numeric CHECK (cache_write_5m_per_mtok >= 0),
        cache_write_1h_per_mtok numeric CHECK (cache_write_1h_per_mtok >= 0),
        context_window bigint NOT NULL CHECK (context_window > 0),
        min_prompt_tokens bigint NOT NULL DEFAULT 0 CHECK (min_prompt_tokens >= 0),
        PRIMARY KEY (model, valid_from, min_prompt_tokens, source)
      );

      -- Tokens at a price per million tokens. No tokens cost nothing even at no
      -- price; tokens at no price have no cost.
      CREATE FUNCTION price_tokens(tokens bigint, per_mtok numeric) RETURNS numeric
      LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE WHEN tokens = 0 THEN 0 ELSE tokens * per_mtok / 1000000 END
      $$;

      CREATE OR REPLACE VIEW insight.requests AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
               + price_tokens(r.output_tokens, price.output_per_mtok)
               + price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
               + price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                              price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cost_usd,
             price.context_window AS context_window,
             (r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)::numeric * 100
               / price.context_window AS context_fill_percent
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      LEFT JOIN LATERAL (
        SELECT p.*
        FROM model_prices p
        WHERE p.model = regexp_replace(r.model, '-[0-9]{8}$', '') AND p.valid_from <= r.at
          AND p.min_prompt_tokens <= r.input_tokens + r.cache_read_tokens + r.cache_write_tokens
        ORDER BY p.min_prompt_tokens DESC, p.valid_from DESC, p.source = 'configured' DESC
        LIMIT 1
      ) price ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );

      -- cost_usd is null when any request is unpriced, so a partial sum is never
      -- read as the total; priced_cost_usd is the sum over the priced requests,
      -- null when there are none.
      CREATE OR REPLACE VIEW insight.session_totals AS
      SELECT s.harness, s.system, s.source, s.session_id,
             count(r.request_id)::bigint AS requests,
             COALESCE(sum(r.input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(r.output_tokens), 0)::bigint AS output_tokens,
             sum(r.reasoning_tokens)::bigint AS reasoning_tokens,
             COALESCE(sum(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
             COALESCE(sum(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
             sum(r.cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
             sum(r.cache_write_1h_tokens)::bigint AS cache_write_1h_tokens,
             CASE WHEN count(r.request_id) FILTER (WHERE r.cost_usd IS NULL) = 0
                  THEN COALESCE(sum(r.cost_usd), 0) END AS cost_usd,
             sum(r.cost_usd) AS priced_cost_usd,
             (count(r.request_id) FILTER (WHERE r.cost_usd IS NULL))::bigint AS unpriced_requests
      FROM insight.sessions s
      LEFT JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id
      GROUP BY s.harness, s.system, s.source, s.session_id;

      CREATE OR REPLACE VIEW insight.main_conversation_totals AS
      SELECT s.harness, s.system, s.source, s.session_id,
             count(r.request_id)::bigint AS requests,
             COALESCE(sum(r.input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(r.output_tokens), 0)::bigint AS output_tokens,
             sum(r.reasoning_tokens)::bigint AS reasoning_tokens,
             COALESCE(sum(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
             COALESCE(sum(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
             sum(r.cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
             sum(r.cache_write_1h_tokens)::bigint AS cache_write_1h_tokens,
             CASE WHEN count(r.request_id) FILTER (WHERE r.cost_usd IS NULL) = 0
                  THEN COALESCE(sum(r.cost_usd), 0) END AS cost_usd,
             sum(r.cost_usd) AS priced_cost_usd,
             (count(r.request_id) FILTER (WHERE r.cost_usd IS NULL))::bigint AS unpriced_requests
      FROM insight.sessions s
      LEFT JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id AND r.agent_id IS NULL
      GROUP BY s.harness, s.system, s.source, s.session_id;
    `,
    version: 16,
  },
  {
    // Every `insight` view is a security barrier, so the insight reader's own
    // filters run only on the rows a view shows. Without it, the planner can
    // run a reader's filter on a row the view hides, such as a Session a
    // delete is deriving again, a parser version that is not current, or a
    // deleted generation's path, and an error or a function the filter calls
    // shows that row's values. CREATE OR REPLACE VIEW resets a view's options,
    // so a later migration that creates or replaces an `insight` view writes
    // `WITH (security_barrier = true)` each time.
    sql: `
      ALTER VIEW insight.sessions SET (security_barrier = true);
      ALTER VIEW insight.subagents SET (security_barrier = true);
      ALTER VIEW insight.requests SET (security_barrier = true);
      ALTER VIEW insight.tool_calls SET (security_barrier = true);
      ALTER VIEW insight.session_totals SET (security_barrier = true);
      ALTER VIEW insight.main_conversation_totals SET (security_barrier = true);
      ALTER VIEW insight.parse_status SET (security_barrier = true);
    `,
    version: 17,
  },
  {
    // Codex resumes with header and turn facts from earlier batches. Skills
    // inferred from reads stay distinguishable from recorded invocations. A
    // context window the Harness recorded on a request takes precedence over
    // the price table's.
    sql: `
      ALTER TABLE parse_progress ADD COLUMN parser_state jsonb;
      ALTER TABLE parse_progress ADD COLUMN agent_id text;
      ALTER TABLE projected_subagents ADD COLUMN parent_thread_id text;
      CREATE UNIQUE INDEX projected_codex_subagents_by_thread
        ON projected_subagents (harness, parser_version, system, source, agent_id) WHERE harness = 'codex';
      CREATE INDEX projected_codex_subagents_to_link
        ON projected_subagents (parser_version) WHERE harness = 'codex' AND depth IS NULL;
      ALTER TABLE projected_requests ADD COLUMN context_window bigint;
      ALTER TABLE projected_tool_calls ADD COLUMN skill_inferred boolean NOT NULL DEFAULT false;

      CREATE OR REPLACE VIEW insight.requests WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
               + price_tokens(r.output_tokens, price.output_per_mtok)
               + price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
               + price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                              price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cost_usd,
             COALESCE(r.context_window, price.context_window) AS context_window,
             (r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)::numeric * 100
               / COALESCE(r.context_window, price.context_window) AS context_fill_percent
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      LEFT JOIN LATERAL (
        SELECT p.*
        FROM model_prices p
        WHERE p.model = regexp_replace(r.model, '-[0-9]{8}$', '') AND p.valid_from <= r.at
          AND p.min_prompt_tokens <= r.input_tokens + r.cache_read_tokens + r.cache_write_tokens
        ORDER BY p.min_prompt_tokens DESC, p.valid_from DESC, p.source = 'configured' DESC
        LIMIT 1
      ) price ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );

      CREATE OR REPLACE VIEW insight.tool_calls WITH (security_barrier = true) AS
      SELECT t.harness, t.system, t.source, t.session_id, t.agent_id, t.request_id, t.call_id,
             t.at, t.kind, t.name, t.mcp_server, t.skill, g.path, t.generation, t.byte_offset,
             t.parser_version, t.skill_inferred
      FROM projected_tool_calls t
      JOIN current_parsers c ON c.harness = t.harness AND c.version = t.parser_version
      JOIN transcript_generations g ON g.id = t.generation
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = t.harness AND x.system = t.system AND x.source = t.source
          AND x.session_id = t.session_id
      );
    `,
    version: 18,
  },
  {
    // These views match a Session stretch to a Harness process only when
    // the observed evidence identifies one candidate.
    //
    // Every time compared is the observed System's own clock: transcript lines,
    // a process's start, end, and readings, and Vitals samples. The Hub's clock
    // stamps none of them.
    //
    // `harness_process_windows` holds each process's window. It opens 2
    // seconds before the start, which is to the second. A process surely ran
    // (`ran_until`) until its end, or while the Hub holds it as running, until
    // 60 seconds after its last sighting. It may have run (`may_until`) until
    // its seen end; after a missed end, until the end of the first 5-minute
    // Vitals bucket after the one holding the last sighting; and while it runs,
    // or with no Vitals since a missed end, without end.
    //
    // For each request, the processes that may have run its Session are those
    // of its System and Harness, in the Session's first or last directory or
    // an unknown one, whose windows overlap the Session's requests. The
    // request's candidates are those whose window holds it, and its stretch is
    // the Session's requests between the nearest window edges around it, so
    // the candidates stay the same across the stretch. The first and last
    // requests of a stretch are found by index, so each request costs a few
    // lookups however long its Session, and a query costs in proportion to
    // the time it reads, not to the history held.
    //
    // Indexes: each process's stored span, start to end or without end while
    // running, as a range, so the processes around a time are found by
    // overlap; each Session's request span as a range; and requests by System
    // and time, and by Session and time. A span never ends before it starts,
    // even after a clock step. A process whose end was missed may have run
    // past its stored span, but it can matter to a time only when no Vitals
    // bucket ended between its last sighting and that time, so the span lookup
    // reaches back to the latest such bucket. The range index holds no
    // System, which would take the btree_gist extension; it finds the
    // processes of every System around a time, which a fleet keeps few.
    //
    // A Session's request span, `first_request_at` to `last_request_at`, runs
    // from its first request to its last, its subagents' included, so it can
    // reach past its main transcript's span. A trigger widens it as requests
    // are stored, since no index can hold an aggregate. It never narrows: a
    // request moved to another Session or deleted can leave it wider than the
    // requests, which costs a lookup and changes no row, since the views
    // compare the requests themselves.
    //
    // Every insight view is a security barrier, so a reader's filter cannot
    // see rows a view hides through an error it raises.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE INDEX harness_processes_by_span ON harness_processes USING gist (
        tstzrange(started_at, CASE WHEN ended_at IS NULL THEN 'infinity'::timestamptz
                                   ELSE GREATEST(started_at, ended_at) END, '[]')
      );
      ALTER TABLE projected_sessions
        ADD COLUMN first_request_at timestamptz,
        ADD COLUMN last_request_at timestamptz;
      UPDATE projected_sessions s SET first_request_at = r.first_at, last_request_at = r.last_at
      FROM (
        SELECT harness, parser_version, system, source, session_id,
               min(at) AS first_at, max(at) AS last_at
        FROM projected_requests GROUP BY harness, parser_version, system, source, session_id
      ) r
      WHERE (s.harness, s.parser_version, s.system, s.source, s.session_id)
          = (r.harness, r.parser_version, r.system, r.source, r.session_id);

      CREATE FUNCTION widen_session_request_spans() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE projected_sessions s
        SET first_request_at = LEAST(s.first_request_at, r.first_at),
            last_request_at = GREATEST(s.last_request_at, r.last_at)
        FROM (
          SELECT harness, parser_version, system, source, session_id,
                 min(at) AS first_at, max(at) AS last_at
          FROM stored GROUP BY harness, parser_version, system, source, session_id
        ) r
        WHERE (s.harness, s.parser_version, s.system, s.source, s.session_id)
            = (r.harness, r.parser_version, r.system, r.source, r.session_id)
          AND (s.first_request_at IS NULL OR r.first_at < s.first_request_at
               OR r.last_at > s.last_request_at);
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER widen_session_request_spans_on_insert AFTER INSERT ON projected_requests
        REFERENCING NEW TABLE AS stored
        FOR EACH STATEMENT EXECUTE FUNCTION widen_session_request_spans();
      CREATE TRIGGER widen_session_request_spans_on_update AFTER UPDATE ON projected_requests
        REFERENCING NEW TABLE AS stored
        FOR EACH STATEMENT EXECUTE FUNCTION widen_session_request_spans();

      CREATE INDEX projected_sessions_by_request_span ON projected_sessions USING gist (
        tstzrange(first_request_at, last_request_at, '[]')
      ) WHERE first_request_at IS NOT NULL;
      CREATE INDEX projected_requests_by_time ON projected_requests (system, at);
      CREATE INDEX projected_requests_by_session_time
        ON projected_requests (harness, system, source, session_id, at);

      CREATE VIEW harness_process_windows AS
      SELECT p.id, p.system, p.harness, p.pid, p.started_at, p.ended_at, p.end_missed, p.cwd,
             p.last_seen_at,
             tstzrange(p.started_at, CASE WHEN p.ended_at IS NULL THEN 'infinity'::timestamptz
                                          ELSE GREATEST(p.started_at, p.ended_at) END, '[]') AS span,
             p.started_at - interval '2 seconds' AS window_from,
             COALESCE(p.ended_at, p.last_seen_at + interval '60 seconds') AS ran_until,
             COALESCE(
               CASE WHEN NOT p.end_missed THEN p.ended_at ELSE (
                 SELECT min(v.bucket) + interval '5 minutes' FROM vitals_rollups v
                 WHERE v.system = p.system
                   AND v.bucket > date_bin('5 minutes', p.ended_at, timestamptz '2000-01-01 00:00:00+00')
               ) END,
               'infinity'
             ) AS may_until
      FROM harness_processes p;

      CREATE VIEW insight.harness_processes WITH (security_barrier = true) AS
      SELECT w.system, w.harness, w.id AS process_id, w.pid, w.started_at, w.ended_at,
             w.end_missed, w.cwd, p.peak_rss_bytes, w.last_seen_at,
             NULLIF(w.may_until, 'infinity') AS may_have_run_until
      FROM harness_process_windows w JOIN harness_processes p ON p.id = w.id;

      -- One row per request. \`procs\` holds the processes that may have run
      -- the Session at some time between its first and last request, once per
      -- Session; the span filter only narrows them to what the index finds,
      -- reaching back to the last Vitals bucket before the Session for missed
      -- ends, and the window conditions after it are the rule. \`near\` holds
      -- the request's candidates and the window edges around it, \`stretch\`
      -- the first and last request between those edges, and \`k\` the process
      -- the stretch is linked to. OFFSET 0 keeps a subquery from being inlined
      -- where its result is used more than once.
      CREATE VIEW insight.request_links WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             CASE WHEN near.candidates > 1 THEN 'ambiguous'
                  WHEN k.process_id IS NOT NULL THEN 'linked'
                  ELSE 'unmatched' END AS link,
             k.process_id, k.pid, near.candidates,
             stretch.first_at AS stretch_started_at, stretch.last_at AS stretch_ended_at
      FROM insight.requests r
      CROSS JOIN LATERAL (
        SELECT x.first_cwd, x.last_cwd FROM insight.sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
        OFFSET 0
      ) s
      CROSS JOIN LATERAL (
        SELECT min(x.at) AS first_at, max(x.at) AS last_at FROM projected_requests x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id AND x.parser_version = r.parser_version
      ) requests
      CROSS JOIN LATERAL (
        SELECT array_agg(w.id) AS ids, array_agg(w.window_from) AS froms,
               array_agg(w.may_until) AS mays
        FROM harness_process_windows w
        WHERE w.span && tstzrange(
                COALESCE((
                  SELECT max(v.bucket) FROM vitals_rollups v
                  WHERE v.system = r.system AND v.bucket < requests.first_at - interval '5 minutes'
                ), '-infinity'),
                requests.last_at + interval '2 seconds', '[]')
          AND w.system = r.system AND w.harness = r.harness
          AND (w.cwd IS NULL OR w.cwd IN (s.first_cwd, s.last_cwd))
          AND w.window_from <= requests.last_at AND requests.first_at <= w.may_until
      ) procs
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE w.window_from <= r.at AND r.at <= w.may_until) AS candidates,
               min(w.id) FILTER (WHERE w.window_from <= r.at AND r.at <= w.may_until) AS only_id,
               max(w.window_from) FILTER (WHERE w.window_from <= r.at) AS opened,
               max(w.may_until) FILTER (WHERE w.may_until < r.at) AS closed,
               min(w.window_from) FILTER (WHERE w.window_from > r.at) AS opens,
               min(w.may_until) FILTER (WHERE w.may_until >= r.at) AS closes
        FROM unnest(procs.ids, procs.froms, procs.mays) AS w (id, window_from, may_until)
      ) near
      CROSS JOIN LATERAL (
        SELECT (
                 SELECT x.at FROM projected_requests x
                 WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
                   AND x.session_id = r.session_id AND x.parser_version = r.parser_version
                   AND x.at >= COALESCE(near.opened, '-infinity')
                   AND x.at > COALESCE(near.closed, '-infinity')
                 ORDER BY x.at LIMIT 1
               ) AS first_at,
               (
                 SELECT x.at FROM projected_requests x
                 WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
                   AND x.session_id = r.session_id AND x.parser_version = r.parser_version
                   AND x.at < COALESCE(near.opens, 'infinity')
                   AND x.at <= COALESCE(near.closes, 'infinity')
                 ORDER BY x.at DESC LIMIT 1
               ) AS last_at
        OFFSET 0
      ) stretch
      LEFT JOIN LATERAL (
        SELECT w.id AS process_id, w.pid FROM harness_process_windows w
        WHERE near.candidates = 1 AND w.id = near.only_id
          AND w.cwd IN (s.first_cwd, s.last_cwd)
          AND stretch.last_at <= w.ran_until
          AND (w.last_seen_at BETWEEN stretch.first_at AND stretch.last_at
               OR EXISTS (
                 SELECT 1 FROM harness_process_samples x
                 WHERE x.process = w.id AND x.t BETWEEN stretch.first_at AND stretch.last_at
               )
               OR EXISTS (
                 SELECT 1 FROM harness_process_rollups x
                 WHERE x.process = w.id AND x.bucket >= stretch.first_at
                   AND x.bucket + interval '5 minutes' <= stretch.last_at
               ))
        OFFSET 0
      ) k ON true;

      -- A stretch is read from its first request, so a filter on \`started_at\`
      -- reaches the requests' time index.
      CREATE VIEW insight.session_stretches WITH (security_barrier = true) AS
      SELECT DISTINCT ON (l.harness, l.system, l.source, l.session_id, l.at)
             l.harness, l.system, l.source, l.session_id, l.at AS started_at,
             l.stretch_ended_at AS ended_at,
             (SELECT count(*) FROM insight.requests x
              WHERE x.harness = l.harness AND x.system = l.system AND x.source = l.source
                AND x.session_id = l.session_id
                AND x.at BETWEEN l.at AND l.stretch_ended_at) AS requests,
             l.link, l.process_id, l.pid, l.candidates
      FROM insight.request_links l
      WHERE l.at = l.stretch_started_at
      ORDER BY l.harness, l.system, l.source, l.session_id, l.at, l.request_id;

      -- The oldest kept sample covers the 15 seconds before it. \`since\` comes
      -- from an aggregate, so it stays a plain column that a filter on a
      -- security barrier view can compare with.
      CREATE VIEW vitals_intervals AS
      SELECT v.system, v.t, prev.since
      FROM vitals_samples v
      CROSS JOIN LATERAL (
        SELECT COALESCE(max(x.t), v.t - interval '15 seconds') AS since
        FROM vitals_samples x WHERE x.system = v.system AND x.t < v.t
      ) prev;

      CREATE VIEW insight.vitals WITH (security_barrier = true) AS
      SELECT v.system, v.t, i.since, v.cpu_busy_percent, v.memory_used_bytes,
             v.memory_total_bytes, v.load_1
      FROM vitals_samples v JOIN vitals_intervals i ON i.system = v.system AND i.t = v.t;

      -- One row per sample and process. CPU cores are the tree's CPU seconds
      -- per second between the latest reading in the sample's interval and the
      -- reading before it.
      CREATE VIEW insight.vitals_processes WITH (security_barrier = true) AS
      SELECT i.system, i.t, p.harness, p.id AS process_id, p.pid, p.cwd,
             p.started_at AS process_started_at,
             r.t AS read_at, r.cpu_micros, r.rss_bytes,
             ((r.cpu_micros - prev.cpu_micros) / extract(epoch FROM r.t - prev.t) / 1e6)
               ::double precision AS cpu_cores
      FROM vitals_intervals i
      JOIN harness_processes p
        ON p.system = i.system
       AND tstzrange(p.started_at, CASE WHEN p.ended_at IS NULL THEN 'infinity'::timestamptz
                                        ELSE GREATEST(p.started_at, p.ended_at) END, '[]') @> i.t
      LEFT JOIN LATERAL (
        SELECT x.t, x.cpu_micros, x.rss_bytes FROM harness_process_samples x
        WHERE x.process = p.id AND x.t <= i.t AND x.t > i.since
        ORDER BY x.t DESC LIMIT 1
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT x.t, x.cpu_micros FROM harness_process_samples x
        WHERE x.process = p.id AND x.t < r.t
        ORDER BY x.t DESC LIMIT 1
      ) prev ON true;

      -- One row per sample, process, and Session: the Session's latest request
      -- at or before the sample opens the stretch that holds it, if any. A
      -- stretch lies within its Session's request span, which finds the
      -- Sessions by index; \`insight.request_links\` leaves out a Session a
      -- delete is deriving again.
      CREATE VIEW insight.vitals_sessions WITH (security_barrier = true) AS
      SELECT v.system, v.t, p.harness, p.id AS process_id, p.pid, l.source, l.session_id,
             l.stretch_started_at, l.stretch_ended_at
      FROM vitals_samples v
      JOIN harness_processes p
        ON p.system = v.system
       AND tstzrange(p.started_at, CASE WHEN p.ended_at IS NULL THEN 'infinity'::timestamptz
                                        ELSE GREATEST(p.started_at, p.ended_at) END, '[]') @> v.t
      JOIN projected_sessions s
        ON tstzrange(s.first_request_at, s.last_request_at, '[]') @> v.t
       AND s.first_request_at IS NOT NULL
       AND s.system = p.system AND s.harness = p.harness AND p.cwd IN (s.first_cwd, s.last_cwd)
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      CROSS JOIN LATERAL (
        SELECT x.request_id FROM projected_requests x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.session_id = s.session_id AND x.parser_version = s.parser_version AND x.at <= v.t
        ORDER BY x.at DESC LIMIT 1
      ) latest
      CROSS JOIN LATERAL (
        SELECT x.source, x.session_id, x.process_id, x.stretch_started_at, x.stretch_ended_at
        FROM insight.request_links x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.request_id = latest.request_id
        OFFSET 0
      ) l
      WHERE l.process_id = p.id AND v.t <= l.stretch_ended_at;

      CREATE VIEW insight.vitals_requests WITH (security_barrier = true) AS
      SELECT i.system, i.t, l.harness, l.source, l.session_id, l.agent_id, l.request_id, l.at,
             l.model, l.link, l.process_id, l.pid
      FROM vitals_intervals i
      CROSS JOIN LATERAL (
        SELECT * FROM insight.request_links x
        WHERE x.system = i.system AND x.at > i.since AND x.at <= i.t
        OFFSET 0
      ) l;
    `,
    version: 19,
  },
  {
    // insight.requests splits cost_usd by token kind, so a reader can show
    // where a request's cost went. Each is null when the model is unpriced or
    // has no price for a kind the request used, as cost_usd is, and the four
    // sum to cost_usd. A cache write is the 5-minute term plus the 1-hour term.
    // OR REPLACE appends the columns, so the privileges the insight reader
    // holds on the view stay.
    sql: `
      CREATE OR REPLACE VIEW insight.requests WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
               + price_tokens(r.output_tokens, price.output_per_mtok)
               + price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
               + price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                              price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cost_usd,
             COALESCE(r.context_window, price.context_window) AS context_window,
             (r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)::numeric * 100
               / COALESCE(r.context_window, price.context_window) AS context_fill_percent,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
             END AS input_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.output_tokens, price.output_per_mtok)
             END AS output_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
             END AS cache_read_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                            price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cache_write_cost_usd
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      LEFT JOIN LATERAL (
        SELECT p.*
        FROM model_prices p
        WHERE p.model = regexp_replace(r.model, '-[0-9]{8}$', '') AND p.valid_from <= r.at
          AND p.min_prompt_tokens <= r.input_tokens + r.cache_read_tokens + r.cache_write_tokens
        ORDER BY p.min_prompt_tokens DESC, p.valid_from DESC, p.source = 'configured' DESC
        LIMIT 1
      ) price ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );
    `,
    version: 20,
  },
  {
    // Session stretches and totals are stored, so a page reads them by index
    // instead of linking every request and pricing it again on each read.
    // The computed_ views keep the rules, unchanged. Every change
    // to what they read marks the Sessions it can alter stale, in the
    // transaction that makes it: by key when the change names its Session, and
    // otherwise as a range of Sessions that pick_stale_session expands in
    // its own snapshot, so a Session committed while the change was open is
    // still found. refresh_stale_session stores what the computed_ views give
    // for a stale Session; the insight views read the stored rows. A Session a delete is
    // deriving again loses its stored rows at once. Every Session starts stale.
    sql: `
      CREATE VIEW computed_session_stretches WITH (security_barrier = true) AS
      SELECT DISTINCT ON (l.harness, l.system, l.source, l.session_id, l.at)
             l.harness, l.system, l.source, l.session_id, l.at AS started_at,
             l.stretch_ended_at AS ended_at,
             (SELECT count(*) FROM insight.requests x
              WHERE x.harness = l.harness AND x.system = l.system AND x.source = l.source
                AND x.session_id = l.session_id
                AND x.at BETWEEN l.at AND l.stretch_ended_at) AS requests,
             l.link, l.process_id, l.pid, l.candidates
      FROM insight.request_links l
      WHERE l.at = l.stretch_started_at
      ORDER BY l.harness, l.system, l.source, l.session_id, l.at, l.request_id;

      CREATE VIEW computed_session_totals WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id,
             count(r.request_id)::bigint AS requests,
             COALESCE(sum(r.input_tokens), 0)::bigint AS input_tokens,
             COALESCE(sum(r.output_tokens), 0)::bigint AS output_tokens,
             sum(r.reasoning_tokens)::bigint AS reasoning_tokens,
             COALESCE(sum(r.cache_read_tokens), 0)::bigint AS cache_read_tokens,
             COALESCE(sum(r.cache_write_tokens), 0)::bigint AS cache_write_tokens,
             sum(r.cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
             sum(r.cache_write_1h_tokens)::bigint AS cache_write_1h_tokens,
             CASE WHEN count(r.request_id) FILTER (WHERE r.cost_usd IS NULL) = 0
                  THEN COALESCE(sum(r.cost_usd), 0) END AS cost_usd,
             sum(r.cost_usd) AS priced_cost_usd,
             (count(r.request_id) FILTER (WHERE r.cost_usd IS NULL))::bigint AS unpriced_requests
      FROM insight.sessions s
      LEFT JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id
      GROUP BY s.harness, s.system, s.source, s.session_id;

      DROP VIEW insight.session_stretches;
      DROP VIEW insight.session_totals;

      CREATE TABLE stored_session_stretches (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        started_at timestamptz NOT NULL,
        ended_at timestamptz NOT NULL,
        requests bigint NOT NULL,
        link text NOT NULL,
        process_id bigint,
        pid integer,
        candidates bigint NOT NULL,
        PRIMARY KEY (harness, system, source, session_id, started_at)
      );
      CREATE INDEX stored_session_stretches_by_time ON stored_session_stretches (system, started_at);

      CREATE TABLE stored_session_totals (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        requests bigint NOT NULL,
        input_tokens bigint NOT NULL,
        output_tokens bigint NOT NULL,
        reasoning_tokens bigint,
        cache_read_tokens bigint NOT NULL,
        cache_write_tokens bigint NOT NULL,
        cache_write_5m_tokens bigint,
        cache_write_1h_tokens bigint,
        cost_usd numeric,
        priced_cost_usd numeric,
        unpriced_requests bigint NOT NULL,
        PRIMARY KEY (harness, system, source, session_id)
      );

      -- A Session whose stored stretches or totals may differ from what the
      -- computed_ views give.
      CREATE TABLE stale_sessions (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        stretches boolean NOT NULL,
        totals boolean NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        PRIMARY KEY (harness, system, source, session_id)
      );

      -- Sessions to mark stale when the refresh next reads them: those of
      -- system and harness, every one when null, with a request from 10
      -- minutes before since to 10 minutes after until, either bound open
      -- when null. 10 minutes covers the 2 seconds a process window opens
      -- early, the 60 seconds a running process surely runs past its last
      -- sighting, and the 5-minute Vitals bucket that bounds a missed end.
      CREATE TABLE stale_ranges (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        system text,
        harness text,
        since timestamptz,
        until timestamptz,
        stretches boolean NOT NULL,
        totals boolean NOT NULL
      );

      CREATE VIEW insight.session_stretches WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.started_at, s.ended_at, s.requests,
             s.link, s.process_id, s.pid, s.candidates
      FROM stored_session_stretches s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      CREATE VIEW insight.session_totals WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.requests, s.input_tokens,
             s.output_tokens, s.reasoning_tokens, s.cache_read_tokens, s.cache_write_tokens,
             s.cache_write_5m_tokens, s.cache_write_1h_tokens, s.cost_usd, s.priced_cost_usd,
             s.unpriced_requests
      FROM stored_session_totals s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      -- Marks Sessions stale by key. A mark only ever adds to what is stale,
      -- and gives a Session whose refresh failed its attempts again.
      CREATE FUNCTION mark_sessions_stale(
        harnesses text[], systems text[], sources text[], session_ids text[],
        mark_stretches boolean, mark_totals boolean
      ) RETURNS void
      LANGUAGE sql AS $$
        INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals)
        SELECT DISTINCT k.harness, k.system, k.source, k.session_id, mark_stretches, mark_totals
        FROM unnest(harnesses, systems, sources, session_ids)
          AS k (harness, system, source, session_id)
        ON CONFLICT (harness, system, source, session_id) DO UPDATE
        SET stretches = stale_sessions.stretches OR excluded.stretches,
            totals = stale_sessions.totals OR excluded.totals,
            attempts = 0
        WHERE (excluded.stretches AND NOT stale_sessions.stretches)
           OR (excluded.totals AND NOT stale_sessions.totals)
           OR stale_sessions.attempts > 0
      $$;

      -- Marks the Sessions that name a changed request or Session row.
      CREATE FUNCTION mark_changed_requests_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          PERFORM mark_sessions_stale(
            array_agg(harness), array_agg(system), array_agg(source), array_agg(session_id),
            true, true
          ) FROM before_change;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          PERFORM mark_sessions_stale(
            array_agg(harness), array_agg(system), array_agg(source), array_agg(session_id),
            true, true
          ) FROM after_change;
        END IF;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_request_insert AFTER INSERT ON projected_requests
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      CREATE TRIGGER mark_stale_on_request_update AFTER UPDATE ON projected_requests
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      CREATE TRIGGER mark_stale_on_request_delete AFTER DELETE ON projected_requests
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      CREATE TRIGGER mark_stale_on_session_insert AFTER INSERT ON projected_sessions
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      CREATE TRIGGER mark_stale_on_session_update AFTER UPDATE ON projected_sessions
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      CREATE TRIGGER mark_stale_on_session_delete AFTER DELETE ON projected_sessions
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();
      -- A Session a delete was deriving again is shown again.
      CREATE TRIGGER mark_stale_on_rederived AFTER DELETE ON rederiving_sessions
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_requests_stale();

      -- Nothing derived from a deleted generation outlives it, so a Session a
      -- delete starts deriving again loses its stored rows with the delete.
      CREATE FUNCTION forget_rederiving_sessions() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM stored_session_stretches s USING after_change k
        WHERE (s.harness, s.system, s.source, s.session_id)
            = (k.harness, k.system, k.source, k.session_id);
        DELETE FROM stored_session_totals s USING after_change k
        WHERE (s.harness, s.system, s.source, s.session_id)
            = (k.harness, k.system, k.source, k.session_id);
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER forget_stored_on_rederiving AFTER INSERT ON rederiving_sessions
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION forget_rederiving_sessions();

      -- A process's window moves only at the earliest of its old and new
      -- start, end, and last sighting, or from its start when its start or
      -- directory changed; Sessions with no request after that keep their
      -- stretches.
      CREATE FUNCTION mark_changed_processes_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
          SELECT n.system, n.harness, min(
                   CASE WHEN o.started_at IS DISTINCT FROM n.started_at
                          OR o.cwd IS DISTINCT FROM n.cwd
                          OR o.system IS DISTINCT FROM n.system
                          OR o.harness IS DISTINCT FROM n.harness
                        THEN LEAST(o.started_at, n.started_at)
                        ELSE LEAST(o.last_seen_at, n.last_seen_at, o.ended_at, n.ended_at) END
                 ), NULL, true, false
          FROM before_change o JOIN after_change n ON n.id = o.id
          GROUP BY n.system, n.harness;
          INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
          SELECT o.system, o.harness, min(o.started_at), NULL, true, false
          FROM before_change o JOIN after_change n ON n.id = o.id
          WHERE (o.system, o.harness) IS DISTINCT FROM (n.system, n.harness)
          GROUP BY o.system, o.harness;
        ELSIF TG_OP = 'INSERT' THEN
          INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
          SELECT system, harness, min(started_at), NULL, true, false
          FROM after_change GROUP BY system, harness;
        ELSE
          INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
          SELECT system, harness, min(started_at), NULL, true, false
          FROM before_change GROUP BY system, harness;
        END IF;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_process_insert AFTER INSERT ON harness_processes
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_processes_stale();
      CREATE TRIGGER mark_stale_on_process_update AFTER UPDATE ON harness_processes
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_processes_stale();
      CREATE TRIGGER mark_stale_on_process_delete AFTER DELETE ON harness_processes
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_processes_stale();

      -- A reading links the stretches that hold it, so stored or pruned it
      -- changes only Sessions whose requests span its time. A rollup stands
      -- for readings anywhere in its 5 minutes.
      CREATE FUNCTION mark_read_samples_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
        SELECT p.system, p.harness, min(r.t), max(r.t), true, false
        FROM changed r JOIN harness_processes p ON p.id = r.process
        GROUP BY p.system, p.harness;
        RETURN NULL;
      END
      $$;
      CREATE FUNCTION mark_read_rollups_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
        SELECT p.system, p.harness, min(r.bucket), max(r.bucket) + interval '5 minutes', true, false
        FROM changed r JOIN harness_processes p ON p.id = r.process
        GROUP BY p.system, p.harness;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_reading_insert AFTER INSERT ON harness_process_samples
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_read_samples_stale();
      CREATE TRIGGER mark_stale_on_reading_delete AFTER DELETE ON harness_process_samples
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_read_samples_stale();
      CREATE TRIGGER mark_stale_on_process_rollup_insert AFTER INSERT ON harness_process_rollups
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_read_rollups_stale();
      CREATE TRIGGER mark_stale_on_process_rollup_delete AFTER DELETE ON harness_process_rollups
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_read_rollups_stale();

      -- A Vitals bucket bounds a missed end, and where candidates are looked
      -- for, only for the Sessions of its System up to the end of the next
      -- bucket it holds, or after it when it holds none.
      CREATE FUNCTION mark_vitals_buckets_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
        SELECT c.system, NULL, c.first, (
                 SELECT min(v.bucket) FROM vitals_rollups v
                 WHERE v.system = c.system AND v.bucket > c.last
               ) + interval '5 minutes', true, false
        FROM (
          SELECT system, min(bucket) AS first, max(bucket) AS last FROM changed GROUP BY system
        ) c;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_vitals_bucket_insert AFTER INSERT ON vitals_rollups
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_vitals_buckets_stale();
      CREATE TRIGGER mark_stale_on_vitals_bucket_delete AFTER DELETE ON vitals_rollups
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_vitals_buckets_stale();

      -- A price change reprices every Session's totals, and a parser switch
      -- changes every Session of its Harness.
      CREATE FUNCTION mark_priced_sessions_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
        VALUES (NULL, NULL, NULL, NULL, false, true);
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_price_change AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE
        ON model_prices
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE FUNCTION mark_parsed_sessions_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
        SELECT DISTINCT NULL::text, harness, NULL::timestamptz, NULL::timestamptz, true, true
        FROM changed;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_parser_insert AFTER INSERT ON current_parsers
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_parsed_sessions_stale();
      CREATE TRIGGER mark_stale_on_parser_update AFTER UPDATE ON current_parsers
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION mark_parsed_sessions_stale();

      -- Marks stale the Sessions each committed range covers, read now, and
      -- forgets the ranges. A range committed after this reads is kept for the
      -- next one.
      CREATE FUNCTION expand_stale_ranges() RETURNS void
      LANGUAGE sql AS $$
        WITH ranges AS (
          DELETE FROM stale_ranges RETURNING *
        ), covered AS (
          SELECT s.harness, s.system, s.source, s.session_id,
                 bool_or(r.stretches) AS stretches, bool_or(r.totals) AS totals
          FROM ranges r
          JOIN projected_sessions s
            ON (r.system IS NULL OR s.system = r.system)
           AND (r.harness IS NULL OR s.harness = r.harness)
           AND (r.since IS NULL OR s.last_request_at >= r.since - interval '10 minutes')
           AND (r.until IS NULL OR s.first_request_at <= r.until + interval '10 minutes')
          GROUP BY s.harness, s.system, s.source, s.session_id
        )
        INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals)
        SELECT harness, system, source, session_id, stretches, totals FROM covered
        ON CONFLICT (harness, system, source, session_id) DO UPDATE
        SET stretches = stale_sessions.stretches OR excluded.stretches,
            totals = stale_sessions.totals OR excluded.totals,
            attempts = 0
        WHERE (excluded.stretches AND NOT stale_sessions.stretches)
           OR (excluded.totals AND NOT stale_sessions.totals)
           OR stale_sessions.attempts > 0
      $$;

      -- The next stale Session to refresh, if any, leaving out the keys in
      -- skip, a JSON array: of those whose refresh failed fewest times, the one with the
      -- latest requests. One that failed 3 times is left until it is marked
      -- again.
      CREATE FUNCTION pick_stale_session(skip jsonb)
      RETURNS TABLE (harness text, system text, source text, session_id text)
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('heimdall-session-insight-refresh'));
        PERFORM expand_stale_ranges();
        RETURN QUERY
        SELECT x.harness, x.system, x.source, x.session_id FROM stale_sessions x
        WHERE x.attempts < 3
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(skip)
              AS k (harness text, system text, source text, session_id text)
            WHERE (k.harness, k.system, k.source, k.session_id)
                = (x.harness, x.system, x.source, x.session_id)
          )
        ORDER BY x.attempts, (
          SELECT max(s.last_request_at) FROM projected_sessions s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (x.harness, x.system, x.source, x.session_id)
        ) DESC NULLS LAST
        LIMIT 1;
      END
      $$;

      -- Stores what the computed_ views give for one stale Session, and says
      -- whether it did: not when another refresh holds it or has stored it.
      -- A Session marked again while this runs waits for it on the stale row,
      -- and so is refreshed again later.
      CREATE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        RETURN true;
      END
      $$;

      INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals)
      SELECT DISTINCT harness, system, source, session_id, true, true FROM projected_sessions;
    `,
    version: 21,
  },
  {
    // The refresh picks up to n stale Sessions per call, so draining a
    // backlog does not sort every stale Session again for each one.
    sql: `
      DROP FUNCTION pick_stale_session(jsonb);

      -- Up to n stale Sessions to refresh, leaving out the keys in skip, a
      -- JSON array: of those whose refresh failed fewest times, those with the
      -- latest requests first. One that failed 3 times is left until it is
      -- marked again.
      CREATE FUNCTION pick_stale_sessions(skip jsonb, n integer)
      RETURNS TABLE (harness text, system text, source text, session_id text)
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('heimdall-session-insight-refresh'));
        PERFORM expand_stale_ranges();
        RETURN QUERY
        WITH skipped AS MATERIALIZED (
          SELECT * FROM jsonb_to_recordset(skip)
            AS k (harness text, system text, source text, session_id text)
        )
        SELECT x.harness, x.system, x.source, x.session_id FROM stale_sessions x
        WHERE x.attempts < 3
          AND NOT EXISTS (
            SELECT 1 FROM skipped k
            WHERE (k.harness, k.system, k.source, k.session_id)
                = (x.harness, x.system, x.source, x.session_id)
          )
        ORDER BY x.attempts, (
          SELECT max(s.last_request_at) FROM projected_sessions s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (x.harness, x.system, x.source, x.session_id)
        ) DESC NULLS LAST
        LIMIT n;
      END
      $$;
    `,
    version: 22,
  },
  {
    // Legacy occurrences retain their identity and evidence. Their assigned
    // levels are marked as backfilled, since no levels were observed then.
    sql: `
      ALTER TABLE conditions ADD COLUMN level text;
      UPDATE conditions SET level = CASE
        WHEN kind IN ('drift', 'job_overdue') THEN 'warning'
        ELSE 'alert'
      END;
      ALTER TABLE conditions ALTER COLUMN level SET NOT NULL;
      ALTER TABLE conditions ADD CHECK (level IN ('note', 'warning', 'alert'));

      CREATE TABLE condition_transitions (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        condition bigint NOT NULL REFERENCES conditions (id),
        action text NOT NULL CHECK (action IN ('raised', 'level_changed', 'cleared')),
        level text NOT NULL CHECK (level IN ('note', 'warning', 'alert')),
        previous_level text CHECK (previous_level IN ('note', 'warning', 'alert')),
        at timestamptz NOT NULL,
        reason text NOT NULL,
        backfilled boolean NOT NULL DEFAULT false,
        CHECK ((action = 'level_changed') = (previous_level IS NOT NULL)),
        CHECK (previous_level IS NULL OR previous_level <> level)
      );
      CREATE INDEX condition_transitions_by_condition ON condition_transitions (condition, id);

      INSERT INTO condition_transitions (condition, action, level, at, reason, backfilled)
      SELECT id, 'raised', level, raised_at, raised_reason, true
      FROM conditions ORDER BY id;
      INSERT INTO condition_transitions (condition, action, level, at, reason, backfilled)
      SELECT id, 'cleared', level, GREATEST(raised_at, cleared_at), latest_reason, true
      FROM conditions WHERE cleared_at IS NOT NULL ORDER BY id;
    `,
    version: 23,
  },
  {
    sql: `
      ALTER TABLE vitals_samples ADD COLUMN memory_pressure text
        CHECK (memory_pressure IN ('normal', 'warning', 'critical'));
      ALTER TABLE vitals_samples ADD COLUMN collector_platform text
        CHECK (collector_platform IN ('darwin', 'linux'));
      CREATE TABLE load_evaluations (
        system text PRIMARY KEY REFERENCES systems (name),
        through timestamptz NOT NULL,
        dirty_from timestamptz,
        pending_from timestamptz,
        cpu_known boolean NOT NULL DEFAULT false,
        memory_known boolean NOT NULL DEFAULT false
      );
      CREATE TABLE load_episode_samples (
        condition bigint PRIMARY KEY REFERENCES conditions (id),
        sample_from timestamptz NOT NULL,
        sample_until timestamptz NOT NULL,
        CHECK (sample_until >= sample_from)
      );
    `,
    version: 24,
  },
  {
    sql: `
      ALTER TABLE vitals_samples ADD COLUMN processes jsonb;
      CREATE TABLE hot_process_evaluations (
        system text PRIMARY KEY REFERENCES systems (name),
        through timestamptz NOT NULL,
        dirty_from timestamptz,
        pending_from timestamptz,
        coverage jsonb NOT NULL DEFAULT '{}',
        limits jsonb NOT NULL
      );
    `,
    version: 25,
  },
  {
    sql: `
      CREATE TABLE update_managers (
        system text NOT NULL REFERENCES systems (name),
        manager text NOT NULL,
        installation text NOT NULL,
        observed_at timestamptz NOT NULL,
        observation jsonb NOT NULL,
        withdrawn boolean NOT NULL DEFAULT false,
        PRIMARY KEY (system, manager, installation)
      );
      CREATE TABLE update_subjects (
        system text NOT NULL REFERENCES systems (name),
        subject text NOT NULL,
        manager text NOT NULL,
        installation text NOT NULL,
        name text NOT NULL,
        first_seen_at timestamptz NOT NULL,
        security_since timestamptz,
        observed_at timestamptz NOT NULL,
        pending_update jsonb NOT NULL,
        PRIMARY KEY (system, subject)
      );
      CREATE TABLE reboot_observations (
        system text PRIMARY KEY REFERENCES systems (name),
        observed_at timestamptz NOT NULL,
        observation jsonb NOT NULL,
        withdrawn boolean NOT NULL DEFAULT false,
        first_required_at timestamptz
      );
    `,
    version: 26,
  },
  {
    // Existing cursors need one replay before their judgment can be cached.
    sql: `ALTER TABLE load_evaluations ADD COLUMN fingerprint jsonb;`,
    version: 27,
  },
  {
    // Cached hot-process judgments must also depend on old or fresh evidence.
    sql: `
      ALTER TABLE hot_process_evaluations RENAME COLUMN limits TO fingerprint;
      ALTER TABLE hot_process_evaluations ALTER COLUMN fingerprint DROP NOT NULL;
      UPDATE hot_process_evaluations SET fingerprint = NULL;
    `,
    version: 28,
  },
  {
    // The limits the Hub judges by, for readers that cannot see hub.toml. The
    // fleet defaults are the row with an empty system; a System with an
    // override has its own row, merged with those defaults.
    sql: `
      CREATE TABLE condition_limits (
        system text PRIMARY KEY,
        limits jsonb NOT NULL
      );
    `,
    version: 29,
  },
  {
    // One pending_update Condition per System and package source replaces one
    // per package. In each group of open per-package occurrences the earliest
    // stays open under the source's subject at the group's worst level, and
    // the others close. A closing time is never earlier than an occurrence's
    // last transition. Cleared occurrences keep their subjects.
    sql: `
      CREATE TEMP TABLE merged_updates ON COMMIT DROP AS
      WITH open AS (
        SELECT c.id, c.system, c.level, c.raised_at,
               '[' || to_json(p.subject ->> 0)::text || ',' ||
                      to_json(p.subject ->> 1)::text || ']' AS source,
               GREATEST(now(), c.raised_at, (
                 SELECT max(t.at) FROM condition_transitions t WHERE t.condition = c.id
               )) AS at
        FROM conditions c
        CROSS JOIN LATERAL (
          SELECT CASE WHEN c.kind = 'pending_update' THEN c.subject::jsonb END AS subject
        ) p
        WHERE c.kind = 'pending_update' AND c.cleared_at IS NULL
          AND CASE WHEN jsonb_typeof(p.subject) = 'array'
                   THEN jsonb_array_length(p.subject) END = 3
      )
      SELECT id, system, level, source, at,
             id = first_value(id) OVER (
               PARTITION BY system, source ORDER BY raised_at, id
             ) AS survivor,
             CASE max(CASE level WHEN 'alert' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END)
               OVER (PARTITION BY system, source)
               WHEN 3 THEN 'alert' WHEN 2 THEN 'warning' ELSE 'note'
             END AS worst
      FROM open;

      INSERT INTO condition_transitions (condition, action, level, at, reason)
      SELECT id, 'cleared', level, at, 'Merged into one Condition for its package source.'
      FROM merged_updates WHERE NOT survivor ORDER BY id;
      UPDATE conditions c SET cleared_at = m.at
      FROM merged_updates m WHERE c.id = m.id AND NOT m.survivor;

      INSERT INTO condition_transitions (condition, action, level, previous_level, at, reason)
      SELECT id, 'level_changed', worst, level, at,
             'Merged with the other pending updates of its package source.'
      FROM merged_updates WHERE survivor AND worst <> level ORDER BY id;
      UPDATE conditions c SET subject = m.source, level = m.worst,
        latest_reason = CASE WHEN m.worst <> m.level
          THEN 'Merged with the other pending updates of its package source.'
          ELSE 'Merged into one Condition for its package source.' END
      FROM merged_updates m WHERE c.id = m.id AND m.survivor;
    `,
    version: 30,
  },
  {
    // The repository a Harness process's working directory belongs to, as the
    // Collector read it from the System's repository pointer files, and the
    // Session's own `repository`: that of the most recent process on its
    // System, in the directory the Session ended in, that reported one. The
    // process views carry the process's own. The lookup's index keys on a hash
    // of the working directory, as transcript paths do, so a path of any length
    // the Report allows fits a btree entry. `CREATE OR REPLACE VIEW` appends
    // the column and keeps the views built on these; it resets a view's
    // options, so the barrier is set again.
    sql: `
      ALTER TABLE harness_processes ADD COLUMN repository text;
      CREATE INDEX harness_processes_by_cwd
        ON harness_processes (system, md5(cwd), started_at DESC)
        WHERE repository IS NOT NULL;

      CREATE OR REPLACE VIEW insight.sessions WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version,
             (
               -- md5(cwd) is what lets harness_processes_by_cwd serve the lookup.
               SELECT p.repository FROM harness_processes p
               WHERE p.system = s.system AND md5(p.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND p.cwd = COALESCE(s.last_cwd, s.first_cwd) AND p.repository IS NOT NULL
               ORDER BY p.started_at DESC, p.id DESC
               LIMIT 1
             ) AS repository
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.session_id = s.session_id
      );

      CREATE OR REPLACE VIEW insight.harness_processes WITH (security_barrier = true) AS
      SELECT w.system, w.harness, w.id AS process_id, w.pid, w.started_at, w.ended_at,
             w.end_missed, w.cwd, p.peak_rss_bytes, w.last_seen_at,
             NULLIF(w.may_until, 'infinity') AS may_have_run_until, p.repository
      FROM harness_process_windows w JOIN harness_processes p ON p.id = w.id;

      CREATE OR REPLACE VIEW insight.vitals_processes WITH (security_barrier = true) AS
      SELECT i.system, i.t, p.harness, p.id AS process_id, p.pid, p.cwd,
             p.started_at AS process_started_at,
             r.t AS read_at, r.cpu_micros, r.rss_bytes,
             ((r.cpu_micros - prev.cpu_micros) / extract(epoch FROM r.t - prev.t) / 1e6)
               ::double precision AS cpu_cores, p.repository
      FROM vitals_intervals i
      JOIN harness_processes p
        ON p.system = i.system
       AND tstzrange(p.started_at, CASE WHEN p.ended_at IS NULL THEN 'infinity'::timestamptz
                                        ELSE GREATEST(p.started_at, p.ended_at) END, '[]') @> i.t
      LEFT JOIN LATERAL (
        SELECT x.t, x.cpu_micros, x.rss_bytes FROM harness_process_samples x
        WHERE x.process = p.id AND x.t <= i.t AND x.t > i.since
        ORDER BY x.t DESC LIMIT 1
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT x.t, x.cpu_micros FROM harness_process_samples x
        WHERE x.process = p.id AND x.t < r.t
        ORDER BY x.t DESC LIMIT 1
      ) prev ON true;
    `,
    version: 31,
  },
  {
    // Each Session's totals split by model are stored too, so the Agents view
    // reads a model's cost for a whole period by index instead of pricing every
    // request again. computed_session_model_totals holds the rules:
    // the same per-request sums as computed_session_totals, grouped by Session
    // and model, for the Sessions insight.sessions lists. They depend on exactly
    // what the totals do, so the triggers that mark a Session's totals stale
    // cover them, and the refresh replaces both in one transaction. Every
    // Session that has stored totals gets its model totals here, from the same
    // rules, so the two are present together. A Session already waiting on a
    // refresh keeps its mark; until it refreshes, its model totals are current
    // while its stored totals are not, as for any stale Session. The fill
    // reads the whole archive, so it may outlast the connection's timeout.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE VIEW computed_session_model_totals WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, r.model,
             count(r.request_id)::bigint AS requests,
             sum(r.cost_usd) AS priced_cost_usd,
             (count(r.request_id) FILTER (WHERE r.cost_usd IS NULL))::bigint AS unpriced_requests
      FROM insight.sessions s
      JOIN insight.requests r
        ON r.harness = s.harness AND r.system = s.system AND r.source = s.source
       AND r.session_id = s.session_id
      GROUP BY s.harness, s.system, s.source, s.session_id, r.model;

      CREATE TABLE stored_session_model_totals (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        model text NOT NULL,
        requests bigint NOT NULL,
        priced_cost_usd numeric,
        unpriced_requests bigint NOT NULL,
        PRIMARY KEY (harness, system, source, session_id, model)
      );

      CREATE VIEW insight.session_model_totals WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.model, s.requests,
             s.priced_cost_usd, s.unpriced_requests
      FROM stored_session_model_totals s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      CREATE OR REPLACE FUNCTION forget_rederiving_sessions() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        DELETE FROM stored_session_stretches s USING after_change k
        WHERE (s.harness, s.system, s.source, s.session_id)
            = (k.harness, k.system, k.source, k.session_id);
        DELETE FROM stored_session_totals s USING after_change k
        WHERE (s.harness, s.system, s.source, s.session_id)
            = (k.harness, k.system, k.source, k.session_id);
        DELETE FROM stored_session_model_totals s USING after_change k
        WHERE (s.harness, s.system, s.source, s.session_id)
            = (k.harness, k.system, k.source, k.session_id);
        RETURN NULL;
      END
      $$;

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        RETURN true;
      END
      $$;

      INSERT INTO stored_session_model_totals
      SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
             c.priced_cost_usd, c.unpriced_requests
      FROM computed_session_model_totals c
      JOIN stored_session_totals t
        ON (t.harness, t.system, t.source, t.session_id)
         = (c.harness, c.system, c.source, c.session_id);

      -- A stored Session insight.sessions does not list now, such as one whose
      -- Harness's parser just switched, has no model totals to fill; the next
      -- refresh settles both.
      SELECT mark_sessions_stale(array_agg(t.harness), array_agg(t.system),
                                 array_agg(t.source), array_agg(t.session_id), false, true)
      FROM stored_session_totals t
      WHERE NOT EXISTS (
        SELECT 1 FROM stored_session_model_totals m
        WHERE (m.harness, m.system, m.source, m.session_id)
            = (t.harness, t.system, t.source, t.session_id)
      );
    `,
    version: 32,
  },
  {
    // How far a System's clock was from the Hub's when its latest Report
    // arrived: the Report's sent time minus the Hub's clock at arrival, in
    // milliseconds, and that arrival time. Only the latest is kept; the clock
    // skew Condition judges it. A System that has sent no Report since has
    // neither.
    sql: `
      ALTER TABLE systems
        ADD COLUMN clock_offset_ms bigint,
        ADD COLUMN clock_offset_at timestamptz;
    `,
    version: 33,
  },
  {
    // The Hub's deliveries: one row per Condition identity's time at
    // alert, from the push until it closes with its recovered message, or
    // without one when its System is unpaired. `alert_since` is when the
    // identity reached alert, and `pushed_at` when the push went out. An open
    // delivery has no `closed_at`, and an identity has at most one.
    sql: `
      CREATE TABLE deliveries (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        system text NOT NULL REFERENCES systems (name),
        kind text NOT NULL,
        subject text NOT NULL,
        alert_since timestamptz NOT NULL,
        pushed_at timestamptz NOT NULL,
        closed_at timestamptz
      );
      CREATE UNIQUE INDEX deliveries_open ON deliveries (system, kind, subject)
        WHERE closed_at IS NULL;
    `,
    version: 34,
  },
  {
    // The Hub's delivery status, one row that holds when the current
    // run of failed sends began: the first failure since the last successful
    // send. `failing_since` is null while sends succeed, and the dashboard
    // shows delivery failing once a run is old enough. The key is always true,
    // so the table cannot hold a second row.
    sql: `
      CREATE TABLE delivery_status (
        only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
        failing_since timestamptz
      );
      INSERT INTO delivery_status DEFAULT VALUES;
    `,
    version: 35,
  },
  {
    // Silences: a time-boxed hold on delivery for one System, set
    // and cleared by the Hub's command line. A System is silenced while `until`
    // is in the future; a silence that has passed holds nothing and is replaced
    // by the next one. Unpairing a System ends its silence. A silence never
    // hides a Condition.
    sql: `
      CREATE TABLE silences (
        system text PRIMARY KEY REFERENCES paired_systems (system) ON DELETE CASCADE,
        until timestamptz NOT NULL,
        created_at timestamptz NOT NULL
      );
    `,
    version: 36,
  },
  {
    // When the Hub has been listening since, one row: `heard_at` is the latest
    // time any Hub recorded that it listens, and `listening_since` when it last
    // began to after an outage. Stale System does not count the time before
    // it. Both are null until a Hub records it. The key is always true, so the
    // table cannot hold a second row.
    sql: `
      CREATE TABLE hub_listening (
        only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
        listening_since timestamptz,
        heard_at timestamptz
      );
      INSERT INTO hub_listening DEFAULT VALUES;
    `,
    version: 37,
  },
  {
    // A System's transcripts name it without needing its row, so purging a
    // System can keep them, and the Session insight derived from them, after
    // its row is gone. A System paired again under the name gets a new row.
    sql: `
      ALTER TABLE transcript_generations DROP CONSTRAINT transcript_generations_system_fkey;
      ALTER TABLE transcript_source_harnesses DROP CONSTRAINT transcript_source_harnesses_system_fkey;
    `,
    version: 38,
  },
  {
    // The Collector's whole view of each Service stop, ordered by
    // Report sent time. The primary key also serves the per-System evaluator.
    sql: `
      CREATE TABLE service_stops (
        system text NOT NULL REFERENCES systems (name),
        service text NOT NULL,
        stopped_at timestamptz NOT NULL,
        started_at timestamptz,
        ongoing boolean NOT NULL,
        restarts integer NOT NULL,
        result text,
        exit_status integer,
        sent_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL,
        PRIMARY KEY (system, service, stopped_at)
      );
      CREATE INDEX service_stops_ended ON service_stops (stopped_at) WHERE NOT ongoing;
    `,
    version: 39,
  },
  {
    // Each change of a Service's derived installed version and upstream, from
    // when the Hub first saw it. Null means unknown; the latest row
    // is the current value.
    sql: `
      CREATE TABLE service_versions (
        system text NOT NULL REFERENCES systems (name),
        service text NOT NULL,
        version text,
        upstream text,
        first_seen_at timestamptz NOT NULL,
        PRIMARY KEY (system, service, first_seen_at)
      );
    `,
    version: 40,
  },
  {
    // What the Hub's latest check of each GitHub, npm, or OCI upstream found.
    // `releases` maps each channel's label, '' for unlabelled, to
    // the newest release the latest successful check listed; null until one
    // succeeds. A failed check keeps it and records `failure`; a success
    // clears that. `upstream_releases` keeps when each of those newest
    // releases was first found, after the upstream withdraws it too.
    sql: `
      CREATE TABLE upstream_checks (
        upstream text PRIMARY KEY,
        releases jsonb,
        checked_at timestamptz NOT NULL,
        succeeded_at timestamptz,
        failure text,
        next_check_at timestamptz NOT NULL
      );
      CREATE TABLE upstream_releases (
        upstream text NOT NULL REFERENCES upstream_checks (upstream),
        version text NOT NULL,
        first_found_at timestamptz NOT NULL,
        PRIMARY KEY (upstream, version)
      );
    `,
    version: 41,
  },
  {
    // Finds stored stretches by their end, so a reader picks the Sessions with
    // a request since a time from the stretches ending after it, instead of
    // grouping every stretch by Session, and the newest request is the index's
    // last entry. It holds each stretch's Session, so picking them reads the
    // index alone. Building it over a year of 240,000 stretches takes about
    // 0.15 seconds, well inside the statement timeout.
    sql: `
      CREATE INDEX stored_session_stretches_by_end ON stored_session_stretches (ended_at)
        INCLUDE (harness, system, source, session_id);
    `,
    version: 42,
  },
  {
    // The dashboard's Activity reads transitions, deliveries, and Service
    // stops over a window of at most 30 days, so each window is found by time
    // through an index, and a read costs what the window holds rather than
    // every row ever kept. The stops index covers ongoing stops too, so it
    // replaces the one that held ended stops alone for retention. Service
    // versions get their own time index, since their primary key leads with
    // the System and Service, so a fleet-wide window would read it whole.
    // `recovered_at` is when a delivery's recovered message went out; a
    // delivery closed without one, as unpairing does, has none. Before this
    // column the Hub kept no such record, so a delivery closed earlier counts
    // as recovered when its System is paired now, which is how the dashboard
    // read it until then.
    sql: `
      CREATE INDEX condition_transitions_by_time ON condition_transitions (at);
      CREATE INDEX deliveries_by_push ON deliveries (pushed_at);
      DROP INDEX service_stops_ended;
      CREATE INDEX service_stops_by_stop ON service_stops (stopped_at);
      CREATE INDEX service_versions_by_time ON service_versions (first_seen_at);
      ALTER TABLE deliveries ADD COLUMN recovered_at timestamptz;
      UPDATE deliveries d SET recovered_at = closed_at
      WHERE closed_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM paired_systems p WHERE p.system = d.system);
    `,
    version: 43,
  },
  {
    // Every run of a job the Collector sent, as the job recorded it.
    // The primary key leads with System and job, so a job's latest runs are one
    // index range, and a run sent again lands on its row. The index on the start
    // finds runs old enough to prune without reading the rest.
    sql: `
      CREATE TABLE job_runs (
        system text NOT NULL REFERENCES systems (name),
        job text NOT NULL,
        started_at timestamptz NOT NULL,
        finished_at timestamptz NOT NULL,
        exit_status integer NOT NULL,
        output_file text,
        output_size_bytes bigint,
        sent_at timestamptz NOT NULL,
        received_at timestamptz NOT NULL,
        PRIMARY KEY (system, job, started_at)
      );
      CREATE INDEX job_runs_started ON job_runs (started_at);
    `,
    version: 44,
  },
  {
    // Older Collectors leave the logical CPU count unknown.
    sql: `ALTER TABLE systems ADD COLUMN cpu_cores integer, ADD COLUMN cpu_cores_at timestamptz;`,
    version: 45,
  },
  {
    // Hub runtime facts only; delivery destinations and credentials stay in configuration.
    sql: `
      CREATE TABLE hub_status (
        only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
        version text NOT NULL,
        started_at timestamptz NOT NULL,
        delivery_configured boolean NOT NULL,
        last_runs jsonb NOT NULL DEFAULT '{}'::jsonb
      );
    `,
    version: 46,
  },
  {
    // A package source the Collector stopped reporting is retired: withdrawn
    // like an unpaired System's, but an observation no newer than the pass
    // that retired it cannot store it again, and its census gives no Service
    // a version (HMD-284).
    sql: `ALTER TABLE update_managers ADD COLUMN retired boolean NOT NULL DEFAULT false;`,
    version: 47,
  },
  {
    // Prices fetched from a public price list live beside the
    // bundled and configured ones, in a table only a fetch writes, so `serve`
    // replacing `model_prices` whole never touches them. A fetch adds dated
    // rows and never changes an earlier day's, so the key has no source.
    // insight.requests now chooses, of the rows in force for a request, the
    // highest tier its prompt reaches, then within that tier the first source
    // with a row, configured, fetched, then bundled, and within the source the
    // latest `valid_from`: so a configured row wins in its tier over rows of
    // any date from the other sources. The view inlines the union, since it
    // may call only functions that read no table: it reads the tables with its
    // owner's rights, and a function would read them with the insight
    // reader's. A write to the new table marks every Session's totals stale,
    // as one to `model_prices` does, and the new order can change which price
    // applies, so this marks them too.
    sql: `
      CREATE TABLE fetched_model_prices (
        model text NOT NULL,
        valid_from timestamptz NOT NULL,
        input_per_mtok numeric NOT NULL CHECK (input_per_mtok >= 0),
        output_per_mtok numeric NOT NULL CHECK (output_per_mtok >= 0),
        cache_read_per_mtok numeric CHECK (cache_read_per_mtok >= 0),
        cache_write_5m_per_mtok numeric CHECK (cache_write_5m_per_mtok >= 0),
        cache_write_1h_per_mtok numeric CHECK (cache_write_1h_per_mtok >= 0),
        context_window bigint NOT NULL CHECK (context_window > 0),
        min_prompt_tokens bigint NOT NULL DEFAULT 0 CHECK (min_prompt_tokens >= 0),
        PRIMARY KEY (model, valid_from, min_prompt_tokens)
      );
      CREATE TRIGGER mark_stale_on_fetched_price_change
        AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON fetched_model_prices
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();

      CREATE OR REPLACE VIEW insight.requests WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
               + price_tokens(r.output_tokens, price.output_per_mtok)
               + price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
               + price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                              price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cost_usd,
             COALESCE(r.context_window, price.context_window) AS context_window,
             (r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)::numeric * 100
               / COALESCE(r.context_window, price.context_window) AS context_fill_percent,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
             END AS input_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.output_tokens, price.output_per_mtok)
             END AS output_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
             END AS cache_read_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                            price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cache_write_cost_usd
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      LEFT JOIN LATERAL (
        SELECT p.*
        FROM (
          SELECT m.model, m.valid_from, m.input_per_mtok, m.output_per_mtok, m.cache_read_per_mtok,
                 m.cache_write_5m_per_mtok, m.cache_write_1h_per_mtok, m.context_window,
                 m.min_prompt_tokens, CASE WHEN m.source = 'configured' THEN 0 ELSE 2 END AS rank
          FROM model_prices m
          UNION ALL
          SELECT f.model, f.valid_from, f.input_per_mtok, f.output_per_mtok, f.cache_read_per_mtok,
                 f.cache_write_5m_per_mtok, f.cache_write_1h_per_mtok, f.context_window,
                 f.min_prompt_tokens, 1 AS rank
          FROM fetched_model_prices f
        ) p
        WHERE p.model = regexp_replace(r.model, '-[0-9]{8}$', '') AND p.valid_from <= r.at
          AND p.min_prompt_tokens <= r.input_tokens + r.cache_read_tokens + r.cache_write_tokens
        ORDER BY p.min_prompt_tokens DESC, p.rank, p.valid_from DESC
        LIMIT 1
      ) price ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );

      INSERT INTO stale_ranges (system, harness, since, until, stretches, totals)
      VALUES (NULL, NULL, NULL, NULL, false, true);
    `,
    version: 48,
  },
  {
    // Orders price fetches by when they started, with no clock: each fetch
    // takes the sequence's next number before it waits on the network, and the
    // table keeps the number of the latest fetch whose list was applied. A
    // fetch with a lower number that applies later is skipped instead of
    // replacing a newer list. One row, once a fetch has applied. A
    // write marks no totals stale: it changes no price.
    sql: `
      CREATE SEQUENCE fetched_price_fetches;
      CREATE TABLE fetched_price_applies (
        only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
        last_fetch bigint NOT NULL
      );
    `,
    version: 49,
  },
  {
    // A conversation's role, review seat, and launching Session, parsed from
    // its opening messages, and where its role came from. The
    // opening's time, whether its first response arrived, and its generation
    // order the openings of a conversation's generations, so the earliest
    // wins. Both parsers' versions move with this, so the rebuild fills them.
    // `CREATE OR REPLACE VIEW` appends the columns and keeps the views built on
    // these; it resets a view's options, so the barrier is set again.
    sql: `
      ALTER TABLE projected_sessions
        ADD COLUMN role text,
        ADD COLUMN seat text,
        ADD COLUMN launching_session_id text,
        ADD COLUMN role_source text CHECK (role_source IN ('tag', 'preamble')),
        ADD COLUMN opening_at timestamptz,
        ADD COLUMN opening_closed boolean,
        ADD COLUMN opening_generation bigint;
      ALTER TABLE projected_subagents
        ADD COLUMN role text,
        ADD COLUMN seat text,
        ADD COLUMN launching_session_id text,
        ADD COLUMN role_source text CHECK (role_source IN ('tag', 'preamble')),
        ADD COLUMN opening_at timestamptz,
        ADD COLUMN opening_closed boolean,
        ADD COLUMN opening_generation bigint;

      CREATE OR REPLACE VIEW insight.sessions WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version,
             (
               -- md5(cwd) is what lets harness_processes_by_cwd serve the lookup.
               SELECT p.repository FROM harness_processes p
               WHERE p.system = s.system AND md5(p.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND p.cwd = COALESCE(s.last_cwd, s.first_cwd) AND p.repository IS NOT NULL
               ORDER BY p.started_at DESC, p.id DESC
               LIMIT 1
             ) AS repository,
             s.role, s.seat, s.launching_session_id, s.role_source
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.session_id = s.session_id
      );

      CREATE OR REPLACE VIEW insight.subagents WITH (security_barrier = true) AS
      SELECT a.harness, a.system, a.source, a.session_id, a.agent_id,
             COALESCE(a.parent_agent_id, spawn.agent_id) AS parent_agent_id,
             a.agent_type, a.depth, a.tool_use_id, a.workflow_run, a.workflow_phase,
             a.path, a.started_at, a.ended_at, a.parser_version,
             a.role, a.seat, a.launching_session_id, a.role_source
      FROM projected_subagents a
      JOIN current_parsers c ON c.harness = a.harness AND c.version = a.parser_version
      LEFT JOIN projected_tool_calls spawn
        ON spawn.harness = a.harness AND spawn.parser_version = a.parser_version
       AND spawn.system = a.system AND spawn.source = a.source AND spawn.call_id = a.tool_use_id
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = a.harness AND x.system = a.system AND x.source = a.source
          AND x.session_id = a.session_id
      );
    `,
    version: 50,
  },
  {
    // Resolves each launching Session id to the Session it names, and reads
    // the tree of Sessions under one root and its total from the stored
    // totals. Computed on read: a parent that arrives later, or a
    // delete, changes them with no trigger. The id matches a held Session on
    // any Harness, System, or source, or a Codex subagent's thread, which
    // belongs to its held Session. Anything but exactly one other Session
    // leaves the parent unresolved, with the raw id kept. A tree is read for
    // one root at a time, walking down by launching id, so its cost follows
    // the tree, not the Sessions held.
    sql: `
      CREATE INDEX projected_sessions_by_session_id ON projected_sessions (session_id);
      CREATE INDEX projected_sessions_by_launching_session
        ON projected_sessions (launching_session_id);
      -- Only a Codex subagent's thread is a Session a launching id can name.
      CREATE INDEX projected_subagents_by_agent_id ON projected_subagents (agent_id)
        WHERE harness = 'codex';

      CREATE VIEW insight.session_parents WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.launching_session_id,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.harness END AS parent_harness,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.system END AS parent_system,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.source END AS parent_source,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.session_id END AS parent_session_id,
             CASE
               WHEN m.matches = 0 THEN 'unmatched'
               WHEN m.matches > 1 THEN 'ambiguous'
               WHEN m.is_self THEN 'self'
               ELSE 'resolved'
             END AS parent_state
      FROM insight.sessions s
      CROSS JOIN LATERAL (
        SELECT count(*) AS matches,
               COALESCE(bool_and((c.harness, c.system, c.source, c.session_id)
                 = (s.harness, s.system, s.source, s.session_id)), false) AS is_self,
               min(c.harness) AS harness, min(c.system) AS system, min(c.source) AS source,
               min(c.session_id) AS session_id
        FROM (
          SELECT x.harness, x.system, x.source, x.session_id
          FROM insight.sessions x WHERE x.session_id = s.launching_session_id
          UNION
          SELECT x.harness, x.system, x.source, x.session_id
          FROM insight.subagents a
          -- OFFSET 0 keeps the planner from hash-joining every Session held
          -- to the subagent; the subagent's own Session is read by its key.
          CROSS JOIN LATERAL (
            SELECT y.harness, y.system, y.source, y.session_id
            FROM insight.sessions y
            WHERE (y.harness, y.system, y.source, y.session_id)
                = (a.harness, a.system, a.source, a.session_id)
            OFFSET 0
          ) x
          WHERE a.harness = 'codex' AND a.agent_id = s.launching_session_id
        ) c
      ) m
      WHERE s.launching_session_id IS NOT NULL;

      -- The tree under one Session: the root first, then every Session whose
      -- parent resolves to a member, with that member's key and its depth
      -- below the root. A member's children are found by their launching id,
      -- which names the member or one of its Codex subagents' threads. A
      -- Session has one parent, so the walk reaches each member once; only
      -- the root can come round again in a cycle, and it is not followed.
      CREATE FUNCTION insight.session_tree(
        root_harness text, root_system text, root_source text, root_session_id text
      ) RETURNS TABLE (
        harness text, system text, source text, session_id text,
        parent_harness text, parent_system text, parent_source text, parent_session_id text,
        depth integer
      )
      LANGUAGE sql STABLE SET jit = off AS $$
        WITH RECURSIVE members AS (
          SELECT s.harness, s.system, s.source, s.session_id,
                 NULL::text AS parent_harness, NULL::text AS parent_system,
                 NULL::text AS parent_source, NULL::text AS parent_session_id, 0 AS depth
          FROM insight.sessions s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (root_harness, root_system, root_source, root_session_id)
          UNION ALL
          SELECT c.harness, c.system, c.source, c.session_id,
                 m.harness, m.system, m.source, m.session_id, m.depth + 1
          FROM members m
          CROSS JOIN LATERAL (
            SELECT x.harness, x.system, x.source, x.session_id
            FROM insight.sessions x WHERE x.launching_session_id = m.session_id
            UNION
            SELECT x.harness, x.system, x.source, x.session_id
            FROM insight.subagents a
            -- OFFSET 0 keeps the planner from flattening this into a hash join
            -- that scans every Session held; as a lateral lookup it reads
            -- projected_sessions_by_launching_session once per subagent.
            CROSS JOIN LATERAL (
              SELECT y.harness, y.system, y.source, y.session_id
              FROM insight.sessions y WHERE y.launching_session_id = a.agent_id
              OFFSET 0
            ) x
            WHERE a.harness = 'codex'
              AND (a.harness, a.system, a.source, a.session_id)
                = (m.harness, m.system, m.source, m.session_id)
          ) c
          -- The limit keeps the planner from flattening the view into a join
          -- that resolves every Session held, so it resolves the candidate alone.
          CROSS JOIN LATERAL (
            SELECT 1 FROM insight.session_parents p
            WHERE (p.harness, p.system, p.source, p.session_id)
                = (c.harness, c.system, c.source, c.session_id)
              AND p.parent_state = 'resolved'
              AND (p.parent_harness, p.parent_system, p.parent_source, p.parent_session_id)
                = (m.harness, m.system, m.source, m.session_id)
            LIMIT 1
          ) p
          WHERE (c.harness, c.system, c.source, c.session_id)
             <> (root_harness, root_system, root_source, root_session_id)
        )
        SELECT * FROM members ORDER BY depth
      $$;

      -- One tree's total from its members' stored totals. A Session the Hub
      -- does not hold has no tree and no row.
      CREATE FUNCTION insight.session_tree_total(
        root_harness text, root_system text, root_source text, root_session_id text
      ) RETURNS TABLE (
        sessions bigint, missing_sessions bigint, requests bigint, input_tokens bigint,
        output_tokens bigint, reasoning_tokens bigint, cache_read_tokens bigint,
        cache_write_tokens bigint, cost_usd numeric, priced_cost_usd numeric,
        unpriced_requests bigint
      )
      LANGUAGE sql STABLE SET jit = off AS $$
        SELECT count(*),
               count(*) FILTER (WHERE t.session_id IS NULL),
               COALESCE(sum(t.requests), 0)::bigint,
               COALESCE(sum(t.input_tokens), 0)::bigint,
               COALESCE(sum(t.output_tokens), 0)::bigint,
               sum(t.reasoning_tokens)::bigint,
               COALESCE(sum(t.cache_read_tokens), 0)::bigint,
               COALESCE(sum(t.cache_write_tokens), 0)::bigint,
               CASE
                 WHEN count(*) FILTER (WHERE t.session_id IS NULL) = 0
                  AND COALESCE(sum(t.unpriced_requests), 0) = 0
                 THEN COALESCE(sum(t.priced_cost_usd), 0)
               END,
               sum(t.priced_cost_usd),
               COALESCE(sum(t.unpriced_requests), 0)::bigint
        FROM insight.session_tree(root_harness, root_system, root_source, root_session_id) m
        -- A member has one totals row. The limit keeps the planner from
        -- flattening this into a join against every Session's totals, so
        -- each member's are read by its key.
        LEFT JOIN LATERAL (
          SELECT * FROM insight.session_totals t
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (m.harness, m.system, m.source, m.session_id)
          LIMIT 1
        ) t ON true
        HAVING count(*) > 0
      $$;
    `,
    version: 51,
  },
  {
    // Read the effective role through the conversation views and refresh the
    // split in the same transaction as the other stored totals.
    // The views compute the role when read; each subagent row stores the
    // conversation that spawned it, so the walk reads its parents with the
    // rows. Every Session that has stored totals gets its split here, one
    // Session at a time, as the refresh computes it; a Session
    // without them gets its split at its first refresh. A Session already
    // waiting on a refresh keeps its mark, and its split is computed from
    // current facts, so it can differ from its stored totals until the next
    // refresh makes them agree, as for the per-model totals in migration 31.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE OR REPLACE VIEW insight.sessions WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version,
             (
               -- md5(cwd) is what lets harness_processes_by_cwd serve the lookup.
               SELECT p.repository FROM harness_processes p
               WHERE p.system = s.system AND md5(p.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND p.cwd = COALESCE(s.last_cwd, s.first_cwd) AND p.repository IS NOT NULL
               ORDER BY p.started_at DESC, p.id DESC
               LIMIT 1
             ) AS repository,
             s.role, s.seat, s.launching_session_id, s.role_source,
             s.role AS effective_role,
             CASE WHEN s.role = 'review' THEN s.seat END AS effective_seat,
             CASE WHEN s.role IS NULL THEN 'main'
                  WHEN s.role = 'review' THEN 'review' ELSE 'delegated' END AS role_class
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      -- The conversation that made a subagent's spawning tool call, stored on
      -- the subagent so its parent is read with the row instead of looked up
      -- in the tool-call stream on every read. The two arrive in either
      -- order, so a trigger on each side keeps it: a subagent row looks up
      -- its call, and a call written, changed, or deleted sets it on the
      -- subagents it spawned. Each side reads only committed rows of the
      -- other, so two transactions writing a subagent and its call at once
      -- would each miss the other's. Every transaction that writes either
      -- table therefore takes one transaction-scoped advisory lock first,
      -- before any row lock: the projection's batches, Codex links, version
      -- cleanup, transcript deletes, purges, and this migration. Projection
      -- writes run one at a time, and a later writer reads the earlier one's
      -- rows. Since none waits for it while holding a row lock, it cannot
      -- close a deadlock, and its single key holds one lock-table entry
      -- however many Systems and sources a statement touches. The triggers
      -- take it too, free in a transaction that holds it, as a backstop for
      -- any other writer.
      SELECT pg_advisory_xact_lock(hashtext('heimdall-spawning-links'));
      ALTER TABLE projected_subagents ADD COLUMN spawning_agent_id text;

      UPDATE projected_subagents a SET spawning_agent_id = c.agent_id
      FROM projected_tool_calls c
      WHERE (c.harness, c.parser_version, c.system, c.source, c.call_id)
          = (a.harness, a.parser_version, a.system, a.source, a.tool_use_id)
        AND c.agent_id IS NOT NULL;

      CREATE FUNCTION lock_spawning_links() RETURNS void
      LANGUAGE sql AS $$ SELECT pg_advisory_xact_lock(hashtext('heimdall-spawning-links')) $$;

      CREATE FUNCTION set_subagent_spawning_agent() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.tool_use_id IS NOT NULL THEN
          PERFORM lock_spawning_links();
        END IF;
        -- A statement after the lock reads the rows committed while it waited.
        NEW.spawning_agent_id := (
          SELECT c.agent_id FROM projected_tool_calls c
          WHERE (c.harness, c.parser_version, c.system, c.source, c.call_id)
              = (NEW.harness, NEW.parser_version, NEW.system, NEW.source, NEW.tool_use_id)
        );
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER set_spawning_agent_on_subagent_insert BEFORE INSERT ON projected_subagents
        FOR EACH ROW EXECUTE FUNCTION set_subagent_spawning_agent();
      CREATE TRIGGER set_spawning_agent_on_subagent_update
        BEFORE UPDATE OF harness, parser_version, system, source, tool_use_id ON projected_subagents
        FOR EACH ROW EXECUTE FUNCTION set_subagent_spawning_agent();

      -- Each subagent's effective role, computed when read by one walk per
      -- Session down from the subagents that have a role of their own: a
      -- subagent with no role takes its parent's, and every subagent the
      -- walk does not reach takes the main conversation's. That reaches
      -- each subagent at most once, so a read costs in proportion to the
      -- Session's subagents however deep they nest, and a parent cycle with
      -- no role in it is never entered. A parent comes from the subagent's
      -- own parent id, else the conversation that spawned it. A read that
      -- selects none of the effective columns skips the walk.
      CREATE OR REPLACE VIEW insight.subagents WITH (security_barrier = true) AS
      SELECT k.harness, k.system, k.source, k.session_id, a.agent_id, a.parent_agent_id,
             a.agent_type, a.depth, a.tool_use_id, a.workflow_run, a.workflow_phase,
             a.path, a.started_at, a.ended_at, k.parser_version,
             a.role, a.seat, a.launching_session_id, a.role_source,
             COALESCE(a.walked_role, s.role) AS effective_role,
             CASE WHEN a.walked_role IS NOT NULL THEN a.walked_seat
                  WHEN s.role = 'review' THEN s.seat END AS effective_seat,
             CASE WHEN COALESCE(a.walked_role, s.role) = 'review' THEN 'review'
                  ELSE 'delegated' END AS role_class
      FROM (
        -- The Session's key comes from here, so a filter on it picks the
        -- Sessions before any walk runs.
        SELECT DISTINCT p.harness, p.parser_version, p.system, p.source, p.session_id
        FROM projected_subagents p
        JOIN current_parsers c ON c.harness = p.harness AND c.version = p.parser_version
      ) k
      LEFT JOIN projected_sessions s
        ON (s.harness, s.parser_version, s.system, s.source, s.session_id)
         = (k.harness, k.parser_version, k.system, k.source, k.session_id)
      CROSS JOIN LATERAL (
        WITH RECURSIVE conversations AS (
          SELECT p.agent_id, COALESCE(p.parent_agent_id, p.spawning_agent_id) AS parent_agent_id,
                 p.role, p.seat
          FROM projected_subagents p
          WHERE (p.harness, p.parser_version, p.system, p.source, p.session_id)
              = (k.harness, k.parser_version, k.system, k.source, k.session_id)
        ), walk (agent_id, role, seat) AS (
          -- Its seat can be unknown even when a review above it has a seat.
          SELECT n.agent_id, n.role, CASE WHEN n.role = 'review' THEN n.seat END
          FROM conversations n WHERE n.role IS NOT NULL
          UNION ALL
          SELECT n.agent_id, w.role, w.seat
          FROM walk w JOIN conversations n ON n.parent_agent_id = w.agent_id
          WHERE n.role IS NULL
        )
        SELECT p.agent_id, COALESCE(p.parent_agent_id, p.spawning_agent_id) AS parent_agent_id,
               p.agent_type, p.depth, p.tool_use_id, p.workflow_run, p.workflow_phase,
               p.path, p.started_at, p.ended_at,
               p.role, p.seat, p.launching_session_id, p.role_source,
               w.role AS walked_role, w.seat AS walked_seat
        FROM projected_subagents p
        -- The walk reaches each subagent once, so grouping changes no row; it
        -- proves the join adds none, which lets the planner drop the join, and
        -- with it the walk, from a read that selects no effective column.
        LEFT JOIN (
          SELECT w.agent_id, min(w.role) AS role, min(w.seat) AS seat
          FROM walk w GROUP BY w.agent_id
        ) w ON w.agent_id = p.agent_id
        WHERE (p.harness, p.parser_version, p.system, p.source, p.session_id)
            = (k.harness, k.parser_version, k.system, k.source, k.session_id)
      ) a
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (k.harness, k.system, k.source, k.session_id)
      );

      -- A launching id is looked up among a current parser's Codex subagent
      -- rows by agent id, through projected_subagents_by_agent_id. The view
      -- above picks its rows by Session, so through it every Codex Session
      -- would be read for each lookup. The subagent's Session is read through
      -- insight.sessions, which leaves out a re-deriving one.
      CREATE OR REPLACE VIEW insight.session_parents WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.launching_session_id,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.harness END AS parent_harness,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.system END AS parent_system,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.source END AS parent_source,
             CASE WHEN m.matches = 1 AND NOT m.is_self THEN m.session_id END AS parent_session_id,
             CASE
               WHEN m.matches = 0 THEN 'unmatched'
               WHEN m.matches > 1 THEN 'ambiguous'
               WHEN m.is_self THEN 'self'
               ELSE 'resolved'
             END AS parent_state
      FROM insight.sessions s
      CROSS JOIN LATERAL (
        SELECT count(*) AS matches,
               COALESCE(bool_and((c.harness, c.system, c.source, c.session_id)
                 = (s.harness, s.system, s.source, s.session_id)), false) AS is_self,
               min(c.harness) AS harness, min(c.system) AS system, min(c.source) AS source,
               min(c.session_id) AS session_id
        FROM (
          SELECT x.harness, x.system, x.source, x.session_id
          FROM insight.sessions x WHERE x.session_id = s.launching_session_id
          UNION
          SELECT x.harness, x.system, x.source, x.session_id
          FROM projected_subagents a
          JOIN current_parsers p ON (p.harness, p.version) = (a.harness, a.parser_version)
          -- OFFSET 0 keeps the planner from hash-joining every Session held
          -- to the subagent; the subagent's own Session is read by its key.
          CROSS JOIN LATERAL (
            SELECT y.harness, y.system, y.source, y.session_id
            FROM insight.sessions y
            WHERE (y.harness, y.system, y.source, y.session_id)
                = (a.harness, a.system, a.source, a.session_id)
            OFFSET 0
          ) x
          WHERE a.harness = 'codex' AND a.agent_id = s.launching_session_id
        ) c
      ) m
      WHERE s.launching_session_id IS NOT NULL;

      -- One Session's split. Its subagents' effective roles are read once,
      -- so the walk runs once however many conversations have requests.
      CREATE FUNCTION computed_session_role_totals(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (
        harness text, system text, source text, session_id text, role_class text, seat text,
        requests bigint, cost_usd numeric, priced_cost_usd numeric, unpriced_requests bigint
      )
      LANGUAGE sql STABLE SET jit = off AS $$
        WITH conversation_totals AS (
          SELECT r.agent_id, count(*) AS requests, sum(r.cost_usd) AS priced_cost_usd,
                 count(*) FILTER (WHERE r.cost_usd IS NULL) AS unpriced_requests
          FROM insight.requests r
          WHERE (r.harness, r.system, r.source, r.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          GROUP BY r.agent_id
        ), subagents AS MATERIALIZED (
          SELECT a.agent_id, a.role_class, a.effective_seat
          FROM insight.subagents a
          WHERE (a.harness, a.system, a.source, a.session_id)
              = (key_harness, key_system, key_source, key_session_id)
        ), classified AS (
          SELECT t.*,
                 CASE WHEN t.agent_id IS NULL THEN s.role_class
                      WHEN a.agent_id IS NOT NULL THEN a.role_class
                      WHEN s.effective_role = 'review' THEN 'review' ELSE 'delegated' END AS role_class,
                 CASE WHEN a.agent_id IS NOT NULL THEN a.effective_seat
                      ELSE s.effective_seat END AS seat
          FROM conversation_totals t
          JOIN insight.sessions s
            ON (s.harness, s.system, s.source, s.session_id)
             = (key_harness, key_system, key_source, key_session_id)
          LEFT JOIN subagents a ON a.agent_id = t.agent_id
        )
        SELECT key_harness, key_system, key_source, key_session_id, c.role_class, c.seat,
               sum(c.requests)::bigint,
               CASE WHEN sum(c.unpriced_requests) = 0 THEN sum(c.priced_cost_usd) END,
               sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint
        FROM classified c
        GROUP BY c.role_class, c.seat
      $$;

      -- Replacing or forgetting a Session's stored total also removes every
      -- bucket, including any seat the next refresh no longer counts.
      CREATE TABLE stored_session_role_totals (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        role_class text NOT NULL CHECK (role_class IN ('main', 'review', 'delegated')),
        seat text CHECK (role_class = 'review' OR seat IS NULL),
        requests bigint NOT NULL,
        cost_usd numeric,
        priced_cost_usd numeric,
        unpriced_requests bigint NOT NULL,
        UNIQUE NULLS NOT DISTINCT (harness, system, source, session_id, role_class, seat),
        FOREIGN KEY (harness, system, source, session_id)
          REFERENCES stored_session_totals ON DELETE CASCADE
      );

      CREATE VIEW insight.session_role_totals WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.role_class, s.seat,
             s.requests, s.cost_usd, s.priced_cost_usd, s.unpriced_requests
      FROM stored_session_role_totals s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      -- Only a current parser's rows show in the views; a parser switch marks
      -- every Session of its Harness itself.
      CREATE FUNCTION mark_changed_subagents_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          PERFORM mark_sessions_stale(
            array_agg(a.harness), array_agg(a.system), array_agg(a.source), array_agg(a.session_id),
            false, true
          ) FROM before_change a
            JOIN current_parsers c ON c.harness = a.harness AND c.version = a.parser_version;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          PERFORM mark_sessions_stale(
            array_agg(a.harness), array_agg(a.system), array_agg(a.source), array_agg(a.session_id),
            false, true
          ) FROM after_change a
            JOIN current_parsers c ON c.harness = a.harness AND c.version = a.parser_version;
        END IF;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER mark_stale_on_subagent_insert AFTER INSERT ON projected_subagents
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_subagents_stale();
      CREATE TRIGGER mark_stale_on_subagent_update AFTER UPDATE ON projected_subagents
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_subagents_stale();
      CREATE TRIGGER mark_stale_on_subagent_delete AFTER DELETE ON projected_subagents
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_changed_subagents_stale();

      -- The tool-call stream is much larger than the set of calls that spawn
      -- a subagent. Look up only the subagents a call names.
      CREATE INDEX projected_subagents_by_spawning_call
        ON projected_subagents (harness, parser_version, system, source, tool_use_id)
        WHERE tool_use_id IS NOT NULL;

      -- A call written, changed, or deleted sets the spawning conversation on
      -- the subagents it names. A subagent whose value changes is updated, so
      -- the subagent triggers above mark its Session stale.
      CREATE FUNCTION set_spawned_subagents_spawning_agent() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM lock_spawning_links();
        IF TG_OP <> 'DELETE' THEN
          UPDATE projected_subagents a SET spawning_agent_id = c.agent_id
          FROM after_change c
          WHERE (a.harness, a.parser_version, a.system, a.source, a.tool_use_id)
              = (c.harness, c.parser_version, c.system, c.source, c.call_id)
            AND a.spawning_agent_id IS DISTINCT FROM c.agent_id;
        END IF;
        IF TG_OP <> 'INSERT' THEN
          UPDATE projected_subagents a SET spawning_agent_id = NULL
          FROM before_change c
          WHERE (a.harness, a.parser_version, a.system, a.source, a.tool_use_id)
              = (c.harness, c.parser_version, c.system, c.source, c.call_id)
            AND a.spawning_agent_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM projected_tool_calls t
              WHERE (t.harness, t.parser_version, t.system, t.source, t.call_id)
                  = (c.harness, c.parser_version, c.system, c.source, c.call_id)
            );
        END IF;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER set_spawning_agent_on_call_insert AFTER INSERT ON projected_tool_calls
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION set_spawned_subagents_spawning_agent();
      CREATE TRIGGER set_spawning_agent_on_call_update AFTER UPDATE ON projected_tool_calls
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION set_spawned_subagents_spawning_agent();
      CREATE TRIGGER set_spawning_agent_on_call_delete AFTER DELETE ON projected_tool_calls
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION set_spawned_subagents_spawning_agent();

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          -- Each statement reads its own snapshot, so a parser switch between
          -- the two can give a split to a Session the totals left out.
          INSERT INTO stored_session_role_totals
          SELECT c.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        RETURN true;
      END
      $$;

      INSERT INTO stored_session_role_totals
      SELECT c.*
      FROM stored_session_totals t
      CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c;
    `,
    version: 52,
  },
  {
    // Which conversation made each request, and when, without its price.
    // insight.requests prices every request it returns, and a read that only
    // asks who made requests in a period, such as a project's subagent count,
    // paid that per request.
    sql: `
      CREATE VIEW insight.request_agents WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.at
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );
    `,
    version: 53,
  },
  {
    // Chart bars and daily costs often slice a Session at their edges.
    // Store short intervals with its totals so those reads can reuse prices
    // for requests in complete intervals. The refresh replaces them
    // with the other stored totals, in the same transaction. A clipped interval
    // or a stale Session still reads current request prices. Five minutes
    // divides every real time-zone offset, so a local hour's or day's edge is
    // always an interval's edge; that costs more rows than 15 minutes would.
    // The fill reads the whole archive, so it may outlast the connection's
    // timeout.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE TABLE stored_session_request_intervals (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        interval_at timestamptz NOT NULL,
        model text NOT NULL,
        requests bigint NOT NULL,
        priced_cost_usd numeric,
        unpriced_requests bigint NOT NULL,
        last_request_at timestamptz NOT NULL,
        PRIMARY KEY (harness, system, source, session_id, interval_at, model),
        FOREIGN KEY (harness, system, source, session_id)
          REFERENCES stored_session_totals ON DELETE CASCADE
      );

      CREATE FUNCTION computed_session_request_intervals(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (interval_at timestamptz, model text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint, last_request_at timestamptz)
      LANGUAGE sql STABLE SET jit = off AS $$
        SELECT date_bin('5 minutes', r.at, timestamptz 'epoch'), r.model,
               count(*), sum(r.cost_usd), count(*) FILTER (WHERE r.cost_usd IS NULL), max(r.at)
        FROM insight.requests r
        WHERE (r.harness, r.system, r.source, r.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        GROUP BY 1, r.model
      $$;

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          -- Each statement reads its own snapshot, so a parser switch between
          -- the two can give a split to a Session the totals left out.
          INSERT INTO stored_session_role_totals
          SELECT c.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_request_intervals
          SELECT t.harness, t.system, t.source, t.session_id, b.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        RETURN true;
      END
      $$;

      -- Whether a read may use a Session's stored totals and the rows stored
      -- with them: the Hub holds its totals, and they are stale neither by
      -- key nor by a range of its Harness and System. Every read that picks
      -- between stored rows and computing from requests asks this.
      CREATE FUNCTION session_totals_current(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE sql STABLE AS $$
        SELECT EXISTS (
                 SELECT 1 FROM stored_session_totals t
                 WHERE (t.harness, t.system, t.source, t.session_id)
                     = (key_harness, key_system, key_source, key_session_id)
               ) AND NOT EXISTS (
                 SELECT 1 FROM stale_sessions s
                 WHERE (s.harness, s.system, s.source, s.session_id)
                     = (key_harness, key_system, key_source, key_session_id)
                   AND s.totals
               ) AND NOT EXISTS (
                 SELECT 1 FROM stale_ranges s
                 WHERE s.totals AND (s.harness IS NULL OR s.harness = key_harness)
                   AND (s.system IS NULL OR s.system = key_system)
               )
      $$;

      -- A Session's requests from window_from, inclusive, to window_to,
      -- exclusive, by model. session_window_tool_totals takes both bounds
      -- inclusive. This window serves the Hub role. It uses the same
      -- half-open bounds for the stored intervals and the partial intervals
      -- read from requests.
      CREATE FUNCTION session_window_model_totals(
        key_harness text, key_system text, key_source text, key_session_id text,
        window_from timestamptz, window_to timestamptz
      ) RETURNS TABLE (model text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint, last_request_at timestamptz)
      LANGUAGE sql STABLE ROWS 4 AS $$
        WITH aligned AS (
          SELECT date_bin('5 minutes', window_from, timestamptz 'epoch') AS start_bin,
                 date_bin('5 minutes', window_to, timestamptz 'epoch') AS full_to
        ), bounds AS (
          SELECT CASE WHEN start_bin < window_from THEN start_bin + interval '5 minutes'
                      ELSE start_bin END AS full_from, full_to
          FROM aligned
        ), covered AS MATERIALIZED (
          SELECT full_from, full_to,
                 full_from < full_to
                   AND session_totals_current(key_harness, key_system, key_source, key_session_id)
                   AS use_stored
          FROM bounds
        ), live_windows AS (
          SELECT window_from AS since, CASE WHEN use_stored THEN full_from ELSE window_to END AS until
          FROM covered
          UNION ALL
          SELECT full_to, window_to FROM covered WHERE use_stored
        ), costs AS (
          SELECT b.model, b.requests, b.priced_cost_usd, b.unpriced_requests, b.last_request_at
          FROM covered c
          JOIN stored_session_request_intervals b ON b.interval_at >= c.full_from AND b.interval_at < c.full_to
          WHERE c.use_stored AND (b.harness, b.system, b.source, b.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          UNION ALL
          SELECT r.*
          FROM live_windows w
          CROSS JOIN LATERAL (
            SELECT r.model, count(*), sum(r.cost_usd), count(*) FILTER (WHERE r.cost_usd IS NULL), max(r.at)
            FROM insight.requests r
            WHERE (r.harness, r.system, r.source, r.session_id)
                = (key_harness, key_system, key_source, key_session_id)
              AND r.at >= w.since AND r.at < w.until
            GROUP BY r.model
          ) r
          WHERE w.since < w.until
        )
        SELECT c.model, sum(c.requests)::bigint, sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint, max(c.last_request_at)
        FROM costs c GROUP BY c.model
      $$;

      -- Fill the intervals for Sessions with totals on upgrade. Their
      -- existing refresh marks still control when reads can use them.
      INSERT INTO stored_session_request_intervals
      SELECT t.harness, t.system, t.source, t.session_id, b.*
      FROM stored_session_totals t
      CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b;
    `,
    version: 54,
  },
  {
    // Period reads select Sessions by the end of their latest stretch. Keep
    // both bounds in one row so each read can use the time index directly.
    sql: `
      CREATE TABLE stored_session_spans (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        first_request_at timestamptz NOT NULL,
        last_request_at timestamptz NOT NULL,
        PRIMARY KEY (harness, system, source, session_id)
      );
      CREATE INDEX stored_session_spans_by_end ON stored_session_spans (last_request_at)
        INCLUDE (harness, system, source, session_id, first_request_at);

      CREATE FUNCTION keep_stored_session_span() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        earliest timestamptz;
        latest timestamptz;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          -- Serialize a bound that has shrunk with other changes to that key.
          PERFORM 1 FROM stored_session_spans s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (OLD.harness, OLD.system, OLD.source, OLD.session_id)
          FOR UPDATE;
          IF FOUND THEN
            SELECT min(s.started_at), max(s.ended_at) INTO earliest, latest
            FROM stored_session_stretches s
            WHERE (s.harness, s.system, s.source, s.session_id)
                = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            IF earliest IS NULL THEN
              DELETE FROM stored_session_spans s
              WHERE (s.harness, s.system, s.source, s.session_id)
                  = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            ELSE
              UPDATE stored_session_spans s SET first_request_at = earliest, last_request_at = latest
              WHERE (s.harness, s.system, s.source, s.session_id)
                  = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            END IF;
          END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          INSERT INTO stored_session_spans AS s
          VALUES (NEW.harness, NEW.system, NEW.source, NEW.session_id, NEW.started_at, NEW.ended_at)
          ON CONFLICT (harness, system, source, session_id) DO UPDATE
          SET first_request_at = least(s.first_request_at, excluded.first_request_at),
              last_request_at = greatest(s.last_request_at, excluded.last_request_at);
        END IF;
        RETURN NULL;
      END
      $$;

      CREATE TRIGGER keep_stored_session_span_after_change
        AFTER INSERT OR UPDATE OR DELETE ON stored_session_stretches
        FOR EACH ROW EXECUTE FUNCTION keep_stored_session_span();

      INSERT INTO stored_session_spans
      SELECT harness, system, source, session_id, min(started_at), max(ended_at)
      FROM stored_session_stretches GROUP BY harness, system, source, session_id;

      CREATE VIEW insight.session_spans WITH (security_barrier = true) AS
      SELECT s.* FROM stored_session_spans s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );
    `,
    version: 55,
  },
  {
    // A Session's bursts: its requests joined into bursts whose requests are
    // at most 5 minutes apart, the window in which a Session counts as running
    // (the dashboard's RUNNING_MS). A row with no agent_id holds the
    // Session's requests in every conversation; a row with one, the own
    // requests of a subagent the Hub holds, one insight.subagents lists, so
    // a count of a period's subagents reads the bursts alone. A subagent's row
    // changing marks its Session stale, so the bursts follow it at the next
    // refresh. Requests that share a time share a burst. And its tool
    // calls counted by tool, with the first and last call of each. Both are
    // stored with the Session's totals and replaced with them, so
    // a read of a period, such as a project's active time, its subagents
    // with a request in it, or its tools, reads a few rows per Session
    // instead of every request and tool call. A tool call arrives in the
    // same transaction as its Session's row, which marks the Session stale.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE TABLE stored_session_bursts (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        agent_id text,
        started_at timestamptz NOT NULL,
        ended_at timestamptz NOT NULL,
        UNIQUE NULLS NOT DISTINCT (harness, system, source, session_id, agent_id, started_at),
        FOREIGN KEY (harness, system, source, session_id)
          REFERENCES stored_session_totals ON DELETE CASCADE
      );

      -- A request opens a burst when none came in the 5 minutes before it.
      -- The running sum counts every request at a time with its peers, so
      -- requests that share a time share a burst whatever order sorts them.
      CREATE FUNCTION computed_session_bursts(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (agent_id text, started_at timestamptz, ended_at timestamptz)
      LANGUAGE sql STABLE AS $$
        WITH requests AS MATERIALIZED (
          SELECT r.agent_id, r.at FROM insight.request_agents r
          WHERE (r.harness, r.system, r.source, r.session_id)
              = (key_harness, key_system, key_source, key_session_id)
        ),
        opened AS (
          SELECT NULL::text AS agent_id, at,
                 CASE WHEN at - lag(at) OVER (ORDER BY at) <= interval '5 minutes'
                   THEN 0 ELSE 1 END AS opens
          FROM requests
          UNION ALL
          SELECT agent_id, at,
                 CASE WHEN at - lag(at) OVER (PARTITION BY agent_id ORDER BY at) <= interval '5 minutes'
                   THEN 0 ELSE 1 END
          FROM requests r
          WHERE r.agent_id IN (
            SELECT p.agent_id FROM projected_subagents p
            JOIN current_parsers c ON c.harness = p.harness AND c.version = p.parser_version
            WHERE (p.harness, p.system, p.source, p.session_id)
                = (key_harness, key_system, key_source, key_session_id)
          )
        ),
        numbered AS (
          SELECT agent_id, at,
                 sum(opens) OVER (PARTITION BY agent_id ORDER BY at RANGE UNBOUNDED PRECEDING) AS burst
          FROM opened
        )
        SELECT agent_id, min(at), max(at) FROM numbered GROUP BY agent_id, burst
      $$;

      CREATE TABLE stored_session_tool_totals (
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        name text NOT NULL,
        kind text NOT NULL,
        mcp_server text,
        skill text,
        calls bigint NOT NULL,
        first_call_at timestamptz NOT NULL,
        last_call_at timestamptz NOT NULL,
        UNIQUE NULLS NOT DISTINCT (harness, system, source, session_id, name, kind, mcp_server, skill),
        FOREIGN KEY (harness, system, source, session_id)
          REFERENCES stored_session_totals ON DELETE CASCADE
      );

      CREATE FUNCTION computed_session_tool_totals(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (name text, kind text, mcp_server text, skill text, calls bigint,
                       first_call_at timestamptz, last_call_at timestamptz)
      LANGUAGE sql STABLE AS $$
        SELECT t.name, t.kind, t.mcp_server, t.skill, count(*), min(t.at), max(t.at)
        FROM insight.tool_calls t
        WHERE (t.harness, t.system, t.source, t.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        GROUP BY t.name, t.kind, t.mcp_server, t.skill
      $$;

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          -- Each statement reads its own snapshot, so a parser switch between
          -- the two can give a split to a Session the totals left out.
          INSERT INTO stored_session_role_totals
          SELECT c.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_request_intervals
          SELECT t.harness, t.system, t.source, t.session_id, b.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_bursts
          SELECT t.harness, t.system, t.source, t.session_id, r.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_bursts(t.harness, t.system, t.source, t.session_id) r
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          INSERT INTO stored_session_tool_totals
          SELECT t.harness, t.system, t.source, t.session_id, c.*
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_tool_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE (t.harness, t.system, t.source, t.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        RETURN true;
      END
      $$;

      -- A Session's tool calls from window_from to window_to, both
      -- inclusive, counted by tool; session_window_model_totals excludes
      -- window_to. The stored counts serve when each tool's calls lie all
      -- inside the window or all outside it and session_totals_current holds;
      -- otherwise its calls in the window are read and counted.
      CREATE FUNCTION session_window_tool_totals(
        key_harness text, key_system text, key_source text, key_session_id text,
        window_from timestamptz, window_to timestamptz
      ) RETURNS TABLE (name text, kind text, mcp_server text, skill text, calls bigint)
      LANGUAGE sql STABLE ROWS 8 AS $$
        WITH covered AS MATERIALIZED (
          SELECT session_totals_current(key_harness, key_system, key_source, key_session_id)
                 AND NOT EXISTS (
                   SELECT 1 FROM stored_session_tool_totals t
                   WHERE (t.harness, t.system, t.source, t.session_id)
                       = (key_harness, key_system, key_source, key_session_id)
                     AND t.first_call_at <= window_to AND t.last_call_at >= window_from
                     AND (t.first_call_at < window_from OR t.last_call_at > window_to)
                 ) AS use_stored
        )
        SELECT t.name, t.kind, t.mcp_server, t.skill, t.calls
        FROM covered c
        JOIN stored_session_tool_totals t
          ON t.first_call_at >= window_from AND t.last_call_at <= window_to
        WHERE c.use_stored AND (t.harness, t.system, t.source, t.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        UNION ALL
        SELECT t.name, t.kind, t.mcp_server, t.skill, count(*)
        FROM covered c
        JOIN insight.tool_calls t ON t.at >= window_from AND t.at <= window_to
        WHERE NOT c.use_stored AND (t.harness, t.system, t.source, t.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        GROUP BY t.name, t.kind, t.mcp_server, t.skill
      $$;

      INSERT INTO stored_session_bursts
      SELECT t.harness, t.system, t.source, t.session_id, r.*
      FROM stored_session_totals t
      CROSS JOIN LATERAL computed_session_bursts(t.harness, t.system, t.source, t.session_id) r;

      INSERT INTO stored_session_tool_totals
      SELECT t.harness, t.system, t.source, t.session_id, c.*
      FROM stored_session_totals t
      CROSS JOIN LATERAL computed_session_tool_totals(t.harness, t.system, t.source, t.session_id) c;

      CREATE VIEW insight.session_bursts WITH (security_barrier = true) AS
      SELECT s.* FROM stored_session_bursts s
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );
    `,
    version: 56,
  },
  {
    // The class of every conversation a Session has requests or a subagent
    // row for, defined once: the main conversation, which every
    // Session has a row for, even one with no requests, takes the
    // Session's class, a subagent the Hub holds its own, and an agent id the
    // Hub holds no subagent for takes the main conversation's effective role,
    // read as a subagent's. The Session's totals, the Agents page's split, and
    // the Session page's running cost read it instead of each re-deriving the
    // rule. A read by Session key reads that Session's requests by their
    // key index, so it costs in proportion to the Session.
    sql: `
      -- The class of a conversation read as a subagent's, by its effective
      -- role: review for a review, else delegated. Both the
      -- subagent view and the conversation view below read it, so the rule for
      -- a subagent is written once. A Session's own class, in insight.sessions
      -- (migration 52), still states the same branch for a tagged Session.
      -- The view is replaced here to read it; its other columns are as
      -- migration 52 defined them.
      CREATE FUNCTION subagent_role_class(effective_role text) RETURNS text
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
        SELECT CASE WHEN effective_role = 'review' THEN 'review' ELSE 'delegated' END
      $$;

      CREATE OR REPLACE VIEW insight.subagents WITH (security_barrier = true) AS
      SELECT k.harness, k.system, k.source, k.session_id, a.agent_id, a.parent_agent_id,
             a.agent_type, a.depth, a.tool_use_id, a.workflow_run, a.workflow_phase,
             a.path, a.started_at, a.ended_at, k.parser_version,
             a.role, a.seat, a.launching_session_id, a.role_source,
             COALESCE(a.walked_role, s.role) AS effective_role,
             CASE WHEN a.walked_role IS NOT NULL THEN a.walked_seat
                  WHEN s.role = 'review' THEN s.seat END AS effective_seat,
             subagent_role_class(COALESCE(a.walked_role, s.role)) AS role_class
      FROM (
        -- The Session's key comes from here, so a filter on it picks the
        -- Sessions before any walk runs.
        SELECT DISTINCT p.harness, p.parser_version, p.system, p.source, p.session_id
        FROM projected_subagents p
        JOIN current_parsers c ON c.harness = p.harness AND c.version = p.parser_version
      ) k
      LEFT JOIN projected_sessions s
        ON (s.harness, s.parser_version, s.system, s.source, s.session_id)
         = (k.harness, k.parser_version, k.system, k.source, k.session_id)
      CROSS JOIN LATERAL (
        WITH RECURSIVE conversations AS (
          SELECT p.agent_id, COALESCE(p.parent_agent_id, p.spawning_agent_id) AS parent_agent_id,
                 p.role, p.seat
          FROM projected_subagents p
          WHERE (p.harness, p.parser_version, p.system, p.source, p.session_id)
              = (k.harness, k.parser_version, k.system, k.source, k.session_id)
        ), walk (agent_id, role, seat) AS (
          -- Its seat can be unknown even when a review above it has a seat.
          SELECT n.agent_id, n.role, CASE WHEN n.role = 'review' THEN n.seat END
          FROM conversations n WHERE n.role IS NOT NULL
          UNION ALL
          SELECT n.agent_id, w.role, w.seat
          FROM walk w JOIN conversations n ON n.parent_agent_id = w.agent_id
          WHERE n.role IS NULL
        )
        SELECT p.agent_id, COALESCE(p.parent_agent_id, p.spawning_agent_id) AS parent_agent_id,
               p.agent_type, p.depth, p.tool_use_id, p.workflow_run, p.workflow_phase,
               p.path, p.started_at, p.ended_at,
               p.role, p.seat, p.launching_session_id, p.role_source,
               w.role AS walked_role, w.seat AS walked_seat
        FROM projected_subagents p
        -- The walk reaches each subagent once, so grouping changes no row; it
        -- proves the join adds none, which lets the planner drop the join, and
        -- with it the walk, from a read that selects no effective column.
        LEFT JOIN (
          SELECT w.agent_id, min(w.role) AS role, min(w.seat) AS seat
          FROM walk w GROUP BY w.agent_id
        ) w ON w.agent_id = p.agent_id
        WHERE (p.harness, p.parser_version, p.system, p.source, p.session_id)
            = (k.harness, k.parser_version, k.system, k.source, k.session_id)
      ) a
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (k.harness, k.system, k.source, k.session_id)
      );

      CREATE VIEW insight.conversation_roles WITH (security_barrier = true) AS
      SELECT a.harness, a.system, a.source, a.session_id, a.agent_id,
             a.role_class, a.effective_seat AS seat
      FROM insight.subagents a
      UNION ALL
      SELECT s.harness, s.system, s.source, s.session_id, c.agent_id,
             CASE WHEN c.agent_id IS NULL THEN s.role_class
                  ELSE subagent_role_class(s.effective_role) END,
             s.effective_seat
      FROM insight.sessions s
      CROSS JOIN LATERAL (
        SELECT NULL::text AS agent_id
        UNION ALL
        SELECT g.agent_id
        FROM (
          SELECT DISTINCT r.agent_id FROM insight.request_agents r
          WHERE (r.harness, r.system, r.source, r.session_id)
              = (s.harness, s.system, s.source, s.session_id)
            AND r.agent_id IS NOT NULL
        ) g
        -- Probes the Session's subagent rows by key rather than through
        -- insight.subagents, which would walk the whole Session per agent id.
        -- The outer insight.sessions already excludes a re-deriving Session, so
        -- the current parser is the only other filter insight.subagents applies.
        WHERE NOT EXISTS (
          SELECT 1 FROM projected_subagents a
          JOIN current_parsers cp ON (cp.harness, cp.version) = (a.harness, a.parser_version)
          WHERE (a.harness, a.system, a.source, a.session_id)
              = (s.harness, s.system, s.source, s.session_id)
            AND a.agent_id = g.agent_id
        )
      ) c;

      CREATE OR REPLACE FUNCTION computed_session_role_totals(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (
        harness text, system text, source text, session_id text, role_class text, seat text,
        requests bigint, cost_usd numeric, priced_cost_usd numeric, unpriced_requests bigint
      )
      LANGUAGE sql STABLE SET jit = off SET enable_nestloop = off AS $$
        WITH conversation_totals AS (
          SELECT r.agent_id, count(*) AS requests, sum(r.cost_usd) AS priced_cost_usd,
                 count(*) FILTER (WHERE r.cost_usd IS NULL) AS unpriced_requests
          FROM insight.requests r
          WHERE (r.harness, r.system, r.source, r.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          GROUP BY r.agent_id
        ), roles AS MATERIALIZED (
          SELECT c.agent_id, c.role_class, c.seat
          FROM insight.conversation_roles c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id)
        )
        SELECT key_harness, key_system, key_source, key_session_id, a.role_class, a.seat,
               sum(t.requests)::bigint,
               CASE WHEN sum(t.unpriced_requests) = 0 THEN sum(t.priced_cost_usd) END,
               sum(t.priced_cost_usd),
               sum(t.unpriced_requests)::bigint
        FROM conversation_totals t
        -- A key PostgreSQL can hash: the main conversation has no agent id,
        -- so it is compared as a flag. With the nested loop switched off for
        -- this function, the join grows with the Session's conversations, not
        -- their square, as in migration 58's interval functions.
        JOIN roles a ON (a.agent_id IS NULL) = (t.agent_id IS NULL)
        AND coalesce(a.agent_id, '') = coalesce(t.agent_id, '')
        GROUP BY a.role_class, a.seat
      $$;
    `,
    version: 57,
  },
  {
    // Each stored five-minute interval of a model also holds its split by
    // the class and seat of the conversation that made its requests, as
    // insight.conversation_roles defines it, so a read of a
    // Session's split by role over part of it, such as the Agents page's
    // split for a Session crossing the period's start, reuses stored prices as
    // the model totals over a window do. The split is a list on the model's
    // row rather than rows of its own, so a read by model reads as many rows
    // as before. Requests of a conversation with no class are in no entry, as
    // the stored split leaves them out. The refresh replaces the intervals
    // with the other totals, as before. The fill reads the whole archive, so
    // it may outlast the connection's timeout.
    sql: `
      SET LOCAL statement_timeout = '10min';

      TRUNCATE stored_session_request_intervals;
      -- Each entry: role_class, seat, requests, priced_cost_usd, unpriced_requests.
      ALTER TABLE stored_session_request_intervals
        ADD COLUMN roles jsonb NOT NULL DEFAULT '[]';

      -- A conversation's role joins by a key PostgreSQL can hash (a null agent
      -- id is one key), and the function sets enable_nestloop off: it
      -- estimates each side at one row and would plan a nested loop, quadratic
      -- in a Session's subagents.
      DROP FUNCTION computed_session_request_intervals(text, text, text, text);
      CREATE FUNCTION computed_session_request_intervals(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS TABLE (interval_at timestamptz, model text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint, last_request_at timestamptz, roles jsonb)
      LANGUAGE sql STABLE SET jit = off SET enable_nestloop = off AS $$
        WITH conversation_intervals AS (
          SELECT date_bin('5 minutes', r.at, timestamptz 'epoch') AS interval_at, r.model, r.agent_id,
                 count(*) AS requests, sum(r.cost_usd) AS priced_cost_usd,
                 count(*) FILTER (WHERE r.cost_usd IS NULL) AS unpriced_requests,
                 max(r.at) AS last_request_at
          FROM insight.requests r
          WHERE (r.harness, r.system, r.source, r.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          GROUP BY 1, r.model, r.agent_id
        ), roles AS MATERIALIZED (
          SELECT c.agent_id, c.role_class, c.seat
          FROM insight.conversation_roles c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id)
        ), classed AS (
          SELECT t.interval_at, t.model, a.role_class, a.seat, sum(t.requests)::bigint AS requests,
                 sum(t.priced_cost_usd) AS priced_cost_usd,
                 sum(t.unpriced_requests)::bigint AS unpriced_requests,
                 max(t.last_request_at) AS last_request_at
          FROM conversation_intervals t
          LEFT JOIN roles a ON (a.agent_id IS NULL) = (t.agent_id IS NULL)
            AND coalesce(a.agent_id, '') = coalesce(t.agent_id, '')
          GROUP BY t.interval_at, t.model, a.role_class, a.seat
        )
        SELECT c.interval_at, c.model, sum(c.requests)::bigint, sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint, max(c.last_request_at),
               coalesce(jsonb_agg(jsonb_build_object(
                 'role_class', c.role_class, 'seat', c.seat, 'requests', c.requests,
                 'priced_cost_usd', c.priced_cost_usd, 'unpriced_requests', c.unpriced_requests
               ) ORDER BY c.role_class, c.seat) FILTER (WHERE c.role_class IS NOT NULL), '[]')
        FROM classed c
        GROUP BY c.interval_at, c.model
      $$;

      -- A Session's requests from window_from, inclusive, to window_to,
      -- exclusive, by the class and seat of their conversation, read as
      -- session_window_model_totals reads them by model: the stored intervals
      -- wholly inside the window while session_totals_current holds, and the
      -- requests in the rest priced and put in their conversation's class.
      CREATE FUNCTION session_window_role_totals(
        key_harness text, key_system text, key_source text, key_session_id text,
        window_from timestamptz, window_to timestamptz
      ) RETURNS TABLE (role_class text, seat text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint)
      LANGUAGE sql STABLE ROWS 3 SET enable_nestloop = off AS $$
        WITH aligned AS (
          SELECT date_bin('5 minutes', window_from, timestamptz 'epoch') AS start_bin,
                 date_bin('5 minutes', window_to, timestamptz 'epoch') AS full_to
        ), bounds AS (
          SELECT CASE WHEN start_bin < window_from THEN start_bin + interval '5 minutes'
                      ELSE start_bin END AS full_from, full_to
          FROM aligned
        ), covered AS MATERIALIZED (
          SELECT full_from, full_to,
                 full_from < full_to
                   AND session_totals_current(key_harness, key_system, key_source, key_session_id)
                   AS use_stored
          FROM bounds
        ), live_windows AS (
          SELECT window_from AS since, CASE WHEN use_stored THEN full_from ELSE window_to END AS until
          FROM covered
          UNION ALL
          SELECT full_to, window_to FROM covered WHERE use_stored
        ), live_groups AS MATERIALIZED (
          -- Read per window, so only the requests inside it are priced.
          SELECT g.agent_id, sum(g.requests) AS requests, sum(g.priced_cost_usd) AS priced_cost_usd,
                 sum(g.unpriced_requests) AS unpriced_requests
          FROM live_windows w
          CROSS JOIN LATERAL (
            SELECT r.agent_id, count(*) AS requests, sum(r.cost_usd) AS priced_cost_usd,
                   count(*) FILTER (WHERE r.cost_usd IS NULL) AS unpriced_requests
            FROM insight.requests r
            WHERE (r.harness, r.system, r.source, r.session_id)
                = (key_harness, key_system, key_source, key_session_id)
              AND r.at >= w.since AND r.at < w.until
            GROUP BY r.agent_id
          ) g
          WHERE w.since < w.until
          GROUP BY g.agent_id
        ), roles AS MATERIALIZED (
          SELECT c.agent_id, c.role_class, c.seat
          FROM insight.conversation_roles c
          WHERE EXISTS (SELECT 1 FROM live_groups)
            AND (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id)
        ), costs AS (
          SELECT x.role_class, x.seat, x.requests, x.priced_cost_usd, x.unpriced_requests
          FROM covered c
          JOIN stored_session_request_intervals b ON b.interval_at >= c.full_from AND b.interval_at < c.full_to
          CROSS JOIN LATERAL jsonb_to_recordset(b.roles)
            AS x (role_class text, seat text, requests bigint, priced_cost_usd numeric,
                  unpriced_requests bigint)
          WHERE c.use_stored AND (b.harness, b.system, b.source, b.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          UNION ALL
          SELECT a.role_class, a.seat, g.requests, g.priced_cost_usd, g.unpriced_requests
          FROM live_groups g
          JOIN roles a ON (a.agent_id IS NULL) = (g.agent_id IS NULL)
           AND coalesce(a.agent_id, '') = coalesce(g.agent_id, '')
        )
        SELECT c.role_class, c.seat, sum(c.requests)::bigint, sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint
        FROM costs c GROUP BY c.role_class, c.seat
      $$;

      -- A Session's requests in each window between consecutive edges, which
      -- ascend: window i from edges[i], inclusive, to edges[i + 1], exclusive,
      -- by model, as session_window_model_totals reads one window, so a chart
      -- reads a Session crossing its bars' edges once. While
      -- session_totals_current holds, the stored intervals serve except each
      -- one an edge off a five-minute boundary cuts, whose requests are
      -- priced; otherwise every request between the first and last edge is.
      CREATE FUNCTION session_windows_model_totals(
        key_harness text, key_system text, key_source text, key_session_id text,
        edges timestamptz[]
      ) RETURNS TABLE (window_index integer, model text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint)
      LANGUAGE sql STABLE ROWS 8 AS $$
        WITH bounds AS MATERIALIZED (
          SELECT edges[1] AS first_edge, edges[cardinality(edges)] AS last_edge,
                 session_totals_current(key_harness, key_system, key_source, key_session_id)
                   AS use_stored
        ), cut AS MATERIALIZED (
          SELECT DISTINCT date_bin('5 minutes', e, timestamptz 'epoch') AS interval_at
          FROM unnest(edges) e
          WHERE date_bin('5 minutes', e, timestamptz 'epoch') <> e
        ), live_windows AS (
          SELECT greatest(c.interval_at, b.first_edge) AS since,
                 least(c.interval_at + interval '5 minutes', b.last_edge) AS until
          FROM cut c, bounds b
          WHERE b.use_stored
          UNION ALL
          SELECT first_edge, last_edge FROM bounds WHERE NOT use_stored
        ), costs AS (
          SELECT width_bucket(s.interval_at, edges) AS window_index, s.model,
                 sum(s.requests) AS requests, sum(s.priced_cost_usd) AS priced_cost_usd,
                 sum(s.unpriced_requests) AS unpriced_requests
          FROM bounds c
          JOIN stored_session_request_intervals s
            ON s.interval_at >= date_bin('5 minutes', c.first_edge, timestamptz 'epoch')
           AND s.interval_at < c.last_edge
          WHERE c.use_stored AND (s.harness, s.system, s.source, s.session_id)
              = (key_harness, key_system, key_source, key_session_id)
            AND s.interval_at NOT IN (SELECT interval_at FROM cut)
          GROUP BY 1, s.model
          UNION ALL
          SELECT width_bucket(r.at, edges), r.model, count(*), sum(r.cost_usd),
                 count(*) FILTER (WHERE r.cost_usd IS NULL)
          FROM live_windows w
          -- OFFSET 0 reads each window by its time, so only its requests are priced.
          CROSS JOIN LATERAL (
            SELECT r.at, r.model, r.cost_usd FROM insight.requests r
            WHERE (r.harness, r.system, r.source, r.session_id)
                = (key_harness, key_system, key_source, key_session_id)
              AND r.at >= w.since AND r.at < w.until
            OFFSET 0
          ) r
          WHERE w.since < w.until
          GROUP BY 1, r.model
        )
        SELECT c.window_index, c.model, sum(c.requests)::bigint, sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint
        FROM costs c GROUP BY c.window_index, c.model
      $$;

      -- Fill the intervals again for Sessions with totals. Their existing
      -- refresh marks still control when reads can use them.
      INSERT INTO stored_session_request_intervals
      SELECT t.harness, t.system, t.source, t.session_id, b.*
      FROM stored_session_totals t
      CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b;
    `,
    version: 58,
  },
  {
    // Each Session gets one integer key in session_keys, which every stored
    // table of it carries as `session_key`, so a read of thousands of
    // Sessions' rows, such as the project page's lanes and tools, matches one
    // integer per row against a list of keys instead of joining on the
    // four-part key, which the planner estimates at a row or so. A Session's
    // first refresh assigns its key, and refreshes and re-derivation keep it:
    // they replace the stored rows, never the key. A purge deletes it, and so
    // does a transcript delete that leaves the Session no generation;
    // its stored rows go with it. The totals row also holds what a
    // period's read needs once per Session: how many subagents have bursts of
    // their own, the first and last of those bursts, and the first and last
    // tool call. A period holding all of a Session's subagent bursts counts
    // each of those subagents, and one holding all of its tool calls has no
    // tool crossing its edge, so only a Session at an edge has its rows read
    // again.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE TABLE session_keys (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        harness text NOT NULL,
        system text NOT NULL,
        source text NOT NULL,
        session_id text NOT NULL,
        UNIQUE (harness, system, source, session_id)
      );

      -- Every stored row's Session gets its key; the other tables' rows hang
      -- off totals or stretches.
      INSERT INTO session_keys (harness, system, source, session_id)
      SELECT harness, system, source, session_id FROM stored_session_totals
      UNION
      SELECT harness, system, source, session_id FROM stored_session_stretches
      UNION
      SELECT harness, system, source, session_id FROM stored_session_model_totals
      ORDER BY harness, system, source, session_id;

      -- The span follows the stretches' bounds, which this leaves alone.
      ALTER TABLE stored_session_stretches DISABLE TRIGGER keep_stored_session_span_after_change;

      ALTER TABLE stored_session_stretches ADD COLUMN session_key bigint;
      UPDATE stored_session_stretches x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_spans ADD COLUMN session_key bigint;
      UPDATE stored_session_spans x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_totals ADD COLUMN session_key bigint;
      UPDATE stored_session_totals x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_model_totals ADD COLUMN session_key bigint;
      UPDATE stored_session_model_totals x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_role_totals ADD COLUMN session_key bigint;
      UPDATE stored_session_role_totals x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_request_intervals ADD COLUMN session_key bigint;
      UPDATE stored_session_request_intervals x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_bursts ADD COLUMN session_key bigint;
      UPDATE stored_session_bursts x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);
      ALTER TABLE stored_session_tool_totals ADD COLUMN session_key bigint;
      UPDATE stored_session_tool_totals x SET session_key = k.id FROM session_keys k
      WHERE (k.harness, k.system, k.source, k.session_id) = (x.harness, x.system, x.source, x.session_id);

      ALTER TABLE stored_session_stretches ENABLE TRIGGER keep_stored_session_span_after_change;

      -- Each table is indexed on its key, which a purge's cascade and the
      -- reads by key use.
      ALTER TABLE stored_session_stretches ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_stretches_by_key ON stored_session_stretches (session_key);
      ALTER TABLE stored_session_spans ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE UNIQUE INDEX stored_session_spans_by_key ON stored_session_spans (session_key);
      ALTER TABLE stored_session_totals ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE UNIQUE INDEX stored_session_totals_by_key ON stored_session_totals (session_key);
      ALTER TABLE stored_session_model_totals ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_model_totals_by_key ON stored_session_model_totals (session_key);
      ALTER TABLE stored_session_role_totals ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_role_totals_by_key ON stored_session_role_totals (session_key);
      ALTER TABLE stored_session_request_intervals ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_request_intervals_by_key ON stored_session_request_intervals (session_key);
      ALTER TABLE stored_session_bursts ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_bursts_by_key ON stored_session_bursts (session_key);
      ALTER TABLE stored_session_tool_totals ALTER COLUMN session_key SET NOT NULL,
        ADD FOREIGN KEY (session_key) REFERENCES session_keys ON DELETE CASCADE;
      CREATE INDEX stored_session_tool_totals_by_key ON stored_session_tool_totals (session_key);

      ALTER TABLE stored_session_totals
        ADD COLUMN subagents integer NOT NULL DEFAULT 0,
        ADD COLUMN subagents_first_at timestamptz,
        ADD COLUMN subagents_last_at timestamptz,
        ADD COLUMN tools_first_at timestamptz,
        ADD COLUMN tools_last_at timestamptz;

      -- A Session's key, assigned the first time it is asked for.
      CREATE FUNCTION session_key(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS bigint
      LANGUAGE plpgsql AS $$
      DECLARE
        key bigint;
      BEGIN
        SELECT k.id INTO key FROM session_keys k
        WHERE (k.harness, k.system, k.source, k.session_id)
            = (key_harness, key_system, key_source, key_session_id);
        IF NOT FOUND THEN
          INSERT INTO session_keys (harness, system, source, session_id)
          VALUES (key_harness, key_system, key_source, key_session_id)
          ON CONFLICT DO NOTHING
          RETURNING id INTO key;
          -- Another transaction assigned it first.
          IF key IS NULL THEN
            SELECT k.id INTO key FROM session_keys k
            WHERE (k.harness, k.system, k.source, k.session_id)
                = (key_harness, key_system, key_source, key_session_id);
          END IF;
        END IF;
        RETURN key;
      END
      $$;

      -- The span carries its stretches' key.
      CREATE OR REPLACE FUNCTION keep_stored_session_span() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        earliest timestamptz;
        latest timestamptz;
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          -- Serialize a bound that has shrunk with other changes to that key.
          PERFORM 1 FROM stored_session_spans s
          WHERE (s.harness, s.system, s.source, s.session_id)
              = (OLD.harness, OLD.system, OLD.source, OLD.session_id)
          FOR UPDATE;
          IF FOUND THEN
            SELECT min(s.started_at), max(s.ended_at) INTO earliest, latest
            FROM stored_session_stretches s
            WHERE (s.harness, s.system, s.source, s.session_id)
                = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            IF earliest IS NULL THEN
              DELETE FROM stored_session_spans s
              WHERE (s.harness, s.system, s.source, s.session_id)
                  = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            ELSE
              UPDATE stored_session_spans s SET first_request_at = earliest, last_request_at = latest
              WHERE (s.harness, s.system, s.source, s.session_id)
                  = (OLD.harness, OLD.system, OLD.source, OLD.session_id);
            END IF;
          END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          INSERT INTO stored_session_spans AS s
            (harness, system, source, session_id, first_request_at, last_request_at, session_key)
          VALUES (NEW.harness, NEW.system, NEW.source, NEW.session_id, NEW.started_at, NEW.ended_at,
                  NEW.session_key)
          ON CONFLICT (harness, system, source, session_id) DO UPDATE
          SET first_request_at = least(s.first_request_at, excluded.first_request_at),
              last_request_at = greatest(s.last_request_at, excluded.last_request_at);
        END IF;
        RETURN NULL;
      END
      $$;

      -- Fills a Session's per-period summary on its totals row from the
      -- bursts and tool counts stored with it.
      CREATE FUNCTION store_session_summary(key bigint) RETURNS void
      LANGUAGE sql AS $$
        UPDATE stored_session_totals t
        SET subagents = b.subagents, subagents_first_at = b.first_at, subagents_last_at = b.last_at,
            tools_first_at = c.first_at, tools_last_at = c.last_at
        FROM (
          SELECT count(DISTINCT a.agent_id)::int AS subagents, min(a.started_at) AS first_at,
                 max(a.ended_at) AS last_at
          FROM stored_session_bursts a
          WHERE a.session_key = key AND a.agent_id IS NOT NULL
        ) b, (
          SELECT min(x.first_call_at) AS first_at, max(x.last_call_at) AS last_at
          FROM stored_session_tool_totals x
          WHERE x.session_key = key
        ) c
        WHERE t.session_key = key
      $$;

      UPDATE stored_session_totals t
      SET subagents = b.subagents, subagents_first_at = b.first_at, subagents_last_at = b.last_at
      FROM (
        SELECT a.session_key, count(DISTINCT a.agent_id)::int AS subagents,
               min(a.started_at) AS first_at, max(a.ended_at) AS last_at
        FROM stored_session_bursts a
        WHERE a.agent_id IS NOT NULL
        GROUP BY a.session_key
      ) b
      WHERE t.session_key = b.session_key;
      UPDATE stored_session_totals t
      SET tools_first_at = c.first_at, tools_last_at = c.last_at
      FROM (
        SELECT x.session_key, min(x.first_call_at) AS first_at, max(x.last_call_at) AS last_at
        FROM stored_session_tool_totals x
        GROUP BY x.session_key
      ) c
      WHERE t.session_key = c.session_key;

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
        key bigint;
      BEGIN
        SELECT x.stretches, x.totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);
        SELECT k.id INTO key FROM session_keys k
        WHERE (k.harness, k.system, k.source, k.session_id)
            = (key_harness, key_system, key_source, key_session_id);
        IF key IS NULL THEN
          -- A Session with nothing to store, such as one a transcript delete
          -- left no generation, gets no key.
          IF NOT EXISTS (
            SELECT 1 FROM computed_session_totals c
            WHERE (c.harness, c.system, c.source, c.session_id)
                = (key_harness, key_system, key_source, key_session_id)
          ) THEN
            RETURN true;
          END IF;
          key := session_key(key_harness, key_system, key_source, key_session_id);
        END IF;

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s WHERE s.session_key = key;
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates, key
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s WHERE s.session_key = key;
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests, key
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s WHERE s.session_key = key;
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests, key
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          -- Each statement reads its own snapshot, so a parser switch between
          -- the two can give a split to a Session the totals left out.
          INSERT INTO stored_session_role_totals
          SELECT c.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE t.session_key = key;
          INSERT INTO stored_session_request_intervals
          SELECT t.harness, t.system, t.source, t.session_id, b.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b
          WHERE t.session_key = key;
          INSERT INTO stored_session_bursts
          SELECT t.harness, t.system, t.source, t.session_id, r.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_bursts(t.harness, t.system, t.source, t.session_id) r
          WHERE t.session_key = key;
          INSERT INTO stored_session_tool_totals
          SELECT t.harness, t.system, t.source, t.session_id, c.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_tool_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE t.session_key = key;
          PERFORM store_session_summary(key);
        END IF;
        RETURN true;
      END
      $$;
    `,
    version: 59,
  },
  {
    sql: `
      -- A pre-existing wait has no known beginning.
      ALTER TABLE stale_sessions ADD COLUMN set_aside_at timestamptz;
      CREATE FUNCTION date_set_aside() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.attempts < 3 THEN
          NEW.set_aside_at := NULL;
        ELSIF TG_OP = 'INSERT' OR OLD.attempts < 3 THEN
          NEW.set_aside_at := clock_timestamp();
        END IF;
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER date_set_aside BEFORE INSERT OR UPDATE OF attempts ON stale_sessions
        FOR EACH ROW EXECUTE FUNCTION date_set_aside();

      -- Keep the same population as insight.requests without pricing or
      -- scanning the entire archive every night. A relink can move requests
      -- between Sessions. A parser rebuild can leave two versions side by side.
      SET LOCAL statement_timeout = '10min';
      LOCK TABLE projected_requests IN SHARE ROW EXCLUSIVE MODE;
      CREATE TABLE projected_request_counts (
        harness text NOT NULL, parser_version integer NOT NULL,
        system text NOT NULL, source text NOT NULL, session_id text NOT NULL,
        generation bigint NOT NULL, requests bigint NOT NULL CHECK (requests >= 0),
        PRIMARY KEY (harness, parser_version, system, source, session_id, generation)
      );
      INSERT INTO projected_request_counts
      SELECT harness, parser_version, system, source, session_id, generation, count(*)
      FROM projected_requests GROUP BY 1,2,3,4,5,6;

      CREATE INDEX empty_request_counts ON projected_request_counts (requests) WHERE requests = 0;
      CREATE FUNCTION count_projected_requests() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          UPDATE projected_request_counts c SET requests = c.requests - d.n
          FROM (
            SELECT harness, parser_version, system, source, session_id, generation, count(*) AS n
            FROM before_change GROUP BY 1,2,3,4,5,6
          ) d
          WHERE (c.harness,c.parser_version,c.system,c.source,c.session_id,c.generation)
              = (d.harness,d.parser_version,d.system,d.source,d.session_id,d.generation);
          DELETE FROM projected_request_counts WHERE requests = 0;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          INSERT INTO projected_request_counts
          SELECT harness, parser_version, system, source, session_id, generation, count(*)
          FROM after_change GROUP BY 1,2,3,4,5,6
          ON CONFLICT (harness,parser_version,system,source,session_id,generation)
          DO UPDATE SET requests = projected_request_counts.requests + excluded.requests;
        END IF;
        RETURN NULL;
      END
      $$;
      CREATE TRIGGER count_request_insert AFTER INSERT ON projected_requests
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION count_projected_requests();
      CREATE TRIGGER count_request_update AFTER UPDATE ON projected_requests
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION count_projected_requests();
      CREATE TRIGGER count_request_delete AFTER DELETE ON projected_requests
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION count_projected_requests();

      CREATE VIEW scale_request_volume AS
      SELECT coalesce(sum(n),0)::float8 AS requests, coalesce(max(n),0)::float8 AS max_requests
      FROM (
        SELECT sum(r.requests) AS n
        FROM projected_request_counts r
        JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
        JOIN transcript_generations g ON g.id = r.generation
        WHERE NOT EXISTS (
          SELECT 1 FROM rederiving_sessions x
          WHERE (x.harness,x.system,x.source,x.session_id) = (r.harness,r.system,r.source,r.session_id)
        )
        GROUP BY r.harness,r.system,r.source,r.session_id
      ) sessions;

      CREATE TABLE scale_passes (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        hub_run uuid NOT NULL, ordinal integer NOT NULL,
        finished_at timestamptz NOT NULL, elapsed_ms double precision NOT NULL,
        budget_ms integer NOT NULL, outcome text NOT NULL
          CHECK (outcome IN ('success','session_failure','abort')),
        eligible integer NOT NULL, set_aside integer NOT NULL, pending_ranges integer NOT NULL
      );
      CREATE INDEX scale_passes_by_finish ON scale_passes (finished_at);
      CREATE VIEW scale_queue AS
      SELECT count(*) FILTER (WHERE attempts < 3)::int AS eligible,
             count(*) FILTER (WHERE attempts >= 3)::int AS set_aside,
             (SELECT count(*)::int FROM stale_ranges) AS pending_ranges,
             min(set_aside_at) AS oldest,
             count(*) FILTER (WHERE attempts >= 3 AND set_aside_at IS NULL) > 0 AS unknown_start
      FROM stale_sessions;

      CREATE TABLE scale_daily (
        day date NOT NULL, statistic text NOT NULL, observed_at timestamptz NOT NULL,
        value double precision,
        quality text NOT NULL CHECK (quality IN ('complete','lower_bound','unknown','inapplicable')),
        PRIMARY KEY (day, statistic)
      );
      CREATE INDEX scale_history_by_statistic ON scale_daily (statistic, day);
    `,
    version: 60,
  },
  {
    // Keep the evaluation with the sample. Pre-upgrade rows never had limits.
    sql: `
      ALTER TABLE scale_daily
        ADD COLUMN unit text,
        ADD COLUMN warning_limit double precision,
        ADD COLUMN alert_limit double precision,
        ADD COLUMN level text NOT NULL DEFAULT 'unevaluated'
          CHECK (level IN ('unevaluated','unknown','clear','warning','alert')),
        ADD COLUMN level_since timestamptz,
        ADD COLUMN level_observed_at timestamptz,
        ADD COLUMN changed_from text CHECK (changed_from IN ('unknown','clear','warning','alert'));
    `,
    version: 61,
  },
  {
    // Each range with a bound finds its Sessions through the request span
    // index, instead of every range scanning every Session. A range with no
    // bound keeps the plain match, and so does one whose since is more than
    // 20 minutes after its until: no trigger writes one, and tstzrange would
    // refuse its padded range.
    sql: `
      CREATE OR REPLACE FUNCTION expand_stale_ranges() RETURNS void
      LANGUAGE sql AS $$
        WITH ranges AS (
          DELETE FROM stale_ranges RETURNING *
        ), covered AS (
          SELECT s.harness, s.system, s.source, s.session_id,
                 bool_or(s.stretches) AS stretches, bool_or(s.totals) AS totals
          FROM ranges r
          CROSS JOIN LATERAL (
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals
            FROM projected_sessions x
            WHERE (r.since IS NOT NULL OR r.until IS NOT NULL)
              AND (r.since IS NULL OR r.until IS NULL OR r.since <= r.until + interval '20 minutes')
              AND x.first_request_at IS NOT NULL
              AND tstzrange(x.first_request_at, x.last_request_at, '[]')
                  && tstzrange(r.since - interval '10 minutes', r.until + interval '10 minutes', '[]')
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
            UNION ALL
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals
            FROM projected_sessions x
            WHERE NOT ((r.since IS NOT NULL OR r.until IS NOT NULL)
                       AND (r.since IS NULL OR r.until IS NULL
                            OR r.since <= r.until + interval '20 minutes'))
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
              AND (r.since IS NULL OR x.last_request_at >= r.since - interval '10 minutes')
              AND (r.until IS NULL OR x.first_request_at <= r.until + interval '10 minutes')
          ) s
          GROUP BY s.harness, s.system, s.source, s.session_id
        )
        INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals)
        SELECT harness, system, source, session_id, stretches, totals FROM covered
        ON CONFLICT (harness, system, source, session_id) DO UPDATE
        SET stretches = stale_sessions.stretches OR excluded.stretches,
            totals = stale_sessions.totals OR excluded.totals,
            attempts = 0
        WHERE (excluded.stretches AND NOT stale_sessions.stretches)
           OR (excluded.totals AND NOT stale_sessions.totals)
           OR stale_sessions.attempts > 0
      $$;
    `,
    version: 62,
  },
  {
    // A System's recent Conditions, one subject's history, and the Sessions
    // linked to each process in a chart bucket are separate lookups.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE INDEX conditions_by_end ON conditions (system, cleared_at);
      CREATE INDEX conditions_by_subject ON conditions (system, kind, subject, raised_at);
      CREATE INDEX stored_session_stretches_by_process ON stored_session_stretches (process_id)
        WHERE process_id IS NOT NULL;

      -- Match the tie-breaker as well as the time of the latest observation.
      CREATE INDEX harness_processes_by_latest_repository
        ON harness_processes (system, md5(cwd), started_at DESC, id DESC)
        WHERE repository IS NOT NULL;

      CREATE OR REPLACE VIEW insight.sessions WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version,
             (
               -- Recheck the path after the hash lookup. COALESCE keeps the
               -- planner from treating these as two independent filters and
               -- sorting every match instead of stopping at the first.
               SELECT p.repository FROM harness_processes p
               WHERE p.system = s.system AND md5(p.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND COALESCE(p.cwd = COALESCE(s.last_cwd, s.first_cwd), false)
                 AND p.repository IS NOT NULL
               ORDER BY p.started_at DESC, p.id DESC
               LIMIT 1
             ) AS repository,
             s.role, s.seat, s.launching_session_id, s.role_source,
             s.role AS effective_role,
             CASE WHEN s.role = 'review' THEN s.seat END AS effective_seat,
             CASE WHEN s.role IS NULL THEN 'main'
                  WHEN s.role = 'review' THEN 'review' ELSE 'delegated' END AS role_class
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      CREATE OR REPLACE VIEW insight.vitals_sessions WITH (security_barrier = true) AS
      SELECT v.system, v.t, p.harness, p.id AS process_id, p.pid, l.source, l.session_id,
             l.stretch_started_at, l.stretch_ended_at
      FROM vitals_samples v
      JOIN projected_sessions s
        ON tstzrange(s.first_request_at, s.last_request_at, '[]') @> v.t
       AND s.first_request_at IS NOT NULL
       AND s.system = v.system
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      CROSS JOIN LATERAL (
        SELECT x.request_id FROM projected_requests x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.session_id = s.session_id AND x.parser_version = s.parser_version AND x.at <= v.t
        ORDER BY x.at DESC LIMIT 1
      ) latest
      CROSS JOIN LATERAL (
        SELECT x.source, x.session_id, x.process_id, x.stretch_started_at, x.stretch_ended_at
        FROM insight.request_links x
        WHERE x.harness = s.harness AND x.system = s.system AND x.source = s.source
          AND x.request_id = latest.request_id
        OFFSET 0
      ) l
      -- The link already names its process. Probe it by id before checking
      -- its lifetime and directory, even on a busy System.
      CROSS JOIN LATERAL (
        SELECT h.id, h.pid, h.harness FROM harness_processes h
        WHERE h.id = l.process_id AND h.system = v.system AND h.harness = s.harness
          AND h.cwd IN (s.first_cwd, s.last_cwd)
          AND tstzrange(h.started_at, CASE WHEN h.ended_at IS NULL THEN 'infinity'::timestamptz
                                           ELSE GREATEST(h.started_at, h.ended_at) END, '[]') @> v.t
        OFFSET 0
      ) p
      WHERE v.t <= l.stretch_ended_at;
    `,
    version: 63,
  },
  {
    // Each dropped index leads a wider one on the same table, which serves its
    // reads: harness_processes_by_latest_repository with the same predicate,
    // and projected_requests_by_session_time. Measured at 10,000 Sessions and
    // 10 million requests, the refresh and transcript delete kept their time and
    // output, the dashboard's reads stayed within their noise, and inserting
    // requests got about a quarter faster.
    sql: `
      DROP INDEX harness_processes_by_cwd;
      DROP INDEX projected_requests_by_session;
    `,
    version: 64,
  },
  {
    // A crossing Session's window role split already knows which conversations
    // made requests in its cut edge bins. Classify only those agent ids by
    // walking up projected_subagents via its primary key, instead of
    // materializing insight.conversation_roles (which scans every request of
    // the Session to find unheld agent ids).
    sql: `
      -- The role class and seat of the named conversations of one Session
      -- (NULL is the main conversation), matching insight.conversation_roles
      -- without scanning projected_requests. Walks up
      -- projected_subagents with UNION so every ancestor is visited once and
      -- cycles terminate, then propagates roles down over only those ancestors.
      CREATE FUNCTION session_conversation_roles(
        key_harness text, key_system text, key_source text, key_session_id text,
        agent_ids text[]
      ) RETURNS TABLE (agent_id text, role_class text, seat text)
      LANGUAGE sql STABLE SET enable_nestloop = on AS $$
        WITH RECURSIVE
        parser AS MATERIALIZED (
          SELECT c.version
          FROM current_parsers c
          WHERE c.harness = key_harness
            AND NOT EXISTS (
              SELECT 1 FROM rederiving_sessions x
              WHERE (x.harness, x.system, x.source, x.session_id)
                  = (key_harness, key_system, key_source, key_session_id)
            )
        ),
        sess AS MATERIALIZED (
          SELECT s.role, s.seat,
                 CASE WHEN s.role IS NULL THEN 'main'
                      WHEN s.role = 'review' THEN 'review' ELSE 'delegated' END AS role_class,
                 CASE WHEN s.role = 'review' THEN s.seat END AS effective_seat
          FROM parser cp
          JOIN projected_sessions s
            ON (s.harness, s.parser_version, s.system, s.source, s.session_id)
             = (key_harness, cp.version, key_system, key_source, key_session_id)
        ),
        requested AS MATERIALIZED (
          SELECT DISTINCT u AS agent_id FROM unnest(agent_ids) u
        ),
        ancestors (agent_id, role, seat, parent_id) AS (
          SELECT p.agent_id, p.role,
                 CASE WHEN p.role = 'review' THEN p.seat END,
                 COALESCE(p.parent_agent_id, p.spawning_agent_id)
          FROM requested r
          JOIN parser cp ON true
          JOIN projected_subagents p
            ON (p.harness, p.parser_version, p.system, p.source, p.session_id, p.agent_id)
             = (key_harness, cp.version, key_system, key_source, key_session_id, r.agent_id)
          WHERE r.agent_id IS NOT NULL
          UNION
          SELECT p.agent_id, p.role,
                 CASE WHEN p.role = 'review' THEN p.seat END,
                 COALESCE(p.parent_agent_id, p.spawning_agent_id)
          FROM ancestors a
          JOIN parser cp ON true
          JOIN projected_subagents p
            ON (p.harness, p.parser_version, p.system, p.source, p.session_id, p.agent_id)
             = (key_harness, cp.version, key_system, key_source, key_session_id, a.parent_id)
          WHERE a.role IS NULL
            AND a.parent_id IS NOT NULL
        ),
        walk (agent_id, role, seat) AS (
          SELECT a.agent_id, a.role, a.seat
          FROM ancestors a WHERE a.role IS NOT NULL
          UNION ALL
          SELECT a.agent_id, w.role, w.seat
          FROM walk w
          JOIN ancestors a ON a.parent_id = w.agent_id
          WHERE a.role IS NULL
        )
        SELECT r.agent_id,
               subagent_role_class(COALESCE(w.role, s.role)) AS role_class,
               CASE WHEN w.role IS NOT NULL THEN w.seat
                    WHEN s.role = 'review' THEN s.seat END AS seat
        FROM requested r
        JOIN ancestors a ON a.agent_id = r.agent_id
        LEFT JOIN walk w ON w.agent_id = a.agent_id
        LEFT JOIN sess s ON true
        UNION ALL
        SELECT r.agent_id,
               CASE WHEN r.agent_id IS NULL THEN s.role_class
                    ELSE subagent_role_class(s.role) END AS role_class,
               s.effective_seat AS seat
        FROM requested r
        JOIN sess s ON true
        WHERE r.agent_id IS NULL
           OR NOT EXISTS (SELECT 1 FROM ancestors a WHERE a.agent_id = r.agent_id)
      $$;

      CREATE OR REPLACE FUNCTION session_window_role_totals(
        key_harness text, key_system text, key_source text, key_session_id text,
        window_from timestamptz, window_to timestamptz
      ) RETURNS TABLE (role_class text, seat text, requests bigint, priced_cost_usd numeric,
                       unpriced_requests bigint)
      LANGUAGE sql STABLE ROWS 3 SET enable_nestloop = off AS $$
        WITH aligned AS (
          SELECT date_bin('5 minutes', window_from, timestamptz 'epoch') AS start_bin,
                 date_bin('5 minutes', window_to, timestamptz 'epoch') AS full_to
        ), bounds AS (
          SELECT CASE WHEN start_bin < window_from THEN start_bin + interval '5 minutes'
                      ELSE start_bin END AS full_from, full_to
          FROM aligned
        ), covered AS MATERIALIZED (
          SELECT full_from, full_to,
                 full_from < full_to
                   AND session_totals_current(key_harness, key_system, key_source, key_session_id)
                   AS use_stored
          FROM bounds
        ), live_windows AS (
          SELECT window_from AS since, CASE WHEN use_stored THEN full_from ELSE window_to END AS until
          FROM covered
          UNION ALL
          SELECT full_to, window_to FROM covered WHERE use_stored
        ), live_groups AS MATERIALIZED (
          -- Read per window, so only the requests inside it are priced.
          SELECT g.agent_id, sum(g.requests) AS requests, sum(g.priced_cost_usd) AS priced_cost_usd,
                 sum(g.unpriced_requests) AS unpriced_requests
          FROM live_windows w
          CROSS JOIN LATERAL (
            SELECT r.agent_id, count(*) AS requests, sum(r.cost_usd) AS priced_cost_usd,
                   count(*) FILTER (WHERE r.cost_usd IS NULL) AS unpriced_requests
            FROM insight.requests r
            WHERE (r.harness, r.system, r.source, r.session_id)
                = (key_harness, key_system, key_source, key_session_id)
              AND r.at >= w.since AND r.at < w.until
            GROUP BY r.agent_id
          ) g
          WHERE w.since < w.until
          GROUP BY g.agent_id
        ), roles AS MATERIALIZED (
          SELECT c.agent_id, c.role_class, c.seat
          FROM (
            SELECT array_agg(g.agent_id) AS ids FROM live_groups g HAVING count(*) > 0
          ) k
          CROSS JOIN LATERAL session_conversation_roles(
            key_harness, key_system, key_source, key_session_id, k.ids
          ) c
        ), costs AS (
          SELECT x.role_class, x.seat, x.requests, x.priced_cost_usd, x.unpriced_requests
          FROM covered c
          JOIN stored_session_request_intervals b ON b.interval_at >= c.full_from AND b.interval_at < c.full_to
          CROSS JOIN LATERAL jsonb_to_recordset(b.roles)
            AS x (role_class text, seat text, requests bigint, priced_cost_usd numeric,
                  unpriced_requests bigint)
          WHERE c.use_stored AND (b.harness, b.system, b.source, b.session_id)
              = (key_harness, key_system, key_source, key_session_id)
          UNION ALL
          SELECT a.role_class, a.seat, g.requests, g.priced_cost_usd, g.unpriced_requests
          FROM live_groups g
          JOIN roles a ON (a.agent_id IS NULL) = (g.agent_id IS NULL)
           AND coalesce(a.agent_id, '') = coalesce(g.agent_id, '')
        )
        SELECT c.role_class, c.seat, sum(c.requests)::bigint, sum(c.priced_cost_usd),
               sum(c.unpriced_requests)::bigint
        FROM costs c GROUP BY c.role_class, c.seat
      $$;
    `,
    version: 65,
  },
  {
    // What the running Hub applied when it started and where each value came
    // from, and the fields each Condition limits row's own table set, so a
    // reader can tell a built-in, a fleet default, and a System's own value
    // apart. Both stay NULL where an older Hub wrote the row (HMD-375).
    sql: `
      ALTER TABLE hub_status ADD COLUMN applied jsonb;
      ALTER TABLE condition_limits ADD COLUMN overrides jsonb;
    `,
    version: 66,
  },
  {
    // When the current pairing's first accepted Report arrived, and when the
    // System's latest accepted Report did. Redeeming a code starts a pairing
    // with no first Report. A rejected Report or a transcript upload moves
    // Last seen and neither of these. Each accepted Report has measured the
    // clock offset at its arrival, so that time is the latest accepted Report
    // so far. A pairing with an accepted Report since it began has an unknown
    // first Report, which stays unknown until the System pairs again; one
    // without waits for its first. Before migration 33 measured the offset,
    // only Last seen tells, so a pairing that old heard from at all is unknown.
    sql: `
      ALTER TABLE paired_systems
        ADD COLUMN first_report_at timestamptz,
        ADD COLUMN first_report_unknown boolean NOT NULL DEFAULT false;
      UPDATE paired_systems p SET first_report_unknown = true
      FROM systems s
      WHERE s.name = p.system AND (s.clock_offset_at >= p.paired_at
        OR (s.last_seen_at >= p.paired_at
          AND p.paired_at < (SELECT applied_at FROM schema_migrations WHERE version = 33)));

      ALTER TABLE systems ADD COLUMN last_report_at timestamptz;
      UPDATE systems SET last_report_at = clock_offset_at;
    `,
    version: 67,
  },
  {
    // Who may change Hub state, and what they changed. An approved device is a
    // browser that holds a token; revoking it deletes the row, and its id is
    // never given again. It keeps the code it redeemed, so withdrawing that
    // code can say it was used. A NULL issuer is the local CLI. An issuer has
    // one code at a time, and a revoked device's goes with it. A change record
    // names its actor and target as they were. Refusals of one caller and
    // operation share a record for the UTC day in refused_on, NULL otherwise.
    sql: `
      CREATE TABLE approved_devices (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL,
        name_key text NOT NULL UNIQUE,
        token_hash bytea NOT NULL UNIQUE,
        approval_code bigint NOT NULL UNIQUE,
        issuer_device bigint,
        issuer_name text,
        approved_at timestamptz NOT NULL,
        last_used_at timestamptz
      );
      CREATE TABLE approval_codes (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        code_hash bytea NOT NULL UNIQUE,
        issuer_device bigint REFERENCES approved_devices (id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        UNIQUE NULLS NOT DISTINCT (issuer_device)
      );
      CREATE TABLE change_records (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        at timestamptz NOT NULL,
        last_at timestamptz NOT NULL,
        count integer NOT NULL DEFAULT 1,
        actor_kind text NOT NULL CHECK (actor_kind IN ('cli', 'client', 'device')),
        actor_id text,
        actor_name text,
        operation text NOT NULL,
        target_kind text,
        target_id text,
        target_name text,
        detail jsonb,
        outcome text NOT NULL CHECK (outcome IN ('applied', 'failed', 'refused', 'unknown')),
        reason text,
        refused_on date,
        CHECK ((outcome = 'refused') = (refused_on IS NOT NULL))
      );
      CREATE UNIQUE INDEX change_records_refused
        ON change_records (actor_kind, actor_id, operation, refused_on)
        WHERE refused_on IS NOT NULL;
      CREATE INDEX change_records_latest ON change_records (last_at DESC, id DESC);
    `,
    version: 68,
  },
  {
    // The clients of the operator API: programs that each hold a token and the
    // grants an approved device gave them, none at first. Revoking one deletes
    // the row, and its id is never given again. Only a device creates one, and
    // creator_name is the name that device had when it was revoked.
    sql: `
      CREATE TABLE clients (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL,
        name_key text NOT NULL UNIQUE,
        token_hash bytea NOT NULL UNIQUE,
        grants text[] NOT NULL DEFAULT '{}',
        creator_device bigint NOT NULL,
        creator_name text NOT NULL,
        created_at timestamptz NOT NULL,
        last_used_at timestamptz
      );
    `,
    version: 69,
  },
  {
    // Which silence it is and who set it. A replacement takes a new id, so a
    // late request to clear the old one finds nothing. created_at is when it
    // was set. A NULL setter_kind is a silence from before this migration,
    // whose setter is unknown. setter_name is the name a client has, or a
    // device had when it set the silence or was revoked.
    sql: `
      ALTER TABLE silences
        ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
        ADD COLUMN setter_kind text CHECK (setter_kind IN ('cli', 'client', 'device')),
        ADD COLUMN setter_id bigint,
        ADD COLUMN setter_name text;
    `,
    version: 70,
  },
  {
    // Which Pairing code it is, so that a late request to withdraw one finds
    // nothing once another replaced it. A pairing keeps the id of the code
    // that made it, which tells a used code from one that is gone. NULL is a
    // pairing from before this migration.
    sql: `
      ALTER TABLE pairing_codes ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY UNIQUE;
      ALTER TABLE paired_systems ADD COLUMN pairing_code bigint;
    `,
    version: 71,
  },
  {
    // Which pairing it is, so that a late request to end one finds nothing once
    // the System paired again. Each redemption takes a new id.
    sql: `
      ALTER TABLE paired_systems ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY UNIQUE;
    `,
    version: 72,
  },
  {
    // Hub settings as written, which every reader of one goes by. An area is
    // one kind of setting and has one version, which each accepted change
    // advances; version 0 has not imported its startup inputs yet, and
    // startup_digest is of the inputs it did import. A setting is a field in
    // one scope: the fleet default, whose system is empty, or one System. A
    // NULL value is one that was cleared, kept so that nothing brings it back.
    // The actor is who set it, or the manager an initial value came from.
    // manager names who has locked it, apart from its origin. hub_status.settings
    // holds, by area, the version the running Hub uses. An older Hub leaves
    // the column as it was, so each entry carries its Hub's start (HMD-382).
    sql: `
      CREATE TABLE hub_settings_areas (
        area text PRIMARY KEY,
        version integer NOT NULL DEFAULT 0,
        startup_digest text
      );
      INSERT INTO hub_settings_areas (area) VALUES ('conditions');
      CREATE TABLE hub_settings (
        area text NOT NULL REFERENCES hub_settings_areas (area),
        system text NOT NULL,
        field text NOT NULL,
        value jsonb,
        origin text NOT NULL CHECK (origin IN ('imported', 'initial', 'set')),
        actor_kind text CHECK (actor_kind IN ('cli', 'client', 'device')),
        actor_id text,
        actor_name text,
        set_at timestamptz NOT NULL,
        manager text,
        PRIMARY KEY (area, system, field)
      );
      ALTER TABLE hub_status ADD COLUMN settings jsonb;
    `,
    version: 73,
  },
  {
    // Alert delivery as the second area of Hub settings. Its topic and access
    // token are stored sealed, and so is its startup_digest, under a key that
    // stays in a file on the Hub's System (HMD-385).
    sql: `INSERT INTO hub_settings_areas (area) VALUES ('delivery');`,
    version: 74,
  },
  {
    // Prices as the third area of Hub settings. A price change is active before
    // the stored Session totals follow it, so each stale Session says whether a
    // price change is among what it waits for: a reader can then tell a
    // recalculation from the ordinary refresh of a Session that grew. An older
    // Hub calls these functions by name and keeps the mark. applied_at is when a
    // fetched list was last applied, by the Hub or the local CLI (HMD-386).
    sql: `
      INSERT INTO hub_settings_areas (area) VALUES ('prices');
      ALTER TABLE fetched_price_applies ADD COLUMN applied_at timestamptz;
      ALTER TABLE stale_ranges ADD COLUMN repriced boolean NOT NULL DEFAULT false;
      ALTER TABLE stale_sessions ADD COLUMN repriced boolean NOT NULL DEFAULT false;

      CREATE OR REPLACE FUNCTION mark_priced_sessions_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO stale_ranges (system, harness, since, until, stretches, totals, repriced)
        VALUES (NULL, NULL, NULL, NULL, false, true, true);
        RETURN NULL;
      END
      $$;

      CREATE OR REPLACE FUNCTION expand_stale_ranges() RETURNS void
      LANGUAGE sql AS $$
        WITH ranges AS (
          DELETE FROM stale_ranges RETURNING *
        ), covered AS (
          SELECT s.harness, s.system, s.source, s.session_id,
                 bool_or(s.stretches) AS stretches, bool_or(s.totals) AS totals,
                 bool_or(s.repriced) AS repriced
          FROM ranges r
          CROSS JOIN LATERAL (
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals, r.repriced
            FROM projected_sessions x
            WHERE (r.since IS NOT NULL OR r.until IS NOT NULL)
              AND (r.since IS NULL OR r.until IS NULL OR r.since <= r.until + interval '20 minutes')
              AND x.first_request_at IS NOT NULL
              AND tstzrange(x.first_request_at, x.last_request_at, '[]')
                  && tstzrange(r.since - interval '10 minutes', r.until + interval '10 minutes', '[]')
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
            UNION ALL
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals, r.repriced
            FROM projected_sessions x
            WHERE NOT ((r.since IS NOT NULL OR r.until IS NOT NULL)
                       AND (r.since IS NULL OR r.until IS NULL
                            OR r.since <= r.until + interval '20 minutes'))
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
              AND (r.since IS NULL OR x.last_request_at >= r.since - interval '10 minutes')
              AND (r.until IS NULL OR x.first_request_at <= r.until + interval '10 minutes')
          ) s
          GROUP BY s.harness, s.system, s.source, s.session_id
        )
        INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals, repriced)
        SELECT harness, system, source, session_id, stretches, totals, repriced FROM covered
        ON CONFLICT (harness, system, source, session_id) DO UPDATE
        SET stretches = stale_sessions.stretches OR excluded.stretches,
            totals = stale_sessions.totals OR excluded.totals,
            repriced = stale_sessions.repriced OR excluded.repriced,
            attempts = 0
        WHERE (excluded.stretches AND NOT stale_sessions.stretches)
           OR (excluded.totals AND NOT stale_sessions.totals)
           OR (excluded.repriced AND NOT stale_sessions.repriced)
           OR stale_sessions.attempts > 0
      $$;
    `,
    version: 75,
  },
  {
    // A price change recalculates only the Sessions it can affect, and no read
    // waits for that (HMD-428). A write to a price table marks the models it
    // changed, from the first day a changed price applies. The next expansion
    // turns that into the Sessions whose stored totals name one of the models. A
    // Session whose totals are stale is marked too, since its stored models can be
    // out of date. Such a mark is `repriced` without `totals`: the stored totals
    // are right but for the earlier price, so session_totals_current holds and
    // reads keep using them, where they would otherwise price the whole archive
    // request by request. The refresh recalculates either mark. TRUNCATE names no
    // rows, so it marks every Session.
    //
    // Pricing a request takes the same time however many prices there are
    // (HMD-429). insight.requests works out a request's model once and not once
    // for every price, and the price tables spread their few rows over enough
    // pages that the planner finds the index cheaper than a scan once a table
    // holds more than a few dozen prices. CLUSTER rewrites the rows that are
    // there, and fires no trigger.
    sql: `
      ALTER TABLE stale_ranges ADD COLUMN models text[];

      CREATE OR REPLACE FUNCTION mark_priced_sessions_stale() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'TRUNCATE' THEN
          INSERT INTO stale_ranges (stretches, totals, repriced) VALUES (false, false, true);
        END IF;
        IF TG_OP IN ('DELETE', 'UPDATE') THEN
          INSERT INTO stale_ranges (since, stretches, totals, repriced, models)
          SELECT min(valid_from), false, false, true, array_agg(DISTINCT model ORDER BY model)
          FROM before_change HAVING count(*) > 0;
        END IF;
        IF TG_OP IN ('INSERT', 'UPDATE') THEN
          INSERT INTO stale_ranges (since, stretches, totals, repriced, models)
          SELECT min(valid_from), false, false, true, array_agg(DISTINCT model ORDER BY model)
          FROM after_change HAVING count(*) > 0;
        END IF;
        RETURN NULL;
      END
      $$;
      DROP TRIGGER mark_stale_on_price_change ON model_prices;
      DROP TRIGGER mark_stale_on_fetched_price_change ON fetched_model_prices;
      CREATE TRIGGER mark_stale_on_price_insert AFTER INSERT ON model_prices
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_price_update AFTER UPDATE ON model_prices
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_price_delete AFTER DELETE ON model_prices
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_price_truncate AFTER TRUNCATE ON model_prices
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_fetched_price_insert AFTER INSERT ON fetched_model_prices
        REFERENCING NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_fetched_price_update AFTER UPDATE ON fetched_model_prices
        REFERENCING OLD TABLE AS before_change NEW TABLE AS after_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_fetched_price_delete AFTER DELETE ON fetched_model_prices
        REFERENCING OLD TABLE AS before_change
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();
      CREATE TRIGGER mark_stale_on_fetched_price_truncate AFTER TRUNCATE ON fetched_model_prices
        FOR EACH STATEMENT EXECUTE FUNCTION mark_priced_sessions_stale();

      CREATE OR REPLACE FUNCTION expand_stale_ranges() RETURNS void
      LANGUAGE sql AS $$
        WITH ranges AS (
          DELETE FROM stale_ranges RETURNING *
        ), covered AS (
          SELECT s.harness, s.system, s.source, s.session_id,
                 bool_or(s.stretches) AS stretches, bool_or(s.totals) AS totals,
                 bool_or(s.repriced) AS repriced
          FROM ranges r
          CROSS JOIN LATERAL (
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals, r.repriced, r.models
            FROM projected_sessions x
            WHERE (r.since IS NOT NULL OR r.until IS NOT NULL)
              AND (r.since IS NULL OR r.until IS NULL OR r.since <= r.until + interval '20 minutes')
              AND x.first_request_at IS NOT NULL
              AND tstzrange(x.first_request_at, x.last_request_at, '[]')
                  && tstzrange(r.since - interval '10 minutes', r.until + interval '10 minutes', '[]')
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
            UNION ALL
            SELECT x.harness, x.system, x.source, x.session_id, r.stretches, r.totals, r.repriced, r.models
            FROM projected_sessions x
            WHERE NOT ((r.since IS NOT NULL OR r.until IS NOT NULL)
                       AND (r.since IS NULL OR r.until IS NULL
                            OR r.since <= r.until + interval '20 minutes'))
              AND (r.system IS NULL OR x.system = r.system)
              AND (r.harness IS NULL OR x.harness = r.harness)
              AND (r.since IS NULL OR x.last_request_at >= r.since - interval '10 minutes')
              AND (r.until IS NULL OR x.first_request_at <= r.until + interval '10 minutes')
          ) s
          WHERE s.models IS NULL
             OR EXISTS (
               SELECT 1 FROM stored_session_model_totals m
               WHERE (m.harness, m.system, m.source, m.session_id)
                   = (s.harness, s.system, s.source, s.session_id)
                 AND regexp_replace(m.model, '-[0-9]{8}$', '') = ANY (s.models)
             )
             OR EXISTS (
               SELECT 1 FROM stale_sessions w
               WHERE (w.harness, w.system, w.source, w.session_id)
                   = (s.harness, s.system, s.source, s.session_id) AND w.totals
             )
          GROUP BY s.harness, s.system, s.source, s.session_id
        )
        INSERT INTO stale_sessions (harness, system, source, session_id, stretches, totals, repriced)
        SELECT harness, system, source, session_id, stretches, totals, repriced FROM covered
        ON CONFLICT (harness, system, source, session_id) DO UPDATE
        SET stretches = stale_sessions.stretches OR excluded.stretches,
            totals = stale_sessions.totals OR excluded.totals,
            repriced = stale_sessions.repriced OR excluded.repriced,
            attempts = 0
        WHERE (excluded.stretches AND NOT stale_sessions.stretches)
           OR (excluded.totals AND NOT stale_sessions.totals)
           OR (excluded.repriced AND NOT stale_sessions.repriced)
           OR stale_sessions.attempts > 0
      $$;

      CREATE OR REPLACE FUNCTION refresh_stale_session(
        key_harness text, key_system text, key_source text, key_session_id text
      ) RETURNS boolean
      LANGUAGE plpgsql AS $$
      DECLARE
        stale record;
        key bigint;
      BEGIN
        SELECT x.stretches, x.totals OR x.repriced AS totals INTO stale FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id)
        FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        DELETE FROM stale_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (key_harness, key_system, key_source, key_session_id);
        SELECT k.id INTO key FROM session_keys k
        WHERE (k.harness, k.system, k.source, k.session_id)
            = (key_harness, key_system, key_source, key_session_id);
        IF key IS NULL THEN
          -- A Session with nothing to store, such as one a transcript delete
          -- left no generation, gets no key.
          IF NOT EXISTS (
            SELECT 1 FROM computed_session_totals c
            WHERE (c.harness, c.system, c.source, c.session_id)
                = (key_harness, key_system, key_source, key_session_id)
          ) THEN
            RETURN true;
          END IF;
          key := session_key(key_harness, key_system, key_source, key_session_id);
        END IF;

        IF stale.stretches THEN
          DELETE FROM stored_session_stretches s WHERE s.session_key = key;
          INSERT INTO stored_session_stretches
          SELECT c.harness, c.system, c.source, c.session_id, c.started_at, c.ended_at,
                 c.requests, c.link, c.process_id, c.pid, c.candidates, key
          FROM computed_session_stretches c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
        END IF;
        IF stale.totals THEN
          DELETE FROM stored_session_totals s WHERE s.session_key = key;
          INSERT INTO stored_session_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.requests, c.input_tokens,
                 c.output_tokens, c.reasoning_tokens, c.cache_read_tokens, c.cache_write_tokens,
                 c.cache_write_5m_tokens, c.cache_write_1h_tokens, c.cost_usd, c.priced_cost_usd,
                 c.unpriced_requests, key
          FROM computed_session_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          DELETE FROM stored_session_model_totals s WHERE s.session_key = key;
          INSERT INTO stored_session_model_totals
          SELECT c.harness, c.system, c.source, c.session_id, c.model, c.requests,
                 c.priced_cost_usd, c.unpriced_requests, key
          FROM computed_session_model_totals c
          WHERE (c.harness, c.system, c.source, c.session_id)
              = (key_harness, key_system, key_source, key_session_id);
          -- Each statement reads its own snapshot, so a parser switch between
          -- the two can give a split to a Session the totals left out.
          INSERT INTO stored_session_role_totals
          SELECT c.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_role_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE t.session_key = key;
          INSERT INTO stored_session_request_intervals
          SELECT t.harness, t.system, t.source, t.session_id, b.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_request_intervals(t.harness, t.system, t.source, t.session_id) b
          WHERE t.session_key = key;
          INSERT INTO stored_session_bursts
          SELECT t.harness, t.system, t.source, t.session_id, r.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_bursts(t.harness, t.system, t.source, t.session_id) r
          WHERE t.session_key = key;
          INSERT INTO stored_session_tool_totals
          SELECT t.harness, t.system, t.source, t.session_id, c.*, key
          FROM stored_session_totals t
          CROSS JOIN LATERAL computed_session_tool_totals(t.harness, t.system, t.source, t.session_id) c
          WHERE t.session_key = key;
          PERFORM store_session_summary(key);
        END IF;
        RETURN true;
      END
      $$;

      CREATE OR REPLACE VIEW insight.requests WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             r.input_tokens, r.output_tokens, r.reasoning_tokens, r.cache_read_tokens,
             r.cache_write_tokens, r.cache_write_5m_tokens, r.cache_write_1h_tokens,
             r.input_tokens + r.cache_read_tokens + r.cache_write_tokens AS context_tokens,
             r.stop_reason, r.skill, g.path, r.generation, r.byte_offset, r.parser_version,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
               + price_tokens(r.output_tokens, price.output_per_mtok)
               + price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
               + price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                              price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cost_usd,
             COALESCE(r.context_window, price.context_window) AS context_window,
             (r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)::numeric * 100
               / COALESCE(r.context_window, price.context_window) AS context_fill_percent,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.input_tokens, price.input_per_mtok)
             END AS input_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.output_tokens, price.output_per_mtok)
             END AS output_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(r.cache_read_tokens, price.cache_read_per_mtok)
             END AS cache_read_cost_usd,
             CASE WHEN price.model IS NULL THEN NULL ELSE
               price_tokens(GREATEST(r.cache_write_tokens - COALESCE(r.cache_write_1h_tokens, 0), 0),
                            price.cache_write_5m_per_mtok)
               + price_tokens(COALESCE(r.cache_write_1h_tokens, 0), price.cache_write_1h_per_mtok)
             END AS cache_write_cost_usd
      FROM projected_requests r
      JOIN current_parsers c ON c.harness = r.harness AND c.version = r.parser_version
      JOIN transcript_generations g ON g.id = r.generation
      LEFT JOIN LATERAL (
        SELECT p.*
        FROM (
          SELECT m.model, m.valid_from, m.input_per_mtok, m.output_per_mtok, m.cache_read_per_mtok,
                 m.cache_write_5m_per_mtok, m.cache_write_1h_per_mtok, m.context_window,
                 m.min_prompt_tokens, CASE WHEN m.source = 'configured' THEN 0 ELSE 2 END AS rank
          FROM model_prices m
          UNION ALL
          SELECT f.model, f.valid_from, f.input_per_mtok, f.output_per_mtok, f.cache_read_per_mtok,
                 f.cache_write_5m_per_mtok, f.cache_write_1h_per_mtok, f.context_window,
                 f.min_prompt_tokens, 1 AS rank
          FROM fetched_model_prices f
        ) p
        WHERE p.model = (SELECT regexp_replace(r.model, '-[0-9]{8}$', '')) AND p.valid_from <= r.at
          AND p.min_prompt_tokens <= r.input_tokens + r.cache_read_tokens + r.cache_write_tokens
        ORDER BY p.min_prompt_tokens DESC, p.rank, p.valid_from DESC
        LIMIT 1
      ) price ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
      );

      ALTER TABLE model_prices SET (fillfactor = 10);
      ALTER TABLE fetched_model_prices SET (fillfactor = 10);
      CLUSTER model_prices USING model_prices_pkey;
      CLUSTER fetched_model_prices USING fetched_model_prices_pkey;
    `,
    version: 76,
  },
  {
    // Retention windows as the fourth area of Hub settings. They never had startup
    // inputs, so the area begins as imported: a change can come before the first start.
    // An older Hub ignores it and prunes by its own fixed windows (HMD-387).
    sql: `INSERT INTO hub_settings_areas (area, version) VALUES ('retention', 1);`,
    version: 77,
  },
  {
    // How many rows of Vitals each System has, by hour for raw ones and by UTC day for
    // rollups, as each statement leaves them. A retention window can keep tens of
    // millions, which take seconds to count, and the retention preview and Hub settings
    // count all of them (HMD-387). One System's Reports take turns, so no two wait for
    // one row, and each statement takes its rows in order. They go with their System, so
    // that an older Hub, which does not know them, can still purge it.
    sql: `
      SET LOCAL statement_timeout = '10min';

      CREATE TABLE kept_vitals (
        system text NOT NULL REFERENCES systems (name) ON DELETE CASCADE,
        kind text NOT NULL,
        since timestamptz NOT NULL,
        rows bigint NOT NULL,
        PRIMARY KEY (system, kind, since)
      ) WITH (fillfactor = 70);

      CREATE FUNCTION count_kept_samples() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO kept_vitals AS k (system, kind, since, rows)
        SELECT r.system, TG_TABLE_NAME, date_bin('1 hour', r.t, timestamptz '2000-01-01 00:00:00+00'),
               CASE TG_OP WHEN 'INSERT' THEN count(*) ELSE -count(*) END
        FROM changed r
        GROUP BY 1, 3 ORDER BY 1, 3
        ON CONFLICT (system, kind, since) DO UPDATE SET rows = k.rows + excluded.rows;
        RETURN NULL;
      END
      $$;
      CREATE FUNCTION count_kept_rollups() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO kept_vitals AS k (system, kind, since, rows)
        SELECT r.system, TG_TABLE_NAME, date_bin('1 day', r.bucket, timestamptz '2000-01-01 00:00:00+00'),
               CASE TG_OP WHEN 'INSERT' THEN count(*) ELSE -count(*) END
        FROM changed r
        GROUP BY 1, 3 ORDER BY 1, 3
        ON CONFLICT (system, kind, since) DO UPDATE SET rows = k.rows + excluded.rows;
        RETURN NULL;
      END
      $$;
      CREATE FUNCTION count_kept_process_samples() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO kept_vitals AS k (system, kind, since, rows)
        SELECT p.system, TG_TABLE_NAME, date_bin('1 hour', r.t, timestamptz '2000-01-01 00:00:00+00'),
               CASE TG_OP WHEN 'INSERT' THEN count(*) ELSE -count(*) END
        FROM changed r JOIN harness_processes p ON p.id = r.process
        GROUP BY 1, 3 ORDER BY 1, 3
        ON CONFLICT (system, kind, since) DO UPDATE SET rows = k.rows + excluded.rows;
        RETURN NULL;
      END
      $$;
      CREATE FUNCTION count_kept_process_rollups() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO kept_vitals AS k (system, kind, since, rows)
        SELECT p.system, TG_TABLE_NAME, date_bin('1 day', r.bucket, timestamptz '2000-01-01 00:00:00+00'),
               CASE TG_OP WHEN 'INSERT' THEN count(*) ELSE -count(*) END
        FROM changed r JOIN harness_processes p ON p.id = r.process
        GROUP BY 1, 3 ORDER BY 1, 3
        ON CONFLICT (system, kind, since) DO UPDATE SET rows = k.rows + excluded.rows;
        RETURN NULL;
      END
      $$;

      CREATE TRIGGER count_kept_on_insert AFTER INSERT ON vitals_samples
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_samples();
      CREATE TRIGGER count_kept_on_delete AFTER DELETE ON vitals_samples
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_samples();
      CREATE TRIGGER count_kept_on_insert AFTER INSERT ON vitals_rollups
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_rollups();
      CREATE TRIGGER count_kept_on_delete AFTER DELETE ON vitals_rollups
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_rollups();
      CREATE TRIGGER count_kept_on_insert AFTER INSERT ON disk_rollups
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_rollups();
      CREATE TRIGGER count_kept_on_delete AFTER DELETE ON disk_rollups
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_rollups();
      CREATE TRIGGER count_kept_on_insert AFTER INSERT ON harness_process_samples
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_process_samples();
      CREATE TRIGGER count_kept_on_delete AFTER DELETE ON harness_process_samples
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_process_samples();
      CREATE TRIGGER count_kept_on_insert AFTER INSERT ON harness_process_rollups
        REFERENCING NEW TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_process_rollups();
      CREATE TRIGGER count_kept_on_delete AFTER DELETE ON harness_process_rollups
        REFERENCING OLD TABLE AS changed
        FOR EACH STATEMENT EXECUTE FUNCTION count_kept_process_rollups();

      INSERT INTO kept_vitals
      SELECT r.system, 'vitals_samples', date_bin('1 hour', r.t, timestamptz '2000-01-01 00:00:00+00'), count(*)
      FROM vitals_samples r GROUP BY 1, 3;
      INSERT INTO kept_vitals
      SELECT r.system, 'vitals_rollups', date_bin('1 day', r.bucket, timestamptz '2000-01-01 00:00:00+00'), count(*)
      FROM vitals_rollups r GROUP BY 1, 3;
      INSERT INTO kept_vitals
      SELECT r.system, 'disk_rollups', date_bin('1 day', r.bucket, timestamptz '2000-01-01 00:00:00+00'), count(*)
      FROM disk_rollups r GROUP BY 1, 3;
      INSERT INTO kept_vitals
      SELECT p.system, 'harness_process_samples', date_bin('1 hour', r.t, timestamptz '2000-01-01 00:00:00+00'), count(*)
      FROM harness_process_samples r JOIN harness_processes p ON p.id = r.process GROUP BY 1, 3;
      INSERT INTO kept_vitals
      SELECT p.system, 'harness_process_rollups', date_bin('1 day', r.bucket, timestamptz '2000-01-01 00:00:00+00'), count(*)
      FROM harness_process_rollups r JOIN harness_processes p ON p.id = r.process GROUP BY 1, 3;
    `,
    version: 78,
  },
  {
    // The same links between requests and processes, found by two reads. Vitals bound
    // how far back a missed end reaches, and a retention window can leave none before a
    // Session (HMD-387). One read then went over every process its System ever ran,
    // for each request. Only the missed ends need to be looked for that far back.
    sql: `
      CREATE INDEX harness_processes_by_missed_end
        ON harness_processes (system, harness) WHERE end_missed;

      CREATE OR REPLACE VIEW insight.request_links WITH (security_barrier = true) AS
      SELECT r.harness, r.system, r.source, r.session_id, r.agent_id, r.request_id, r.at, r.model,
             CASE WHEN near.candidates > 1 THEN 'ambiguous'
                  WHEN k.process_id IS NOT NULL THEN 'linked'
                  ELSE 'unmatched' END AS link,
             k.process_id, k.pid, near.candidates,
             stretch.first_at AS stretch_started_at, stretch.last_at AS stretch_ended_at
      FROM insight.requests r
      CROSS JOIN LATERAL (
        SELECT x.first_cwd, x.last_cwd FROM insight.sessions x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id
        OFFSET 0
      ) s
      CROSS JOIN LATERAL (
        SELECT min(x.at) AS first_at, max(x.at) AS last_at FROM projected_requests x
        WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
          AND x.session_id = r.session_id AND x.parser_version = r.parser_version
      ) requests
      CROSS JOIN LATERAL (
        SELECT array_agg(w.id) AS ids, array_agg(w.window_from) AS froms,
               array_agg(w.may_until) AS mays
        FROM (
          SELECT p.id, p.window_from, p.may_until, p.cwd FROM harness_process_windows p
          WHERE NOT p.end_missed AND p.system = r.system AND p.harness = r.harness
            AND p.span && tstzrange(requests.first_at, requests.last_at + interval '2 seconds', '[]')
          UNION ALL
          SELECT p.id, p.window_from, p.may_until, p.cwd FROM harness_process_windows p
          WHERE p.end_missed AND p.system = r.system AND p.harness = r.harness
            AND upper(p.span) >= COALESCE((
              SELECT max(v.bucket) FROM vitals_rollups v
              WHERE v.system = r.system AND v.bucket < requests.first_at - interval '5 minutes'
            ), '-infinity')
        ) w
        WHERE (w.cwd IS NULL OR w.cwd IN (s.first_cwd, s.last_cwd))
          AND w.window_from <= requests.last_at AND requests.first_at <= w.may_until
      ) procs
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE w.window_from <= r.at AND r.at <= w.may_until) AS candidates,
               min(w.id) FILTER (WHERE w.window_from <= r.at AND r.at <= w.may_until) AS only_id,
               max(w.window_from) FILTER (WHERE w.window_from <= r.at) AS opened,
               max(w.may_until) FILTER (WHERE w.may_until < r.at) AS closed,
               min(w.window_from) FILTER (WHERE w.window_from > r.at) AS opens,
               min(w.may_until) FILTER (WHERE w.may_until >= r.at) AS closes
        FROM unnest(procs.ids, procs.froms, procs.mays) AS w (id, window_from, may_until)
      ) near
      CROSS JOIN LATERAL (
        SELECT (
                 SELECT x.at FROM projected_requests x
                 WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
                   AND x.session_id = r.session_id AND x.parser_version = r.parser_version
                   AND x.at >= COALESCE(near.opened, '-infinity')
                   AND x.at > COALESCE(near.closed, '-infinity')
                 ORDER BY x.at LIMIT 1
               ) AS first_at,
               (
                 SELECT x.at FROM projected_requests x
                 WHERE x.harness = r.harness AND x.system = r.system AND x.source = r.source
                   AND x.session_id = r.session_id AND x.parser_version = r.parser_version
                   AND x.at < COALESCE(near.opens, 'infinity')
                   AND x.at <= COALESCE(near.closes, 'infinity')
                 ORDER BY x.at DESC LIMIT 1
               ) AS last_at
        OFFSET 0
      ) stretch
      LEFT JOIN LATERAL (
        SELECT w.id AS process_id, w.pid FROM harness_process_windows w
        WHERE near.candidates = 1 AND w.id = near.only_id
          AND w.cwd IN (s.first_cwd, s.last_cwd)
          AND stretch.last_at <= w.ran_until
          AND (w.last_seen_at BETWEEN stretch.first_at AND stretch.last_at
               OR EXISTS (
                 SELECT 1 FROM harness_process_samples x
                 WHERE x.process = w.id AND x.t BETWEEN stretch.first_at AND stretch.last_at
               )
               OR EXISTS (
                 SELECT 1 FROM harness_process_rollups x
                 WHERE x.process = w.id AND x.bucket >= stretch.first_at
                   AND x.bucket + interval '5 minutes' <= stretch.last_at
               ))
        OFFSET 0
      ) k ON true;

      -- A stretch is read from its first request, so a filter on \`started_at\`
      -- reaches the requests' time index.
    `,
    version: 79,
  },
  {
    // A purge that keeps a System's Sessions deletes the Harness processes that name
    // each Session's repository, so it first keeps the repository of each working
    // directory here. A System paired again goes by its new processes first (HMD-388).
    sql: `
      CREATE TABLE kept_repositories (
        system text NOT NULL,
        cwd text NOT NULL,
        repository text NOT NULL
      );
      -- A working directory can be longer than an index entry.
      CREATE UNIQUE INDEX kept_repositories_by_directory ON kept_repositories (system, md5(cwd));

      CREATE OR REPLACE VIEW insight.sessions WITH (security_barrier = true) AS
      SELECT s.harness, s.system, s.source, s.session_id, s.path, s.started_at, s.ended_at,
             s.first_cwd, s.last_cwd, s.first_git_branch, s.last_git_branch,
             s.first_harness_version, s.last_harness_version, s.parser_version,
             COALESCE((
               -- Recheck the path after the hash lookup. COALESCE keeps the
               -- planner from treating these as two independent filters and
               -- sorting every match instead of stopping at the first.
               SELECT p.repository FROM harness_processes p
               WHERE p.system = s.system AND md5(p.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND COALESCE(p.cwd = COALESCE(s.last_cwd, s.first_cwd), false)
                 AND p.repository IS NOT NULL
               ORDER BY p.started_at DESC, p.id DESC
               LIMIT 1
             ), (
               SELECT k.repository FROM kept_repositories k
               WHERE k.system = s.system AND md5(k.cwd) = md5(COALESCE(s.last_cwd, s.first_cwd))
                 AND k.cwd = COALESCE(s.last_cwd, s.first_cwd)
             )) AS repository,
             s.role, s.seat, s.launching_session_id, s.role_source,
             s.role AS effective_role,
             CASE WHEN s.role = 'review' THEN s.seat END AS effective_seat,
             CASE WHEN s.role IS NULL THEN 'main'
                  WHEN s.role = 'review' THEN 'review' ELSE 'delegated' END AS role_class
      FROM projected_sessions s
      JOIN current_parsers c ON c.harness = s.harness AND c.version = s.parser_version
      WHERE NOT EXISTS (
        SELECT 1 FROM rederiving_sessions x
        WHERE (x.harness, x.system, x.source, x.session_id)
            = (s.harness, s.system, s.source, s.session_id)
      );

      -- The latest change to one System's pairing or history, and every purge that
      -- has no result yet.
      CREATE INDEX change_records_by_system ON change_records (target_name, id DESC)
        WHERE operation IN ('issue_pairing_code', 'purge_system', 'unpair_system');
      CREATE INDEX change_records_unsettled_purges ON change_records (id)
        WHERE operation = 'purge_system' AND outcome = 'unknown';
    `,
    version: 80,
  },
];

// Serializes Hubs that start against the same database at once. The name is
// arbitrary; it only has to be the same for every Hub. Loading the price table
// and adding fetched prices take the lock too (price-table.ts, fetched-prices.ts).
export const MIGRATION_LOCK = 'heimdall-migrations';

// How long a migration waits for a lock another session holds before it gives
// up with lock_not_available (SQLSTATE 55P03). The statement timeout would
// otherwise end the wait after 30 seconds with a message that names no lock.
// `migrateWhenFree` retries after it.
export const MIGRATION_LOCK_TIMEOUT_MS = 5000;

// Brings the database to the latest version in one transaction and answers the
// versions it applied, oldest first. A lock held by another session, such as a
// backup's, fails the run with lock_not_available after `lockTimeoutMs`;
// the advisory lock that serializes Hubs counts too. A `stop` cancels the
// transaction at the server and rejects, with nothing applied, unless the
// transaction finishes before the cancel reaches it. Tests pass `migrations` to stop at an
// earlier version, or to add a pending one.
export const migrate = (
  sql: SQL,
  migrations = MIGRATIONS,
  {
    lockTimeoutMs = MIGRATION_LOCK_TIMEOUT_MS,
    stop,
  }: { lockTimeoutMs?: number; stop?: MigrationStop | undefined } = {},
): Promise<number[]> =>
  cancelOnStop(sql, stop, (onBackend) =>
    sql.begin(async (tx) => {
      const [backend]: Backend[] = await tx`
        SELECT pid, extract(epoch FROM backend_start)::text AS started
        FROM pg_stat_activity WHERE pid = pg_backend_pid()
      `;
      onBackend(backend);
      await tx`SELECT set_config('lock_timeout', ${`${String(lockTimeoutMs)}ms`}, true)`;
      await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
      await tx`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `;
      const rows: { version: number }[] = await tx`SELECT version FROM schema_migrations`;
      const done = new Set(rows.map((row) => row.version));
      const applied: number[] = [];
      for (const migration of migrations) {
        if (done.has(migration.version)) {
          continue;
        }
        stop?.signal.throwIfAborted();
        // oxlint-disable-next-line no-await-in-loop -- migrations apply in order.
        await tx.unsafe(migration.sql);
        // oxlint-disable-next-line no-await-in-loop -- recorded with the migration it follows.
        await tx`INSERT INTO schema_migrations (version) VALUES (${migration.version})`;
        applied.push(migration.version);
      }
      return applied;
    }),
  );
