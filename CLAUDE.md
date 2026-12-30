# Heimdall

Cheap observability for a personal fleet and the agent work done on it: a Collector on each System pushes Reports to a Hub, which stores them in PostgreSQL, and archives agent Session transcripts; a dashboard reads the Hub's database and shows every System's Vitals and the Services and jobs its provisioner recorded. Heimdall works with any provisioner. The vocabulary lives in [docs/glossary.md](docs/glossary.md).

## Documentation

When writing or reviewing documentation, follow the [writing and visual guide](docs/writing.md). Update the [user task](docs/README.md) and [reference](docs/reference/README.md) affected by a behavior change. Use the [pairing guide](docs/collectors/pair.md) and [records API example](docs/integrations/records.md) as models.

## Making changes

Read the [principles](docs/principles.md), [architecture boundaries](docs/architecture.md) and [glossary](docs/glossary.md) before planning or reviewing a change. If a change conflicts with a principle or boundary, get explicit agreement and update the rule in the same change. State routine implementation choices and proceed.

Use the [reference](docs/reference/README.md), schemas and tests to check current behavior. Keep historical rationale with the work that led to it. Fleet is one provisioner. Its packaging, service and database changes belong in the Fleet repository.

- Before mocking, implementing, or reviewing dashboard UI, read [the dashboard design contract](packages/dashboard/DESIGN.md). Apply its signal and layout rules to the changed screens and run the relevant review checks.
- Before changing a dashboard control, read [the dashboard agent guide](packages/dashboard/AGENTS.md). It points to the pinned ui-sdk skill in `skills/ui-sdk` and the guide installed with the package.
- Command lines are Loom Applications. Before changing a command, an option, configuration loading or a CLI test, follow the `loom-typescript` skill. For a changelog fragment or a release cut, follow `loom-changelog` with [the fragment guide](.changes/README.md). Heimdall keeps its own `packages/service`, runtime log and `install-*.sh` in place of Loom's.
- To upgrade Loom, set every `@loomcli/*` library to one version and `@loomcli/loom` to its own latest version. Then run `bun install`, and after it `bun run --cwd packages/collector loom init --only skill`, which refreshes the managed files in `.agents/skills/loom-*`. Keep Heimdall's own rules in this file, because an edited skill file stops refreshing.

## Working here

- A development System can run live Heimdall Services. Check which Services run there before testing. A real `service install` or a write under `~/.config/heimdall/` can change a live installation. Prove Service behavior with `fakeSupervisor` and `tempHome` from `packages/service/src/testing.ts`. Run a compiled binary with a throwaway `HOME` and with its working directory inside it, because configuration lookup walks up from the working directory before it reads `HOME`. Pass the Hub, database and state options explicitly. Call bun by its resolved path, `$(mise which bun)`, because the mise shim fails under a fake `HOME`.
- Keep a scratch Hub from making outside requests. It fetches LiteLLM's public price list by default. On a new database, start it with `serve --price-source off`. On a database that already stores prices, such as a seeded one, run `heimdall-hub prices source off` before `serve`, because the stored source wins over the flag and `hub.toml`. Turning prices off does not stop upstream checks. If the database already holds Services, set `service_versions.upstream` to `NULL` before `serve`. A Report sets it again when an Application record names a `source`, or when a Docker Service names no Application. Leave alert delivery off. If the database has it on, run `heimdall-hub delivery set --off` before `serve`.
- No real machine name appears in the repository: not in code, help or error text, test fixtures, docs, commit messages, or PR bodies. System names come only from configuration: the name given to `heimdall-hub pair <system>`, kept in the Hub's token table and the Collector's identity. Docs use role phrases such as "the Hub's System", and fixtures use fictional names such as `laptop-1` and `server-1`.
- Measure new reads on a synthetic archive of about 10,000 Sessions, 100,000 subagents and 10 million requests. Apply the [read latency goal](docs/principles.md). Check the storage shape and indexes first, then the query. Precompute only when measurements justify it. Before proposing an index, weigh its storage and write cost against how often the read is slow.
