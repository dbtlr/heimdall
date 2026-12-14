# Monitor your first System

Run the Hub, dashboard, and Collector on one machine. At the end, the dashboard will show CPU and memory readings for that machine.

This walkthrough uses a new installation. If you already have a running Hub, [add a System](../collectors/pair.md) instead.

## 1. Prepare the System

1. [Install all three binaries](install.md) under the same account. On Linux you need a systemd user session. On macOS, sign in to the graphical desktop.
2. [Prepare a dedicated PostgreSQL database](../hosting/README.md#prepare-postgresql). Use an account that owns the database and can create schemas and tables. The example uses PostgreSQL 18 on the same machine.
3. From the account that will run Heimdall, check the connection with `psql`. Replace the example role, address, and database name with your own. If prompted, enter the password interactively.

   ```sh
   psql 'postgres://heimdall@127.0.0.1:5432/heimdall' -c 'SELECT current_database(), current_user'
   ```

   Check that the result names the expected database and role. For this example, both names are `heimdall`.

## 2. Connect the Hub

Use the same account for the remaining steps. Run commands from your home directory so the shell and Services find the same files.

```sh
cd "$HOME"
mkdir -p .config/heimdall
chmod 700 .config/heimdall
```

Create `~/.config/heimdall/hub.toml`. The Service cannot answer a password prompt. Replace `REPLACE_ME` with the database password. Encode reserved characters in the password for use in a URL. If your database uses another authentication method, use its connection URL instead.

```toml
[database]
url = "postgres://heimdall:REPLACE_ME@127.0.0.1:5432/heimdall"
```

Start the Hub. The Hub applies database migrations before it accepts connections.

```sh
chmod 600 .config/heimdall/hub.toml
heimdall-hub service install
```

When the Hub starts listening, check its database connection.

```sh
curl -fsS http://127.0.0.1:8080/api/health
```

Look for `"database":"ok"` and the running version. If the request fails, [check the Hub log](../troubleshooting/README.md#the-hub-does-not-start).

## 3. Open the dashboard

The dashboard has no login. Keep the default local address for this walkthrough.

```sh
heimdall-dashboard service install
```

Open [the dashboard](http://127.0.0.1:3000). It reads the database URL from your home `hub.toml`. The dashboard has no System readings yet.

## 4. Connect the Collector

Create `~/.config/heimdall/collector.toml` with the local Hub address.

```toml
hub = "http://127.0.0.1:8080"
```

If this System sleeps, add `sleeps = true` on a new line. This changes [how long the Hub waits](../collectors/README.md) before it marks the System stale.

Follow [Pair the Collector](../collectors/pair.md#pair-the-collector). Run both sides of the procedure on this machine. Use a unique name such as `laptop-1`.

## 5. Find the first reading

In the dashboard, open **Systems** and select your System. On a phone, open **More** first. Look for a recent CPU or memory reading. The Collector samples every 15 seconds.

If you see no readings, [check the Collector](../troubleshooting/README.md#the-dashboard-has-no-new-readings). Once readings appear, try [investigating a spike](../dashboard/investigate-load.md) or [adding a remote System](../hosting/README.md).
