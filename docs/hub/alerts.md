# Send alerts through ntfy

The Hub sends alert messages to one ntfy topic. Delivery is off until you configure it. Notes and warnings remain visible in the dashboard.

## Connect the topic

1. Subscribe to a private topic in ntfy. Use a topic you control. On a public server with no access token, anyone who knows the topic name can read the messages.
2. In the Hub’s `~/.config/heimdall/hub.toml`, add the following section. Replace all example values. Use a dashboard URL that your receiving device can open privately.

   ```toml
   [delivery]
   url = "https://ntfy.example"
   topic = "replace-with-your-topic"
   dashboard = "https://dashboard.example"
   ```

   If the ntfy server requires an access token, add `token` under `[delivery]`. Protect the file with owner-only permissions. Use the final ntfy URL because the Hub rejects redirects.
3. On the Hub’s System, send a test message. This command reads the file directly.

   ```sh
   heimdall-hub delivery test
   ```

   For the example server, the success line reads as follows.

   ```text
   Sent a test message through ntfy.example.
   ```

4. Open **Heimdall test** on your device. Check that its link opens the dashboard.
5. **Existing alerts can send immediately.** Run `heimdall-hub service restart` to enable automatic delivery.

## Test delivery again

A test sends one real, low-priority message to everyone who receives your alerts. Repeat it after you change ntfy, or when an alert did not arrive.

| From | How |
| --- | --- |
| The Hub’s System | Run `heimdall-hub delivery test`. It reads `hub.toml`, so it can check a change before you restart the Hub. |
| A browser that is an [approved device](../hosting/approve-devices.md) | Use the test control on the dashboard. It ships in the same release as this page. |
| A coding agent | [Grant its client `delivery_test`](../integrations/agents.md#test-alert-delivery), then ask it. |
| A provisioner or script | [Call the Hub](../integrations/clients.md#test-alert-delivery) with its client’s token. |

Every way but the first uses the channel that the running Hub applied when it started. If you changed `hub.toml`, run `heimdall-hub service restart` first.

| Outcome | Meaning | What to do |
| --- | --- | --- |
| Applied | ntfy accepted the message | Check that **Heimdall test** arrived on your device. If it did not, check the device’s subscription to the topic. |
| Failed | ntfy refused the message, or the Hub could not connect | Follow the reason. For 401 or 403, check the topic and the token. |
| Unknown | The message may have arrived | Check your device before you send another. Then check the ntfy server. |

The command prints `Could not send the test message` for both failed and unknown. The [change record](../reference/http.md#change-records) tells them apart. A message that ntfy accepted also ends the delivery failure on **Hub status**. A failed test never causes one. Only one test runs at a time.

## Interpret a message

The Hub checks delivery every 30 seconds. It sends one push when a Condition reaches alert. After 10 minutes below alert, the Hub sends a recovery message. Repeated alerts during those 10 minutes count toward the same delivery.

If ntfy is unreachable, the Hub checks the current state again on the next pass. An alert that starts and clears entirely during an outage can pass without a push. Use **Activity** to check its history.

## Pause delivery during maintenance

On the Hub’s System, silence a paired System for the maintenance window.

```sh
heimdall-hub silence laptop-1 --for 1h30m
```

Run `heimdall-hub silence` to see the end time. To resume early, run `heimdall-hub silence laptop-1 --clear`. A new silence replaces the one the System has.

You can also set and clear a silence without a shell on the Hub’s System.

| From | How |
| --- | --- |
| A browser that is an [approved device](../hosting/approve-devices.md) | Use the silence controls on the dashboard. They ship in the same release as this page. |
| A coding agent | [Grant its client `silence`](../integrations/agents.md#silence-alerts-during-maintenance), then ask it. |
| A provisioner or script | [Call the Hub](../integrations/clients.md#silence-a-system-during-maintenance) with its client’s token. |

A silence holds messages only. The dashboard still shows Conditions and health. It survives a Hub restart and ends when you unpair the System. A silence can last up to 365 days. The Hub [records](../reference/http.md#change-records) who set and cleared each one.

When a silence ends, the next pass sends what is true then. An alert that is still active sends its push. If you got a push before the silence and that Condition has recovered, the recovery message follows. An alert that started and cleared during the silence sends nothing.

[Troubleshoot a missing alert](../troubleshooting/README.md#an-alert-did-not-arrive) · [User guide](../README.md)
