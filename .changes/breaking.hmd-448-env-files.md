- **The binaries ignore `.env` files and `bunfig.toml`** (HMD-448). They used to read both from the folder they started in, which is the home directory for an installed Service. A `bunfig.toml` there could stop a binary from starting.

### Migration

**Affected surface.** A `HEIMDALL_` variable set only in a `.env` file in the folder where a binary starts.

**Why.** An unrelated file in that folder could change a binary's settings or stop it from starting.

**Before and after.** `~/.env` holds `HEIMDALL_DASHBOARD_PORT=3100`.

```text
before  the dashboard Service listens on port 3100
after   the dashboard Service uses the port in dashboard.toml, or its default
```

**Steps.**

1. Move each setting to the file key that the [configuration reference](docs/reference/configuration.md) lists for it. The dashboard reads its database URL from `~/.config/heimdall/hub.toml`.
2. `HEIMDALL_HUB_URL` has no file key. Set it in the environment that starts the dashboard.
3. Restart each Service whose settings you moved.

**Validation.** While the Hub or dashboard Service runs, the `health` line of `service status` starts with `ok` and holds the address and port you set. For the Collector, the `system` line names its Hub.
