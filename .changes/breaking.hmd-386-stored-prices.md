- **Change model prices while the Hub runs** (HMD-386). The price source and each dated override are now stored settings. Change them on **Hub settings**, with the new `heimdall-hub prices source` and `heimdall-hub prices override`, through the operator API, or with the MCP tool `change_prices`. A client needs the new grant `prices`. See [Correct a model price](docs/sessions/prices.md).
- **See which price applies on each day** (HMD-386). Each model on **Hub settings › Prices** shows its history by day, prompt tier, and source, and a new override is drawn on it before you apply it. A model that no source prices says so. Agents read the same with `model_prices`.
- **Know when costs have caught up** (HMD-386). A price change is active within seconds, once the running Hub loads it. The page and `model_prices` count apart from that how many Sessions’ stored totals are still being recalculated.
- **Follow a new price list without waiting a day** (HMD-386). The Hub fetches within seconds of a price change, such as another list or a removed override. Turning fetching off keeps the prices it has. **Last fetch** is now when a list was last applied, and it survives a restart.
- **Let a provisioner set or lock prices** (HMD-386). A configuration document takes a price source and overrides. An operator’s edit or removal of an initial override stays when the document is applied again.
- **`[prices]` in `hub.toml` and the overrides file are read only once** (HMD-386). The first start after this upgrade imports them with their flags and variables, so every estimate keeps its price. Until that start, a command that changes prices is refused. Later edits have no effect. The Hub logs a warning about them and shows a notice on **Hub settings**.
- **`heimdall-hub prices update` uses the stored settings** (HMD-386). It ignores a changed `--price-source` or `--price-overrides` and says so.

### Migration

**Affected surface.** `[prices] source` and `[prices] overrides` in `hub.toml`, the JSON file that `overrides` names, `--price-source`, `--price-overrides`, `HEIMDALL_PRICE_SOURCE`, `HEIMDALL_PRICE_OVERRIDES`, and any provisioner or script that edits them.

**Why.** A price changed in the running Hub must survive a restart, so an older file cannot overwrite it.

**Before and after.** Before, you edited the JSON file and ran `heimdall-hub prices update`, or edited `hub.toml` and restarted the Hub. Now you store the change, and the running Hub uses it within seconds.

```sh
heimdall-hub prices override example-model --from 2026-10-01 --input 2 --output 10 --context-window 200000
heimdall-hub prices source off
```

**Steps.**

1. Check that the Hub can read the overrides file. If the file is missing or not valid, the first start after the upgrade stops and names it.
2. Upgrade the Hub and start it with your current `hub.toml`, flags, and variables. It imports the price source and every override.
3. Run `heimdall-hub settings show`. Under **Prices**, it lists each imported setting.
4. Remove `[prices]`, the flags, and the variables. Keep the file only if you may return to an older Hub. `heimdall-hub settings export --overrides` prints a current one.
5. Change prices on **Hub settings** or with `heimdall-hub prices` from now on. A provisioner can use a [configuration document](docs/integrations/provision.md#manage-prices).

**Validation.** On **Hub settings › Prices**, the price source and the overrides read **Imported**, and the models show the prices you expect.
