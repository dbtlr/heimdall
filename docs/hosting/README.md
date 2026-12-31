# Host Heimdall on a private network

Run the Hub and dashboard under the same account on one System. Give each monitored System its own Collector. The database can run on the Hub’s System or on a separate database machine.

**The dashboard and its read APIs have no login.** Limit access to a private network that only you can reach. Changing what the Hub holds needs [an approved device](approve-devices.md) or a [client granted that change](../integrations/clients.md), but reading does not. Keep the Hub private too. If you enable transcript capture, the database and backups can contain prompts, responses, and tool output. See the [trust model](../architecture.md#what-stays-private).

## Prepare PostgreSQL

Use PostgreSQL 15 or later and a dedicated database. The Hub applies migrations and creates its tables, schemas, and views on startup. The dashboard uses the same database role. In a database the Hub owns, it can revoke temporary table privileges from other roles.

1. If you manage PostgreSQL yourself, run these commands as a PostgreSQL administrator on the database machine. They create a login and database for a new installation. Skip this step if your provider has already created them.

   ```sh
   createuser --pwprompt heimdall
   createdb --owner=heimdall heimdall
   ```

2. Allow the Hub’s account to connect to this database from the Hub’s System. For a remote database, use your provider’s private connection URL and TLS settings.
3. [Check the connection and configure the Hub](../getting-started/README.md#1-prepare-the-system) on the Hub’s System. Keep passwords out of shell history and issue reports.

The dashboard reads the Hub’s database URL from the environment or the home `hub.toml`. An alternate file passed to `heimdall-hub serve --config` does not change that lookup. For SQL clients that only need Session insight, [configure a separate reader](../insight-reader.md).

## Connect a remote Collector

By default, both listeners accept connections only from their own System. Choose how the remote Collector will reach the Hub.

| If you have… | Set up the Hub this way |
| --- | --- |
| A private proxy on the Hub’s System | Keep the Hub on loopback. Forward the private URL to `http://127.0.0.1:8080`. Forward the API paths, request bodies, and authorization headers. |
| A private network interface | Bind the Hub to its private address. Allow the monitored Systems to reach that address. |

If you use a proxy, skip to step 3 and use the proxy URL.

For a direct connection, use an encrypted private network. This example uses `192.0.2.10` as a placeholder. Replace it with the Hub’s private address everywhere below.

1. In `hub.toml`, put the listener settings **before** `[database]`. Keep the existing database settings.

   ```toml
   host = "192.0.2.10"
   port = 8080
   ```

2. On the Hub’s System, run `heimdall-hub service restart`. When you change the listener from loopback to a private address, local Collectors also need the new address. [Pair them again](maintenance.md#move-the-hub-or-rotate-a-token) if the origin changes. Then run `heimdall-dashboard service restart`, because a running dashboard keeps the Hub’s old address.
3. From the remote System, check the address you plan to use.

   ```sh
   curl -fsS http://192.0.2.10:8080/api/health
   ```

   Check for `"database":"ok"`. If you use a proxy, use its final URL. The Collector does not follow a redirect during pairing.
4. [Pair the Collector](../collectors/pair.md) with that Hub URL. The dashboard address is for readers.

## Open the dashboard from another device

If only the Collector needs remote access, leave the dashboard on loopback. To read it on your phone, expose it only through your own private network.

Use a private proxy to reach `http://127.0.0.1:3000`, or set `host` in `~/.config/heimdall/dashboard.toml` to the dashboard’s private address. Run `heimdall-dashboard service restart` after changing the file. Open the private URL from your device and check that your Systems appear.

The dashboard accepts a change only from its own pages. Over HTTPS, your proxy needs no extra setting. Over plain HTTP, the proxy must pass the browser’s `Host` header on unchanged. See [how the dashboard checks the origin](../reference/http.md#check-the-origin).

[Service behavior on Linux and macOS](../reference/services.md) · [Approved devices](approve-devices.md) · [Maintenance](maintenance.md) · [User guide](../README.md)
