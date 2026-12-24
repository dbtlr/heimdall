---
description: Investigate unpriced requests, add dated price overrides on the dashboard or from the command line, and choose where the Hub fetches list prices from.
---

# Correct a model price

Heimdall estimates **list-price cost** from reported token counts and API prices in US dollars. A subscription bill can differ. If some requests have no price, the priced subtotal is a lower bound. The dashboard marks such estimates **at least**.

## Find the missing price

1. In **Agents**, open a Session with unpriced requests.
2. Check the request’s model, date, and token counts. A model named `unknown` means the Harness could not attribute the usage. The Hub cannot price that model.
3. Open **More › Hub settings › Prices** and select the model. A model that no source prices reads **Unpriced**. For any other, the history shows each price by UTC day, prompt tier, and source. The bar with a solid foot is the price in use.

By default, the Hub fetches [LiteLLM’s public price list](https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json) when it starts and about once a day. It reads standard prices for Anthropic and OpenAI chat and responses models. If a model is missing or a price is wrong, add a dated override.

## Add a dated override

An **override** prices one model from a UTC day on. It wins over fetched and bundled prices of the same prompt tier. Use your provider’s rates in dollars per **million** tokens.

### On the dashboard

Use a browser that is an [approved device](../hosting/approve-devices.md).

1. On **Hub settings › Prices**, select the model. For a model that no Session has used, select **Price another model** and enter its exact id without a date at the end.
2. Select **Add an override**. After **Price another model**, its editor is open already.
3. In **From, UTC day**, enter the first day the price applies. An earlier day also corrects past estimates.
4. Leave **Prompts over** empty to cover every prompt. If the provider charges more for long prompts, enter the threshold, such as `200000`, and add one override for each tier.
5. Enter the prices and the context window. A request that uses a kind of token without a price is unpriced, not free.
6. Check the dashed bar on the history, then select **Add override from** with your day.

The editor closes, and a notice names the override once the Hub uses it. **Session totals recalculating** then counts the Sessions whose stored totals have caught up. Only Sessions that used the model and were active on or after that day are recalculated. Until it finishes, costs on other pages can still use the earlier price.

If the model already has an override for that day and tier, the form says so and leads to it. To change or remove an override, select **Change** beside it.

### From the command line

On the Hub’s System, use the account that runs the Hub. The Hub can be stopped, but it must have started once on this version. Replace the fictional model and rates.

```sh
heimdall-hub prices override example-model --from 2026-10-01 \
  --input 2 --output 10 --cache-read 0.5 --context-window 200000
```

**Expected output**, where the version varies

```text
The override of example-model from 1 Oct 2026 for all prompts is stored. Stored version 2 of the prices. A running Hub uses it within seconds, and then recalculates stored Session totals.
```

At these rates, 10,000 uncached input tokens cost $0.02. Another 1,000 output tokens cost $0.01. If a request also writes to a cache, this example leaves it unpriced. Add `--cache-write-5m` or `--cache-write-1h` when applicable.

- For a prompt tier, add `--over`, such as `--over 200000`.
- To change an override, run the command again with the same day and tier and every price it should have.
- To remove one, give its day and tier with `--remove` and no prices.

`heimdall-hub settings show` lists every override with who set it. An agent can make the same changes with a [granted client](../integrations/agents.md#change-model-prices), and a provisioner with a [configuration document](../integrations/provision.md#manage-prices).

## If an override has no effect

Check the request’s date and prompt tier. The Hub picks the highest applicable tier first. Within that tier, overrides win over fetched prices, and those over bundled prices. For each source, the most recent entry on or before the request’s UTC day applies.

For example, a tier for prompts over 100,000 tokens applies at 100,001 prompt tokens. The higher rate applies to the entire request. An override for all prompts leaves that higher tier unchanged.

## Refresh the price list now

On the Hub’s System, use the same account and configuration as the Hub Service. Start in that account’s home directory.

```sh
heimdall-hub prices update
```

The command loads the bundled prices and the stored overrides, then fetches the stored price list. It prints the models it updated or `Prices are up to date.` If the fetch fails, prices fetched earlier remain in use. If fetching is off, the command fetches nothing and prints `Fetching prices is off, so only the bundled prices and overrides were loaded.`

A first fetch can price earlier requests for a model that had no price. Later changes take effect on the UTC day the Hub detects them. If you know the historical rates, use dated overrides to correct earlier estimates.

## Choose where prices come from

1. On **Hub settings › Prices**, select **Price source**, then **Change price source**.
2. Choose **LiteLLM’s public list**, **Another list** with the `http` or `https` address of a list in the same format, or **Off**.
3. Select **Set price source** or **Turn fetching off**.

From the command line, use one of these.

```sh
heimdall-hub prices source https://prices.example/list.json
heimdall-hub prices source litellm
heimdall-hub prices source off
```

A running Hub fetches from a new list within seconds, or once a fetch under way ends, without waiting for the next daily fetch. A restart keeps your choice. While fetching is off, the Hub keeps the prices it already fetched, and overrides still work. Include the price history in database backups. A fresh download cannot reconstruct past changes.

An address cannot hold a user name or a password. If it has a query, Heimdall shows only that there is one. The database and its backups hold the query as typed, while reads and change records show `?…` in its place, and logs name only the list’s host. `heimdall-hub settings export` leaves the query out and adds a comment that says to add it.

## If you used a price file before

Earlier versions read overrides from a JSON file that `[prices] overrides` names, and the source from `[prices] source`. The Hub [imports both once](../reference/configuration.md#where-prices-in-hubtoml-applies), at its first start after the upgrade. Until then, a command that changes prices is refused and changes nothing. Later edits have no effect. To add many overrides at once, put them in a [configuration document](../integrations/provision.md#manage-prices), which takes the same entries.

[Hub configuration](../reference/configuration.md#price-settings) · [Sessions and transcripts](README.md)
