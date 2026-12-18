# Contribute to Heimdall

## Set up the workspace

Use [mise](https://mise.jdx.dev/) to install the tools pinned in [mise.toml](mise.toml). From the repository root, run the following commands.

```sh
mise install
bun install --frozen-lockfile
```

| Package | Responsibility |
| --- | --- |
| [schema](packages/schema/) | Report wire format and shared validation |
| [collector](packages/collector/) | Sampling, local records, and uploads |
| [hub](packages/hub/) | Ingest, persistence, Conditions, and Session insight |
| [dashboard](packages/dashboard/README.md) | Web pages and read APIs |
| [service](packages/service/) | User Services, logs, and rotation |
| [release](packages/release/) | Coordinated releases and changelog checks |

## Test in isolation

**Keep test runs away from your live configuration, user Services, and databases.** The dashboard can fall back to your home Hub database. [Seed a disposable database](packages/dashboard/README.md#seed-a-scratch-database) before starting it locally.

1. For a temporary cluster, put PostgreSQL’s `initdb` and `pg_ctl` on `PATH` and leave `HEIMDALL_TEST_DATABASE_URL` unset. CI uses PostgreSQL 18.

   If you supply `HEIMDALL_TEST_DATABASE_URL`, use a disposable PostgreSQL server dedicated to these tests. The full suite needs a PostgreSQL superuser on that server. The shared database reset sets `session_replication_role`, and the [insight reader tests](packages/hub/src/insight-reader.test.ts) create a temporary superuser. Never use the live Hub role or database for tests.

2. Set `TMPDIR` to a short, private directory outside every Git checkout. The Collector tests create their own repositories. PostgreSQL limits the length of socket paths.

   ```sh
   TMPDIR=$(mktemp -d /tmp/heimdall-test.XXXXXXXX)
   export TMPDIR
   ```

3. From the repository root, run the checks.

   ```sh
   bun run verify
   ```

The verification script runs formatting, lint, type checks, and tests. For separate passes use `bun run check` and `bun run test`. To apply formatting and lint fixes, run `bun run fix` and review the diff.

For focused tests, run a command such as `bun test packages/collector/src/pair.test.ts` from the root. The test preload in [bunfig.toml](bunfig.toml) releases shared databases and stops the temporary cluster. A killed run can leave a cluster for a later run to clean up.

Use `tempHome` and `fakeSupervisor` from [the Service test helpers](packages/service/src/testing.ts) when checking lifecycle behavior. Run CLI tests from inside the temporary home so configuration discovery stays there.

## Compile a binary

| Command | Output |
| --- | --- |
| `bun run build:collector` | `dist/heimdall-collector` |
| `bun run build:hub` | `dist/heimdall-hub` |
| `bun run build:dashboard` | `dist/heimdall-dashboard` with the built app |

A compiled binary can change real user Services. Use the isolated tests for installation and removal.

## Prepare a change

- Check the [principles](docs/principles.md), [architecture boundaries](docs/architecture.md) and [glossary](docs/glossary.md). Agree on changes to those rules before implementation and update them alongside the behavior they govern.
- For dashboard work, read the [design contract](packages/dashboard/DESIGN.md).
- Update the relevant [user guide](docs/README.md) and [reference](docs/reference/README.md). Follow the [writing and visual guide](docs/writing.md), including its examples and review prompts.
- If the change ships to users, add a [changelog fragment](.changes/README.md). See [Releasing](docs/releasing.md) for the release process.
