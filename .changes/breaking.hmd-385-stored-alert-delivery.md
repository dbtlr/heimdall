- **Set up and change alert delivery while the Hub runs** (HMD-385). The ntfy server, topic, access token, and dashboard address are now stored settings. Change them on **Hub settings**, with the new `heimdall-hub delivery set`, through the operator API, or with the MCP tool `change_delivery_settings`. A client needs the new grant `delivery_settings`. Delivery turns on, off, or to a new server without a restart. See [Send alerts through ntfy](docs/hub/alerts.md).
- **The topic and access token go in and never come out** (HMD-385). The Hub stores them encrypted, with a key in a file on its own System. Every read says only whether each is set. If you change the server, you must enter both again, so neither reaches a server it was not entered for.
- **Turn delivery off and keep the channel** (HMD-385). Turning it on again needs no typing.
- **Let a provisioner manage the delivery channel** (HMD-385). A configuration document can set the server, topic, and token under one lock, and leave the dashboard address and Condition limits to you. It can take a secret from a file on the Hub's System instead of holding it. A document that covers limits and delivery now applies whole or not at all.
- **`[delivery]` in `hub.toml` is read only once** (HMD-385). The first start after this upgrade imports it, so alerts keep going to the same topic. Later edits to the section have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.
- **`heimdall-hub delivery test` uses the stored settings** (HMD-385). It says which version it used, and it needs the database.

### Migration

**Affected surface.** The `[delivery]` section of `hub.toml`, any provisioner or script that edits it, and the Hub account's state directory.

**Why.** A channel changed in the running Hub must survive a restart, so an older file cannot overwrite it. A copy of the database must not reveal the topic or the token.

**Before and after.** Before, you edited `hub.toml` and restarted the Hub.

```toml
[delivery]
url = "https://ntfy.example"
topic = "replace-with-your-topic"
token = "replace-with-your-token"
dashboard = "https://dashboard.example"
```

Now you store the change, and the running Hub uses it within seconds. This command asks for the token without showing it.

```sh
heimdall-hub delivery set --token-from -
```

**Steps.**

1. If `url` in `[delivery]` has a query, such as `?auth=`, remove it and put the credential in `token`. The Hub refuses to import a query.
2. Upgrade the Hub and start it with your current `hub.toml`. It imports the section and creates `~/.local/state/heimdall/hub-secrets.key`.
3. Keep that key file with the Hub's state. If you restore the database without it, enter the topic and token again.
4. Run `heimdall-hub delivery test` as the account that runs the Hub.
5. Remove `[delivery]` from `hub.toml`. **The topic and token stay in that file as plain text until you do.** Keep them elsewhere if you may return to an older Hub, which delivers only by the file. An older Hub does not start if the file has `[delivery_secrets]`, so remove that section before you [run an older Hub again](docs/reference/configuration.md#run-an-older-hub-again).
6. Change delivery with `heimdall-hub delivery set` from now on. A provisioner can use a [configuration document](docs/integrations/provision.md#manage-the-delivery-channel).

**Validation.** Run `heimdall-hub settings show`. Under **Delivery**, it lists the server, says that the topic is set, and says that the Hub that started last recorded that it uses the stored version.
