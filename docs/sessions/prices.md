---
description: Investigate unpriced requests, refresh the Hub’s price list, and supply dated model prices for a specific prompt tier.
---

# Correct a model price

Heimdall estimates **list-price cost** from reported token counts and API prices in US dollars. A subscription bill can differ. If some requests have no price, the priced subtotal is a lower bound. The dashboard marks such estimates **at least**.

## Find the missing price

1. In **Agents**, open a Session with unpriced requests.
2. Check the request’s model, date, and token counts. A model named `unknown` means the Harness could not attribute the usage. The Hub cannot price that model.
3. On **Hub status**, check **Price table** for the latest fetch result and the number of unpriced requests in stored totals. **Hub settings** under **Prices** shows the price source and overrides the Hub applied, with where each came from.

The Hub fetches [LiteLLM’s public price list](https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json) at startup and about once a day. It reads standard prices for Anthropic and OpenAI chat and responses models. If a model is missing or the price is wrong, you can supply a dated override.

## Refresh the price list now

On the Hub’s System, use the same account and configuration as the Hub Service. Start in that account’s home directory.

```sh
heimdall-hub prices update
```

The command loads the bundled prices and configured overrides before it fetches the list. It prints the models it updated or `Prices are up to date.` If the fetch fails, previously fetched prices remain available. The Hub still uses the overrides it just loaded.

A first fetch can price earlier requests for a model that had no price. Later changes take effect on the UTC day the Hub detects them. If you know the historical rates, use dated entries to correct earlier estimates.

## Supply a dated override

The Hub replaces its configured price entries with the contents of the file. **Keep existing entries you still need.** Use your provider’s rates in dollars per **million** tokens.

1. Create or edit `~/.config/heimdall/prices.json`. Replace the fictional model and rates in this example. Use the exact model ID without a trailing `-YYYYMMDD` date suffix.

   ```json
   {
     "prices": [
       {
         "model": "example-model",
         "validFrom": "2026-10-01",
         "contextWindow": 200000,
         "input": 2,
         "output": 10,
         "cacheRead": 0.5
       }
     ]
   }
   ```

   At these rates, 10,000 uncached input tokens cost $0.02. Another 1,000 output tokens cost $0.01. If a request also uses a cache write, this example leaves it unpriced. Supply `cacheWrite5m` or `cacheWrite1h` when applicable.

2. In `~/.config/heimdall/hub.toml`, add the path under `[prices]`. The example assumes the Hub starts in the account’s home directory.

   ```toml
   [prices]
   overrides = ".config/heimdall/prices.json"
   ```

   A relative path starts at the process’s working directory. Use an absolute path if your Service or shell starts elsewhere.

3. From the same home directory, run `heimdall-hub prices update`. An unreadable or invalid file stops the command before it accesses the database. Correct the reported error before restarting the Hub.
4. After the Hub refreshes Session totals, check the affected request and the Session total again. You do not need to rebuild the archive.

## If an override has no effect

Check the request’s date and prompt tier. The Hub picks the highest applicable tier first. Within that tier, configured prices take priority over fetched prices, then bundled prices. For each source, the most recent entry on or before the request’s UTC day applies.

For example, a tier with `promptOver` set to 100,000 applies at 100,001 prompt tokens. The higher rate applies to the entire request. A base override alone leaves that higher tier unchanged.

## Control price downloads

To stop automatic price downloads, set `source = "off"` in the existing `[prices]` table of `hub.toml`. To use a compatible list, set `source` to its HTTP or HTTPS URL without credentials. Restart the Hub Service after changing the source.

```sh
heimdall-hub service restart
```

With downloads disabled, **Price table** shows **Fetching off**. The Hub keeps previously fetched prices. Use an override to correct one. Include the price history in database backups. A fresh download cannot reconstruct past changes.

[Price file format](../../packages/hub/src/price-table.ts) · [Hub configuration](../reference/configuration.md) · [Sessions and transcripts](README.md)
