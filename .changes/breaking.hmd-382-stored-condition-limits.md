- **Change Condition limits while the Hub runs** (HMD-382). The Hub now keeps Condition limits in its database. A change applies without a restart, and a restart never undoes it. Use the new `heimdall-hub settings set`, the operator API, or the MCP tool `change_condition_limits`. A client needs the new grant `condition_limits`. Several limits can change in one step. If one System's own limit conflicts, nothing changes and the refusal names that System.
- **See who set each Condition limit, and whether the Hub uses it** (HMD-382). **Hub settings**, the `hub_settings` MCP tool, and `heimdall-hub settings show` give each stored limit's origin. They say when a stored change is still pending and why.
- **`[conditions]` in `hub.toml` is read only once** (HMD-382). The first start after this upgrade imports it, so every limit stays as it was. Later edits to the section have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.

### Migration

**Affected surface.** The `[conditions]` section of `hub.toml`, and any provisioner or script that edits it to change a limit.

**Why.** A limit changed in the running Hub must survive a restart, so an older file cannot overwrite it.

**Before and after.** Before, you edited `hub.toml` and restarted the Hub.

```toml
[conditions.disk]
alert = 92
```

Now you store the limit, and the running Hub uses it within seconds.

```sh
heimdall-hub settings set disk.alert 92
```

**Steps.**

1. Upgrade the Hub and start it with your current `hub.toml`. It imports the section.
2. Remove `[conditions]` from `hub.toml` when convenient. An unchanged section does no harm.
3. Change limits with `heimdall-hub settings set` from now on. A provisioner can call the [Condition limits endpoint](docs/reference/http.md#condition-limits-endpoint) with a client that has the `condition_limits` grant.
4. Before you return to an older Hub, replace `[conditions]`, `[delivery]`, and `[prices]` with the output of `heimdall-hub settings export`, and add the topic and token. An older Hub reads only the file. See [Run an older Hub again](docs/reference/configuration.md#run-an-older-hub-again).

**Validation.** Run `heimdall-hub settings show`. It lists your limits as imported and says that the Hub that started last recorded that it uses the stored version.
